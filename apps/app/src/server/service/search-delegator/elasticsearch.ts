import type { estypes as estypes9 } from '@elastic/elasticsearch9';
import { getIdStringForRef, type IPage } from '@growi/core';
import gc from 'expose-gc/function.js';
import mongoose from 'mongoose';
import { Transform, Writable } from 'stream';
import { pipeline } from 'stream/promises';
import { URL } from 'url';

import { AuditlogEsSyncStatus } from '~/features/auditlog-es-sync/server';
import type { AuditlogSuggestionField } from '~/interfaces/activity';
import { SearchDelegatorName } from '~/interfaces/named-query';
import type { ISearchResult, ISearchResultData } from '~/interfaces/search';
import { SORT_AXIS, SORT_ORDER } from '~/interfaces/search';
import { SocketEventName } from '~/interfaces/websocket';
import { AUDITLOG_SUGGESTION_FIELD_SPECS } from '~/server/interfaces/auditlog-suggestion-field-specs';
import type { ActivityDocument } from '~/server/models/activity';
import type { SocketIoService } from '~/server/service/socket-io';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import type {
  ESQueryTerms,
  ESTermsKey,
  QueryTerms,
  ResolvedFilterData,
  SearchableData,
  SearchDelegator,
  UnavailableTermsKey,
} from '../../interfaces/search';
import type { PageModel } from '../../models/page';
import { createBatchStream } from '../../util/batch-stream';
import { configManager } from '../config-manager';
import type {
  AddAllPagesOption,
  RebuildIndexOption,
  UpdateOrInsertPagesOpts,
} from '../interfaces/search';
import { aggregatePipelineToIndex } from './aggregate-to-index';
import {
  AUDITLOG_INDEX_NAMES,
  type AuditlogAliasAction,
  type AuditlogIndexNames,
  type AuditlogIndexState,
  buildFinishActions,
  buildNormalizeActions,
  buildRollbackActions,
  buildSwitchActions,
  findUnreferencedIndices,
  isAuditlogIndexNormalized,
  isWritingOnlyTo,
  readAuditlogIndexState,
  toGenerationName,
} from './auditlog-index-generation';
import {
  type AuditlogSyncFields,
  createAuditlogIndex as createAuditlogIndexForClient,
  syncAuditlogMapping as syncAuditlogMappingForClient,
} from './auditlog-mapping-sync';
import type {
  AggregatedPage,
  BulkWriteBody,
  BulkWriteBodyRestriction,
  BulkWriteCommand,
} from './bulk-write';
import {
  type ElasticsearchClientDelegator,
  type ES8SearchQuery,
  type ES9SearchQuery,
  getClient,
  isES8ClientDelegator,
  isES9ClientDelegator,
  type SearchQuery,
} from './elasticsearch-client-delegator';
import { sanitizeEndpointForIndex } from './sanitize-endpoint-for-index';

const logger = loggerFactory('growi:service:search-delegator:elasticsearch');

const DEFAULT_OFFSET = 0;
const DEFAULT_LIMIT = 50;

const { RELATION_SCORE, CREATED_AT, UPDATED_AT } = SORT_AXIS;
const { DESC, ASC } = SORT_ORDER;

const ES_SORT_AXIS = {
  [RELATION_SCORE]: '_score',
  [CREATED_AT]: 'created_at',
  [UPDATED_AT]: 'updated_at',
};
const ES_SORT_ORDER = {
  [DESC]: 'desc',
  [ASC]: 'asc',
} as const;

const AVAILABLE_KEYS = [
  'match',
  'not_match',
  'phrase',
  'not_phrase',
  'prefix',
  'not_prefix',
  'tag',
  'not_tag',
  'author',
  'not_author',
  'editor',
  'not_editor',
  'group',
  'not_group',
];

type Data = any;

// 400: the mapping conflicts with the index (a field already has another type).
// 401/403: the credentials lack the privilege to update mappings.
// Other failures (404 missing index, 429, 5xx, network) may clear up on retry.
const PERMANENT_MAPPING_REJECTION_STATUSES: readonly unknown[] = [
  400, 401, 403,
];

const mappingRejectionStatus = (err: unknown): unknown =>
  err instanceof Error && 'statusCode' in err
    ? (err as { statusCode: unknown }).statusCode
    : undefined;

const isPermanentMappingRejection = (err: unknown): boolean =>
  PERMANENT_MAPPING_REJECTION_STATUSES.includes(mappingRejectionStatus(err));

// Only a type conflict is fixed by a rebuild (it recreates the index with the
// current mapping); missing privileges would block the rebuild's own index creation.
const isMappingConflict = (err: unknown): boolean =>
  mappingRejectionStatus(err) === 400;

// Fixed, so that when several processes boot against an empty cluster only one create
// succeeds and the aliases never end up on two indices.
const INITIAL_AUDITLOG_GENERATION = 0;

type IndexInfoForAdmin = {
  indices:
    | Awaited<
        ReturnType<ElasticsearchClientDelegator['indices']['stats']>
      >['indices']
    | never[];
  aliases:
    | Awaited<ReturnType<ElasticsearchClientDelegator['indices']['getAlias']>>
    | never[];
  isNormalized: boolean;
};

class ElasticsearchDelegator
  implements SearchDelegator<Data, ESTermsKey, ESQueryTerms>
{
  name!: typeof SearchDelegatorName.DEFAULT;

  private socketIoService!: SocketIoService;

  private isElasticsearchReindexOnBoot: boolean;

  private elasticsearchVersion: 8 | 9;

  private client: ElasticsearchClientDelegator;

  private indexName: string;

  private pageModel?: PageModel;

  private userModel?: typeof mongoose.Model;

  private readonly auditlogIndexNames: AuditlogIndexNames;

  // Gates live writes (see bulkSyncAuditlogs): a document written before the current
  // mapping is pushed makes ES dynamically map its new fields, and that wrong type
  // cannot be corrected afterwards without a rebuild.
  private isAuditlogMappingSynced = false;

  private isRebuildingAuditlog = false;

  constructor(
    socketIoService: SocketIoService,
    auditlogIndexNames: AuditlogIndexNames = AUDITLOG_INDEX_NAMES,
  ) {
    this.name = SearchDelegatorName.DEFAULT;
    this.socketIoService = socketIoService;
    this.auditlogIndexNames = auditlogIndexNames;

    const elasticsearchVersion = configManager.getConfig(
      'app:elasticsearchVersion',
    );

    if (elasticsearchVersion !== 8 && elasticsearchVersion !== 9) {
      throw new Error(
        "Unsupported Elasticsearch version. Please specify a valid number to 'ELASTICSEARCH_VERSION'",
      );
    }

    this.elasticsearchVersion = elasticsearchVersion;

    this.isElasticsearchReindexOnBoot = configManager.getConfig(
      'app:elasticsearchReindexOnBoot',
    );
  }

  /**
   * Get Page model with proper typing
   */
  private getPageModel(): PageModel {
    if (!this.pageModel) {
      this.pageModel = mongoose.model<IPage, PageModel>('Page');
    }
    return this.pageModel;
  }

  /**
   * Get User model with proper typing
   */
  private getUserModel() {
    if (!this.userModel) {
      this.userModel = mongoose.model('User');
    }
    return this.userModel;
  }

  get aliasName(): string {
    return `${this.indexName}-alias`;
  }

  async initClient(): Promise<void> {
    const { host, auth, indexName } = this.getConnectionInfo();

    const rejectUnauthorized = configManager.getConfig(
      'app:elasticsearchRejectUnauthorized',
    );

    const options = {
      node: host,
      auth,
      requestTimeout: configManager.getConfig(
        'app:elasticsearchRequestTimeout',
      ),
    };

    this.client = await getClient({
      version: this.elasticsearchVersion,
      options,
      rejectUnauthorized,
    });
    this.indexName = indexName;
    // A reconnect may point at a wiped or replaced cluster.
    this.isAuditlogMappingSynced = false;
  }

  /**
   * return information object to connect to ES
   * @return {object} { host, auth, indexName}
   */
  getConnectionInfo() {
    let indexName = 'crowi';
    let host: string | undefined;
    let auth: { username: string; password: string } | undefined;

    const elasticsearchUri = configManager.getConfig('app:elasticsearchUri');

    if (elasticsearchUri != null) {
      const url = new URL(elasticsearchUri);
      if (url.pathname !== '/') {
        host = `${url.protocol}//${url.host}`;
        indexName = url.pathname.substring(1); // omit heading slash

        if (url.username != null && url.password != null) {
          const { username, password } = url;
          auth = { username, password };
        }
      }
    }

    return {
      host,
      auth,
      indexName,
    };
  }

  async init(): Promise<void> {
    await this.initClient();
    const normalizeIndices = await this.normalizeIndices();
    try {
      await this.ensureAuditlogIndex();
    } catch (err) {
      logger.error({ err }, 'Failed to prepare the auditlog index');
    }
    if (this.isElasticsearchReindexOnBoot) {
      try {
        await this.rebuildIndex({ shouldEmitProgress: false });
      } catch (err) {
        logger.error('Rebuild index on boot failed', err);
      }
    }
    // Auditlog rebuild-on-boot is orchestrated by Crowi (setupSearcher): it must also
    // clear the ES sync-status flag afterwards, which is a feature concern the delegator
    // must not reach into.
    return normalizeIndices;
  }

  /**
   * return Nodes Info
   * `cluster:monitor/nodes/info` privilege is required on ES
   * @return {object} `{ esVersion, esNodeInfos }`
   *
   * @see https://www.elastic.co/guide/en/elasticsearch/reference/6.6/cluster-nodes-info.html
   */
  async getInfo() {
    const info = await this.client.nodes.info();
    if (!info != null) {
      throw new Error('There is no nodes');
    }

    let esVersion = 'unknown';
    const esNodeInfos = {};

    for (const [nodeName, nodeInfo] of Object.entries(info)) {
      esVersion = nodeInfo.version;

      const filteredInfo = {
        name: nodeInfo.name,
        version: nodeInfo.version,
        plugins: nodeInfo.plugins.map((pluginInfo) => {
          return {
            name: pluginInfo.name,
            version: pluginInfo.version,
          };
        }),
      };

      esNodeInfos[nodeName] = filteredInfo;
    }

    return { esVersion, esNodeInfos };
  }

  /**
   * return Cluster Health
   * `cluster:monitor/health` privilege is required on ES
   * @return {object} `{ esClusterHealth }`
   *
   * @see https://www.elastic.co/guide/en/elasticsearch/reference/6.6/cluster-health.html
   */
  async getInfoForHealth(): Promise<{
    esClusterHealth: Awaited<
      ReturnType<ElasticsearchClientDelegator['cluster']['health']>
    >;
  }> {
    const esClusterHealth = await this.client.cluster.health();
    return { esClusterHealth };
  }

  /**
   * Return information for Admin Full Text Search Management page
   */
  private async getIndexInfoForAdmin(
    indexName: string,
    aliasName: string,
  ): Promise<IndexInfoForAdmin> {
    const { client } = this;

    const tmpIndexName = `${indexName}-tmp`;

    const isExistsMainIndex = await client.indices.exists({ index: indexName });
    const isExistsTmpIndex = await client.indices.exists({
      index: tmpIndexName,
    });

    const existingIndices: string[] = [];
    if (isExistsMainIndex) existingIndices.push(indexName);
    if (isExistsTmpIndex) existingIndices.push(tmpIndexName);

    if (existingIndices.length === 0) {
      return { indices: [], aliases: [], isNormalized: false };
    }

    const indicesStats = await client.indices.stats({
      index: existingIndices,
      metric: ['docs', 'store', 'indexing'],
    });
    const { indices } = indicesStats;

    const aliases = await client.indices.getAlias({ index: existingIndices });

    const isMainIndexHasAlias =
      isExistsMainIndex &&
      aliases[indexName]?.aliases != null &&
      aliases[indexName]?.aliases[aliasName] != null;
    const isTmpIndexHasAlias =
      isExistsTmpIndex &&
      aliases[tmpIndexName]?.aliases != null &&
      aliases[tmpIndexName]?.aliases[aliasName] != null;

    const isNormalized =
      isExistsMainIndex &&
      isMainIndexHasAlias &&
      !isExistsTmpIndex &&
      !isTmpIndexHasAlias;

    return { indices, aliases, isNormalized };
  }

  async getInfoForAdmin() {
    return this.getIndexInfoForAdmin(this.indexName, this.aliasName);
  }

  async getAuditlogInfoForAdmin(): Promise<IndexInfoForAdmin> {
    const { client } = this;
    const state = await this.readAuditlogState();
    if (state.indices.length === 0) {
      return { indices: [], aliases: [], isNormalized: false };
    }

    const index = [...state.indices];
    const [{ indices }, aliases] = await Promise.all([
      client.indices.stats({ index, metric: ['docs', 'store', 'indexing'] }),
      client.indices.getAlias({ index }),
    ]);
    return { indices, aliases, isNormalized: isAuditlogIndexNormalized(state) };
  }

  /**
   * rebuild index
   */
  async rebuildIndex(
    option: RebuildIndexOption = { shouldEmitProgress: false },
  ): Promise<void> {
    const { client, indexName, aliasName } = this;
    const { shouldEmitProgress } = option;

    const tmpIndexName = `${indexName}-tmp`;

    let result: { totalCount: number; count: number } | undefined;

    try {
      // reindex to tmp index
      const isExistsTmpIndex = await client.indices.exists({
        index: tmpIndexName,
      });
      if (isExistsTmpIndex) {
        await client.indices.delete({ index: tmpIndexName });
      }
      await this.createIndex(tmpIndexName);
      await client.reindex(indexName, tmpIndexName);

      // update alias
      await client.indices.updateAliases({
        actions: [
          { add: { alias: aliasName, index: tmpIndexName } },
          { remove: { alias: aliasName, index: indexName } },
        ],
      });

      // flush index
      await client.indices.delete({
        index: indexName,
      });
      await this.createIndex(indexName);
      result = await this.addAllPages({ shouldEmitProgress });
    } catch (error) {
      logger.error({ err: error }, "An error occured while 'rebuildIndex'.");
      logger.error({ body: error?.meta?.body }, 'error.meta.body');

      if (shouldEmitProgress) {
        const socket = this.socketIoService.getAdminSocket();
        socket.emit(SocketEventName.RebuildingFailed, { error: error.message });
      }

      throw error;
    } finally {
      // Swallow its error so a normalization failure cannot mask the error
      // rethrown above, nor prevent FinishAddPage from being emitted below
      // on the success path.
      logger.info('Normalize indices.');
      try {
        await this.normalizeIndices();
      } catch (normalizeErr) {
        logger.error('Failed to normalize indices', normalizeErr);
      }
    }

    // Emitted only after normalizeIndices() above has resolved (or failed
    // without masking success), so the client's isNormalized poll (triggered
    // by this event) doesn't race normalization.
    if (shouldEmitProgress) {
      const socket = this.socketIoService.getAdminSocket();
      socket?.emit(SocketEventName.FinishAddPage, result);
    }
  }

  /**
   * Fill a new generation while live writes already go to it, then move suggestions over.
   * No write is lost: whatever reached the old generation before the switch was already
   * in MongoDB, so the backfill, which must start after the switch, reads it.
   */
  async rebuildAuditlogIndex(
    option: { shouldEmitProgress?: boolean } = {},
  ): Promise<{ totalCount: number; count: number }> {
    // Two backfills would write through the same alias, so one could report success for
    // records that went to the other's index. No failure event: the admin page would
    // take it for the running rebuild's.
    if (this.isRebuildingAuditlog) {
      throw new Error('The auditlog index is already being rebuilt.');
    }
    this.isRebuildingAuditlog = true;
    try {
      return await this.runAuditlogRebuild(option);
    } finally {
      this.isRebuildingAuditlog = false;
    }
  }

  private async runAuditlogRebuild({
    shouldEmitProgress = false,
  }: {
    shouldEmitProgress?: boolean;
  }): Promise<{ totalCount: number; count: number }> {
    const newIndex = toGenerationName(this.auditlogIndexNames, Date.now());
    const socket = shouldEmitProgress
      ? this.socketIoService.getAdminSocket()
      : null;

    let result: { totalCount: number; count: number };
    let hasTouchedIndices = false;
    try {
      // Raised up front, not on failure, so the rebuild prompt also survives a crash.
      await AuditlogEsSyncStatus.setUnsynced(true);

      hasTouchedIndices = true;
      await this.deleteUnreferencedAuditlogIndices();
      await this.createAuditlogIndex(newIndex);
      await this.updateAuditlogAliases(
        buildSwitchActions(await this.readAuditlogState(), newIndex),
      );

      result = await this.addAllAuditlogs({ shouldEmitProgress });

      const filledState = await this.readAuditlogState();
      if (!isWritingOnlyTo(filledState, newIndex)) {
        throw new Error(
          `The auditlog rebuild into '${newIndex}' was superseded by another index operation.`,
        );
      }
      await this.updateAuditlogAliases(
        buildFinishActions(filledState, newIndex),
      );
    } catch (error) {
      logger.error(
        { err: error, body: error?.meta?.body },
        "An error occurred while 'rebuildAuditlogIndex'.",
      );
      if (hasTouchedIndices) {
        await this.rollbackAuditlogRebuild(newIndex);
      }
      // After the rollback: the admin page re-reads the index state once on this event.
      socket?.emit(SocketEventName.AuditlogRebuildingFailed, {
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }

    try {
      await AuditlogEsSyncStatus.setUnsynced(false);
    } catch (err) {
      logger.error('Failed to clear auditlog unsynced flag after rebuild', err);
      // Non-critical: the ES rebuild itself succeeded, so still notify the client
      // below rather than leaving it stuck in a processing state.
    }
    socket?.emit(SocketEventName.FinishAddAuditlog, result);

    return result;
  }

  // Never throws, so it cannot mask the rebuild error. A state it fails to repair is
  // reported as not normalized, and the admin can normalize it.
  private async rollbackAuditlogRebuild(newIndex: string): Promise<void> {
    try {
      const actions = buildRollbackActions(
        await this.readAuditlogState(),
        newIndex,
      );
      // A switch that timed out may still be applied later, so an index this rollback did
      // not take live writes off is left for the next rebuild to clean up.
      if (actions.length === 0) return;
      await this.updateAuditlogAliases(actions);
      // The old generation may predate fields the new one was created with.
      this.isAuditlogMappingSynced = false;

      const state = await this.readAuditlogState();
      if (findUnreferencedIndices(state).includes(newIndex)) {
        await this.client.indices.delete({ index: newIndex });
      }
    } catch (err) {
      logger.error({ err }, 'Failed to roll back the auditlog rebuild');
    }
  }

  private readAuditlogState(): Promise<AuditlogIndexState> {
    return readAuditlogIndexState(this.client, this.auditlogIndexNames);
  }

  private async updateAuditlogAliases(
    actions: AuditlogAliasAction[],
  ): Promise<void> {
    if (actions.length === 0) return;
    await this.client.indices.updateAliases({ actions });
  }

  private async deleteUnreferencedAuditlogIndices(): Promise<void> {
    const index = findUnreferencedIndices(await this.readAuditlogState());
    if (index.length === 0) return;
    await this.client.indices.delete({ index });
  }

  private async createInitialAuditlogIndex(): Promise<void> {
    const { write, read } = this.auditlogIndexNames;
    await this.createAuditlogIndex(
      toGenerationName(this.auditlogIndexNames, INITIAL_AUDITLOG_GENERATION),
      [write, read],
    );
  }

  private async normalizeIndexSet(
    indexName: string,
    aliasName: string,
    createFn: () => Promise<unknown>,
  ): Promise<void> {
    const { client } = this;
    const tmpIndexName = `${indexName}-tmp`;

    const isExistsTmpIndex = await client.indices.exists({
      index: tmpIndexName,
    });
    if (isExistsTmpIndex) {
      await client.indices.delete({ index: tmpIndexName });
    }

    const isExistsIndex = await client.indices.exists({ index: indexName });
    if (!isExistsIndex) {
      await createFn();
    }

    // re-attaches alias if a failed rebuild left it detached
    const isExistsAlias = await client.indices.existsAlias({
      name: aliasName,
      index: indexName,
    });
    if (!isExistsAlias) {
      await client.indices.putAlias({ name: aliasName, index: indexName });
    }
  }

  async normalizeIndices(): Promise<void> {
    await this.normalizeIndexSet(this.indexName, this.aliasName, () =>
      this.createIndex(this.indexName),
    );
  }

  /**
   * Boot-time preparation. Only adds what is missing: another process may be rebuilding,
   * which looks the same as a crashed rebuild, so deleting indices or moving an assigned
   * alias is left to normalizeAuditlogIndices and the next rebuild.
   */
  async ensureAuditlogIndex(): Promise<void> {
    const state = await this.readAuditlogState();
    const { indices, writeTargets, readTargets } = state;
    if (indices.length === 0) {
      await this.createInitialAuditlogIndex();
    } else if (writeTargets.length === 0 && readTargets.length === 0) {
      throw new Error(
        'Auditlog indices exist but no alias points at them; normalize the auditlog index.',
      );
    } else if (writeTargets.length === 0 || readTargets.length === 0) {
      await this.updateAuditlogAliases(buildNormalizeActions(state));
    }
    // Last, so a rejected mapping update cannot leave an alias detached.
    await this.syncAuditlogMapping();
  }

  /** Admin-triggered repair: converge both names on one index and drop the rest. */
  async normalizeAuditlogIndices(): Promise<void> {
    await this.updateAuditlogAliases(
      buildNormalizeActions(await this.readAuditlogState()),
    );
    await this.deleteUnreferencedAuditlogIndices();
    const { indices } = await this.readAuditlogState();
    if (indices.length === 0) {
      await this.createInitialAuditlogIndex();
    }
    // Last, so a rejected mapping update cannot leave an alias detached.
    await this.syncAuditlogMapping();
  }

  // A permanent rejection (see isPermanentMappingRejection) cannot be fixed by retrying,
  // so holding writes back would only stop the sync for nothing: live writes are
  // released, and the error still propagates for the caller to log.
  // The flag is only set for the client the push went to, so a push that finishes
  // after a reconnect cannot mark the new cluster as synced.
  private async syncAuditlogMapping(): Promise<void> {
    const { client } = this;
    let addedFields: string[];
    try {
      addedFields = await syncAuditlogMappingForClient(
        client,
        this.elasticsearchVersion,
        this.auditlogIndexNames.write,
      );
    } catch (err) {
      if (isPermanentMappingRejection(err) && client === this.client) {
        this.isAuditlogMappingSynced = true;
        if (isMappingConflict(err)) {
          await this.flagAuditlogRebuild(
            'Auditlog mapping conflicts with the existing index; a rebuild is needed to apply it.',
          );
        }
      }
      throw err;
    }
    if (client === this.client) {
      this.isAuditlogMappingSynced = true;
    }
    if (addedFields.length > 0) {
      // Documents indexed before these fields existed lack them until a rebuild.
      await this.flagAuditlogRebuild(
        `Auditlog index gained mapped field(s) [${addedFields.join(', ')}]; existing documents need a rebuild to carry them.`,
      );
    }
  }

  // Prompts the admin to rebuild via the unsynced flag.
  private async flagAuditlogRebuild(reason: string): Promise<void> {
    logger.warn(reason);
    try {
      await AuditlogEsSyncStatus.setUnsynced(true);
    } catch (err) {
      // Live sync does not depend on the flag; only the rebuild prompt is lost.
      logger.error({ err }, 'Failed to flag auditlog index for rebuild');
    }
  }

  async addAllAuditlogs(
    option: { shouldEmitProgress?: boolean } = {},
  ): Promise<{ totalCount: number; count: number }> {
    const { shouldEmitProgress = false } = option;
    const Activity = mongoose.model('Activity');
    const bulkWrite = this.client.bulk.bind(this.client);
    const prepareBodyForAuditlog = this.prepareBodyForAuditlog.bind(this);

    const bulkSize: number = configManager.getConfig(
      'app:elasticsearchReindexBulkSize',
    );

    const socket = shouldEmitProgress
      ? this.socketIoService.getAdminSocket()
      : undefined;
    const totalCount = shouldEmitProgress ? await Activity.countDocuments() : 0;

    // The anonymous-log ES sync threshold is intentionally not applied here. It caps
    // attack-time write load on the live path, but a reindex writes one bulk at a
    // time regardless of event time, so the threshold would only cut volume, at a
    // per-event MongoDB round-trip cost (see filter-admitted-upserts.ts).
    const readStream = Activity.find()
      .select('snapshot.username endpoint')
      .lean()
      .cursor();
    const batchStream = createBatchStream(bulkSize);

    // Counts activities read, not documents indexed — some are skipped by
    // prepareBodyForAuditlog, which would leave count short of totalCount.
    let count = 0;
    const writeStream = new Writable({
      objectMode: true,
      async write(batch, _encoding, callback) {
        count += batch.length;

        const body = batch.flatMap((activity) =>
          prepareBodyForAuditlog(activity),
        );

        if (body.length === 0) {
          socket?.emit(SocketEventName.AddAuditlogProgress, {
            totalCount,
            count,
          });
          callback();
          return;
        }

        try {
          // require_alias: if the generation being filled is removed meanwhile, fail
          // instead of auto-creating an index with dynamic mappings. Live writes cannot
          // use it, because the write name is a concrete index until the first rebuild.
          const bulkResponse = await bulkWrite({ body, require_alias: true });

          if (bulkResponse.errors) {
            const errMsg = 'addAllAuditlogs bulk indexing had errors';
            logger.error(errMsg);
            callback(new Error(errMsg));
            return;
          }

          logger.info(
            `Adding auditlogs progressing: (count=${count}, took=${bulkResponse.took}ms)`,
          );

          socket?.emit(SocketEventName.AddAuditlogProgress, {
            totalCount,
            count,
          });
        } catch (err) {
          logger.error('Adding auditlogs bulk indexing failed.', err);
          callback(err);
          return;
        }

        callback();
      },
      final(callback) {
        logger.info(`Adding auditlogs has completed: (totalCount=${count})`);
        callback();
      },
    });

    await pipeline(readStream, batchStream, writeStream);
    return { totalCount, count };
  }

  async createIndex(
    index: string,
  ): Promise<
    | Awaited<ReturnType<ElasticsearchClientDelegator['indices']['create']>>
    | undefined
  > {
    if (isES8ClientDelegator(this.client)) {
      const { mappings } = await import('./mappings/mappings-es8');
      return this.client.indices.create({
        index,
        ...mappings,
      });
    }

    if (isES9ClientDelegator(this.client)) {
      const { mappings } = await import('./mappings/mappings-es9');
      return this.client.indices.create({
        index,
        ...mappings,
      });
    }
  }

  createAuditlogIndex(
    index: string,
    aliases: readonly string[] = [],
  ): Promise<
    Awaited<ReturnType<ElasticsearchClientDelegator['indices']['create']>>
  > {
    return createAuditlogIndexForClient(
      this.client,
      this.elasticsearchVersion,
      index,
      aliases,
    );
  }

  /**
   * generate object that is related to page.grant*
   */
  generateDocContentsRelatedToRestriction(
    page: AggregatedPage,
  ): BulkWriteBodyRestriction {
    const grantedUserIds = page.grantedUsers.map((user) =>
      getIdStringForRef(user),
    );
    const grantedGroupIds = page.grantedGroups.map((group) =>
      getIdStringForRef(group.item),
    );

    return {
      grant: page.grant,
      granted_users: grantedUserIds,
      granted_groups: grantedGroupIds,
    };
  }

  prepareBodyForCreate(
    page: AggregatedPage,
  ): [BulkWriteCommand, BulkWriteBody] {
    const command = {
      index: {
        _index: this.indexName,
        _id: page._id.toString(),
      },
    };

    const document: BulkWriteBody = {
      path: page.path,
      body: page.revision.body,
      body_embedded: page.revisionBodyEmbedded,
      username: page.creator?.username,
      last_update_username: page.lastUpdateUser?.username,
      comments: page.commentsCount > 0 ? page.comments : undefined,
      comment_count: page.commentsCount,
      bookmark_count: page.bookmarksCount,
      like_count: page.likeCount,
      seenUsers_count: page.seenUsersCount,
      created_at: page.createdAt,
      updated_at: page.updatedAt,
      tag_names: page.tagNames,
      ...this.generateDocContentsRelatedToRestriction(page),
    };

    return [command, document];
  }

  private prepareBodyForAuditlog(
    activity: Pick<ActivityDocument, '_id' | 'snapshot' | 'endpoint'>,
  ): [] | [{ index: { _index: string; _id: string } }, AuditlogSyncFields] {
    const username = activity.snapshot?.username || undefined;
    const endpoint =
      sanitizeEndpointForIndex(activity.endpoint ?? '') || undefined;
    if (username == null && endpoint == null) return [];

    return [
      {
        index: {
          _index: this.auditlogIndexNames.write,
          _id: activity._id.toString(),
        },
      },
      {
        ...(username != null && { username }),
        ...(endpoint != null && { endpoint }),
      },
    ];
  }

  prepareBodyForDelete(body, page): void {
    if (!Array.isArray(body)) {
      throw new Error('Body must be an array.');
    }

    const command = {
      delete: {
        _index: this.indexName,
        _id: page._id.toString(),
      },
    };

    body.push(command);
  }

  // FinishAddPage is emitted by rebuildIndex (this method's only caller), not
  // here — don't call this with shouldEmitProgress:true from elsewhere.
  addAllPages(option: AddAllPagesOption = { shouldEmitProgress: false }) {
    const { shouldEmitProgress } = option;
    const Page = this.getPageModel();
    return this.updateOrInsertPages(() => Page.find(), {
      shouldEmitProgress,
      invokeGarbageCollection: true,
    });
  }

  updateOrInsertPageById(pageId) {
    const Page = this.getPageModel();
    return this.updateOrInsertPages(() => Page.findById(pageId));
  }

  updateOrInsertDescendantsPagesById(page, user) {
    const Page = this.getPageModel();
    const { PageQueryBuilder } = Page;
    const builder = new PageQueryBuilder(Page.find());
    builder.addConditionToListWithDescendants(page.path);
    return this.updateOrInsertPages(() => builder.query);
  }

  /**
   * @param {function} queryFactory factory method to generate a Mongoose Query instance
   */
  async updateOrInsertPages(
    queryFactory,
    option: UpdateOrInsertPagesOpts = {
      shouldEmitProgress: false,
      invokeGarbageCollection: false,
    },
  ): Promise<{ totalCount: number; count: number }> {
    const { shouldEmitProgress, invokeGarbageCollection } = option;

    const Page = this.getPageModel();
    const { PageQueryBuilder } = Page;

    const socket = shouldEmitProgress
      ? this.socketIoService.getAdminSocket()
      : null;

    // prepare functions invoked from custom streams
    const prepareBodyForCreate = this.prepareBodyForCreate.bind(this);
    const bulkWrite = this.client.bulk.bind(this.client);

    const matchQuery = new PageQueryBuilder(queryFactory()).query;

    const countQuery = new PageQueryBuilder(queryFactory()).query;
    const totalCount = await countQuery.count();

    const maxBodyLengthToIndex = configManager.getConfig(
      'app:elasticsearchMaxBodyLengthToIndex',
    );

    const readStream = Page.aggregate<AggregatedPage>(
      aggregatePipelineToIndex(maxBodyLengthToIndex, matchQuery),
    ).cursor();

    const bulkSize: number = configManager.getConfig(
      'app:elasticsearchReindexBulkSize',
    );
    const batchStream = createBatchStream(bulkSize);

    const appendTagNamesStream = new Transform({
      objectMode: true,
      async transform(chunk, encoding, callback) {
        const pageIds = chunk.map((doc) => doc._id.toString());

        const idToTagNamesMap =
          await prisma.pagetagrelations.getIdToTagNamesMap(pageIds);
        const idsHavingTagNames = Object.keys(idToTagNamesMap);

        // append tagNames
        chunk
          .filter((doc) => idsHavingTagNames.includes(doc._id.toString()))
          .forEach((doc: AggregatedPage) => {
            // append tagName from idToTagNamesMap
            doc.tagNames = idToTagNamesMap[doc._id.toString()];
          });

        this.push(chunk);
        callback();
      },
    });

    let count = 0;
    const writeStream = new Writable({
      objectMode: true,
      async write(batch, encoding, callback) {
        const body: (BulkWriteCommand | BulkWriteBody)[] = [];
        batch.forEach((doc: AggregatedPage) => {
          body.push(...prepareBodyForCreate(doc));
        });

        try {
          const bulkResponse = await bulkWrite({
            body,
            // requestTimeout: Infinity,
          });

          count += (bulkResponse.items || []).length;

          logger.info(
            `Adding pages progressing: (count=${count}, errors=${bulkResponse.errors}, took=${bulkResponse.took}ms)`,
          );

          if (shouldEmitProgress) {
            socket?.emit(SocketEventName.AddPageProgress, {
              totalCount,
              count,
            });
          }
        } catch (err) {
          logger.error('addAllPages error on add anyway: ', err);
        }

        if (invokeGarbageCollection) {
          try {
            // First aid to prevent unexplained memory leaks
            logger.info('global.gc() invoked.');
            gc();
          } catch (err) {
            logger.error('fail garbage collection: ', err);
          }
        }

        callback();
      },
      final(callback) {
        logger.info(`Adding pages has completed: (totalCount=${totalCount})`);
        callback();
      },
    });

    await pipeline(readStream, batchStream, appendTagNamesStream, writeStream);
    return { totalCount, count };
  }

  async searchAuditlogByFuzzyWildcard(
    field: AuditlogSuggestionField,
    q: string,
    limit: number,
  ): Promise<string[]> {
    const escaped = q.replace(/([*?\\])/g, '\\$1');
    const { fuzzy, caseInsensitive } = AUDITLOG_SUGGESTION_FIELD_SPECS[field];
    const query = {
      bool: {
        should: [
          {
            wildcard: {
              [field]: {
                value: `${escaped}*`,
                case_insensitive: caseInsensitive,
              },
            },
          },
          ...(fuzzy
            ? [{ fuzzy: { [field]: { value: escaped, fuzziness: 'AUTO' } } }]
            : []),
        ],
      },
    };

    if (
      isES8ClientDelegator(this.client) ||
      isES9ClientDelegator(this.client)
    ) {
      const result = await this.client.search({
        index: this.auditlogIndexNames.read,
        size: 0,
        query,
        aggs: { unique_values: { terms: { field, size: limit } } },
      });
      const agg = result.aggregations?.unique_values as
        | estypes9.AggregationsStringTermsAggregate
        | undefined;
      const rawBuckets = agg?.buckets;
      const buckets = Array.isArray(rawBuckets)
        ? (rawBuckets as estypes9.AggregationsStringTermsBucket[])
        : [];
      return buckets.map((b) => String(b.key));
    }

    return [];
  }

  async bulkSyncAuditlogs(
    upserts: ActivityDocument[],
    deleteIds: mongoose.Types.ObjectId[],
  ): Promise<void> {
    const body = [
      ...upserts.flatMap((activity) => this.prepareBodyForAuditlog(activity)),
      ...deleteIds.map((id) => ({
        delete: { _index: this.auditlogIndexNames.write, _id: id.toString() },
      })),
    ];
    if (body.length === 0) return;

    // Boot logs a failed normalization and carries on, so retry the mapping push here.
    // Only the push: a full normalization deletes and creates indices, which would
    // wreck a rebuild in progress. Throwing on failure (including a missing index)
    // leaves the batch to the change stream's backoff retry.
    if (!this.isAuditlogMappingSynced) {
      try {
        await this.syncAuditlogMapping();
      } catch (err) {
        if (!this.isAuditlogMappingSynced) throw err;
        logger.error(
          { err },
          'Auditlog mapping was rejected; syncing with the existing mapping.',
        );
      }
      // Still unsynced after a successful push: the client was replaced mid-push.
      if (!this.isAuditlogMappingSynced) {
        throw new Error(
          'Elasticsearch client was replaced while pushing the auditlog mapping',
        );
      }
    }

    const bulkResponse = await this.client.bulk({ body });
    if (bulkResponse.errors) {
      const failedItems = (bulkResponse.items ?? []).filter(
        (i) => i.index?.error || i.delete?.error,
      );
      // errors flag is set but no per-item error matched our filter — surface the raw
      // items so the anomaly is debuggable instead of throwing an empty "0 failed items".
      const summary =
        failedItems.length > 0
          ? `${failedItems.length} failed items`
          : 'errors flag set but no per-item error';
      const detail = failedItems.length > 0 ? failedItems : bulkResponse.items;
      throw new Error(
        `bulkSyncAuditlogs: ${summary}: ${JSON.stringify(detail?.slice(0, 3))}`,
      );
    }
  }

  deletePages(pages): ReturnType<ElasticsearchClientDelegator['bulk']> {
    const body = [];
    pages.forEach((page) => {
      this.prepareBodyForDelete(body, page);
    });

    logger.debug({ body }, 'deletePages(): Sending Request to ES');
    return this.client.bulk({
      body,
    });
  }

  /**
   * search returning type:
   * {
   *   meta: { total: Integer, results: Integer},
   *   data: [ pages ...],
   * }
   */
  async searchKeyword(
    query: SearchQuery,
  ): Promise<ISearchResult<ISearchResultData>> {
    // for debug
    if (process.env.NODE_ENV === 'development') {
      logger.debug({ query }, 'query');

      const validateQueryResponse = await (async () => {
        if (isES8ClientDelegator(this.client)) {
          const es8SearchQuery = query as ES8SearchQuery;
          return await this.client.indices.validateQuery({
            explain: true,
            index: es8SearchQuery.index,
            query: es8SearchQuery.body.query,
          });
        }

        if (isES9ClientDelegator(this.client)) {
          const es9SearchQuery = query as ES9SearchQuery;
          return await this.client.indices.validateQuery({
            explain: true,
            index: es9SearchQuery.index,
            query: es9SearchQuery.body.query,
          });
        }

        throw new Error('Unsupported Elasticsearch version');
      })();

      // for debug
      logger.debug({ validateQueryResponse }, 'ES result');
    }

    const searchResponse = await (async () => {
      if (isES8ClientDelegator(this.client)) {
        return await this.client.search(query as ES8SearchQuery);
      }

      if (isES9ClientDelegator(this.client)) {
        const { body, ...rest } = query as ES9SearchQuery;
        return await this.client.search({
          ...rest,
          // Elimination of the body property since ES9
          // https://raw.githubusercontent.com/elastic/elasticsearch-js/2f6200eb397df0e54d23848d769a93614ee1fb45/docs/release-notes/breaking-changes.md
          query: body.query,
          sort: body.sort,
          highlight: body.highlight,
        });
      }

      throw new Error('Unsupported Elasticsearch version');
    })();

    const _total = searchResponse?.hits?.total;
    let total = 0;
    if (typeof _total === 'object') {
      total = _total.value;
    }

    return {
      meta: {
        total,
        took: searchResponse.took,
        hitsCount: searchResponse.hits.hits.length,
      },
      // The ES client types mark _id and _score as optional, but every document
      // hit from these queries carries an _id; _score is null only when results
      // are sorted by a field instead of relevance.
      data: searchResponse.hits.hits.map((elm): ISearchResultData => {
        return {
          _id: elm._id ?? '',
          _score: elm._score ?? 0,
          _source: elm._source,
          _highlight: elm.highlight,
        };
      }),
    };
  }

  /**
   * create search query for Elasticsearch
   * @returns {object} query object
   */
  createSearchQuery(): SearchQuery {
    const fields = [
      'path',
      'bookmark_count',
      'comment_count',
      'seenUsers_count',
      'updated_at',
      'tag_names',
      'comments',
    ];

    // sort by score
    const query: SearchQuery = {
      index: this.aliasName,
      _source: fields,
      body: {
        query: {
          bool: {},
        },
      },
    };

    return query;
  }

  appendResultSize(query: SearchQuery, from?: number, size?: number): void {
    query.from = from || DEFAULT_OFFSET;
    query.size = size || DEFAULT_LIMIT;
  }

  appendSortOrder(
    query: SearchQuery,
    sortAxis: SORT_AXIS,
    sortOrder: SORT_ORDER,
  ): void {
    if (query.body == null) {
      throw new Error('query.body is not initialized');
    }

    // default sort order is score descending
    const sort = ES_SORT_AXIS[sortAxis] || ES_SORT_AXIS[RELATION_SCORE];
    const order = ES_SORT_ORDER[sortOrder] || ES_SORT_ORDER[DESC];

    query.body.sort = {
      [sort]: { order },
    };
  }

  initializeBoolQuery(query: SearchQuery): SearchQuery {
    // query is created by createSearchQuery()
    if (query?.body?.query?.bool == null) {
      throw new Error('query.body.query.bool is not initialized');
    }

    const isInitialized = (query) => {
      return !!query && Array.isArray(query);
    };

    if (!isInitialized(query.body.query.bool.filter)) {
      query.body.query.bool.filter = [];
    }
    if (!isInitialized(query.body.query.bool.must)) {
      query.body.query.bool.must = [];
    }
    if (!isInitialized(query.body.query.bool.must_not)) {
      query.body.query.bool.must_not = [];
    }
    return query;
  }

  appendCriteriaForQueryString(
    query: SearchQuery,
    parsedKeywords: ESQueryTerms,
  ): void {
    // biome-ignore lint/style/noParameterAssign: ignore
    query = this.initializeBoolQuery(query);

    if (query.body?.query?.bool == null) {
      throw new Error('query.body.query.bool is not initialized');
    }

    if (
      query.body?.query?.bool.must == null ||
      !Array.isArray(query.body?.query?.bool.must)
    ) {
      throw new Error('query.body.query.bool.must is not initialized');
    }

    if (
      query.body?.query?.bool.must_not == null ||
      !Array.isArray(query.body?.query?.bool.must_not)
    ) {
      throw new Error('query.body.query.bool.must_not is not initialized');
    }

    if (
      query.body?.query?.bool.filter == null ||
      !Array.isArray(query.body?.query?.bool.filter)
    ) {
      throw new Error('query.body.query.bool.filter is not initialized');
    }

    if (parsedKeywords.match.length > 0) {
      const q = {
        multi_match: {
          query: parsedKeywords.match.join(' '),
          type: 'most_fields' as const,
          fields: [
            'path.ja^2',
            'path.en^2',
            'body.ja',
            'body.en',
            'comments.ja',
            'comments.en',
          ],
        },
      };
      query.body.query.bool.must.push(q);
    }

    if (parsedKeywords.not_match.length > 0) {
      const q = {
        multi_match: {
          query: parsedKeywords.not_match.join(' '),
          fields: [
            'path.ja',
            'path.en',
            'body.ja',
            'body.en',
            'comments.ja',
            'comments.en',
          ],
          operator: 'or' as const,
        },
      };
      query.body.query.bool.must_not.push(q);
    }

    if (parsedKeywords.phrase.length > 0) {
      for (const phrase of parsedKeywords.phrase) {
        const phraseQuery = {
          multi_match: {
            query: phrase, // query is created by createSearchQuery()
            type: 'phrase' as const,
            fields: [
              // Not use "*.ja" fields here, because we want to analyze (parse) search words
              'path.raw^2',
              'body',
              'comments',
            ],
          },
        };
        query.body.query.bool.must.push(phraseQuery);
      }
    }

    if (parsedKeywords.not_phrase.length > 0) {
      for (const phrase of parsedKeywords.not_phrase) {
        const notPhraseQuery = {
          multi_match: {
            query: phrase, // each phrase is quoteted words
            type: 'phrase' as const,
            fields: [
              // Not use "*.ja" fields here, because we want to analyze (parse) search words
              'path.raw^2',
              'body',
            ],
          },
        };
        query.body.query.bool.must_not.push(notPhraseQuery);
      }
    }

    if (parsedKeywords.prefix.length > 0) {
      const queries = parsedKeywords.prefix.map((path) => {
        return { prefix: { 'path.raw': path } };
      });
      query.body.query.bool.filter.push({ bool: { should: queries } });
    }

    if (parsedKeywords.not_prefix.length > 0) {
      const queries = parsedKeywords.not_prefix.map((path) => {
        return { prefix: { 'path.raw': path } };
      });
      query.body.query.bool.filter.push({ bool: { must_not: queries } });
    }

    if (parsedKeywords.tag.length > 0) {
      const queries = parsedKeywords.tag.map((tag) => {
        return { term: { tag_names: tag } };
      });
      query.body.query.bool.filter.push({ bool: { must: queries } });
    }

    if (parsedKeywords.not_tag.length > 0) {
      const queries = parsedKeywords.not_tag.map((tag) => {
        return { term: { tag_names: tag } };
      });
      query.body.query.bool.filter.push({ bool: { must_not: queries } });
    }

    if (parsedKeywords.author.length > 0) {
      const queries = parsedKeywords.author.map((author) => {
        return { term: { username: author } };
      });
      query.body.query.bool.filter.push({ bool: { should: queries } });
    }

    if (parsedKeywords.not_author.length > 0) {
      const queries = parsedKeywords.not_author.map((author) => {
        return { term: { username: author } };
      });
      query.body.query.bool.filter.push({ bool: { must_not: queries } });
    }

    if (parsedKeywords.editor.length > 0) {
      const queries = parsedKeywords.editor.map((editor) => {
        return { term: { last_update_username: editor } };
      });
      query.body.query.bool.filter.push({ bool: { should: queries } });
    }

    if (parsedKeywords.not_editor.length > 0) {
      const queries = parsedKeywords.not_editor.map((editor) => {
        return { term: { last_update_username: editor } };
      });
      query.body.query.bool.filter.push({ bool: { must_not: queries } });
    }
  }

  appendCriteriaForGroupFilter(
    query: SearchQuery,
    parsedKeywords: ESQueryTerms,
    resolvedFilterData?: ResolvedFilterData,
  ): void {
    if (resolvedFilterData == null) return;
    const { groupIds, notGroupIds } = resolvedFilterData;

    // biome-ignore lint/style/noParameterAssign: ignore
    query = this.initializeBoolQuery(query);
    if (
      query.body?.query?.bool?.filter == null ||
      !Array.isArray(query.body.query.bool.filter) ||
      !Array.isArray(query.body.query.bool.must_not)
    ) {
      throw new Error('query.body.query.bool is not initialized');
    }

    // Gate on whether the user typed group:, NOT on whether resolution produced ids.
    if (parsedKeywords.group.length > 0) {
      query.body.query.bool.filter.push({
        terms: { granted_groups: groupIds },
      });
    }

    if (parsedKeywords.not_group.length > 0) {
      query.body.query.bool.must_not.push({
        terms: { granted_groups: notGroupIds },
      });
    }
  }

  filterPagesByViewer(query: SearchQuery, user, userGroups): void {
    const showPagesRestrictedByOwner = !configManager.getConfig(
      'security:list-policy:hideRestrictedByOwner',
    );
    const showPagesRestrictedByGroup = !configManager.getConfig(
      'security:list-policy:hideRestrictedByGroup',
    );

    // biome-ignore lint/style/noParameterAssign: ignore
    query = this.initializeBoolQuery(query);

    if (
      query.body?.query?.bool?.filter == null ||
      !Array.isArray(query.body?.query?.bool?.filter)
    ) {
      throw new Error('query.body.query.bool is not initialized');
    }

    const Page = this.getPageModel();
    const { GRANT_PUBLIC, GRANT_SPECIFIED, GRANT_OWNER, GRANT_USER_GROUP } =
      Page;

    const grantConditions: any[] = [{ term: { grant: GRANT_PUBLIC } }];

    if (showPagesRestrictedByOwner) {
      grantConditions.push(
        { term: { grant: GRANT_SPECIFIED } },
        { term: { grant: GRANT_OWNER } },
      );
    } else if (user != null) {
      grantConditions.push(
        {
          bool: {
            must: [
              { term: { grant: GRANT_SPECIFIED } },
              { term: { granted_users: user._id.toString() } },
            ],
          },
        },
        {
          bool: {
            must: [
              { term: { grant: GRANT_OWNER } },
              { term: { granted_users: user._id.toString() } },
            ],
          },
        },
      );
    }

    if (showPagesRestrictedByGroup) {
      grantConditions.push({ term: { grant: GRANT_USER_GROUP } });
    } else if (userGroups != null && userGroups.length > 0) {
      const userGroupIds = userGroups.map((group) => {
        return group._id.toString();
      });
      grantConditions.push({
        bool: {
          must: [
            { term: { grant: GRANT_USER_GROUP } },
            { terms: { granted_groups: userGroupIds } },
          ],
        },
      });
    }

    query.body.query.bool.filter.push({ bool: { should: grantConditions } });
  }

  async appendFunctionScore(query, queryString): Promise<void> {
    const User = this.getUserModel();
    const count = (await User.count({})) || 1;

    const minScore = queryString.length * 0.1 - 1; // increase with length
    logger.debug({ minScore }, 'min_score');

    query.body.query = {
      function_score: {
        query: { ...query.body.query },
        // // disable min_score -- 2019.02.28 Yuki Takei
        // // more precise adjustment is needed...
        // min_score: minScore,
        field_value_factor: {
          field: 'bookmark_count',
          modifier: 'log1p',
          factor: 10000 / count,
          missing: 0,
        },
        boost_mode: 'sum',
      },
    };
  }

  appendHighlight(query: SearchQuery): void {
    if (query.body == null) {
      throw new Error('query.body is not initialized');
    }

    query.body.highlight = {
      fragmenter: 'simple',
      pre_tags: ["<em class='highlighted-keyword'>"],
      post_tags: ['</em>'],
      fields: {
        '*': {
          fragment_size: 40,
        },
        'path.*': {
          // No fragments are generated
          // see: https://www.elastic.co/guide/en/elasticsearch/reference/current/highlighting.html#highlighting-settings
          number_of_fragments: 0,
        },
      },
      max_analyzed_offset: 1000000 - 1, // Set the query parameter [max_analyzed_offset] to a value less than index setting [1000000] and this will tolerate long field values by truncating them.
    };
  }

  async search(
    data: SearchableData<ESQueryTerms>,
    user,
    userGroups,
    option?,
  ): Promise<ISearchResult<ISearchResultData>> {
    const { queryString, terms } = data;

    if (terms == null) {
      throw Error('Cannot process search since terms is undefined.');
    }

    const from = option?.offset ?? null;
    const size = option?.limit ?? null;
    const sort = option?.sort ?? null;
    const order = option?.order ?? null;

    const query = this.createSearchQuery();

    this.appendCriteriaForQueryString(query, terms);
    this.appendCriteriaForGroupFilter(query, terms, data.resolvedFilterData);
    this.filterPagesByViewer(query, user, userGroups);
    await this.appendFunctionScore(query, queryString);

    this.appendResultSize(query, from, size);

    this.appendSortOrder(query, sort, order);

    this.appendHighlight(query);

    return await this.searchKeyword(query);
  }

  isTermsNormalized(terms: Partial<QueryTerms>): terms is ESQueryTerms {
    const entries = Object.entries(terms);

    return !entries.some(
      ([key, val]) =>
        !AVAILABLE_KEYS.includes(key) &&
        typeof val?.length === 'number' &&
        val.length > 0,
    );
  }

  validateTerms(terms: QueryTerms): UnavailableTermsKey<ESTermsKey>[] {
    const entries = Object.entries(terms);

    return entries
      .filter(([key, val]) => !AVAILABLE_KEYS.includes(key) && val.length > 0)
      .map(([key]) => key as UnavailableTermsKey<ESTermsKey>);
  }

  async syncPageUpdated(page, user) {
    logger.debug('SearchClient.syncPageUpdated', page.path);
    return await this.updateOrInsertPageById(page._id);
  }

  // remove pages whitch should nod Indexed
  async syncPagesUpdated(pages, user): Promise<void> {
    const shoudDeletePages: any[] = [];

    // delete if page should not indexed
    try {
      if (shoudDeletePages.length !== 0) {
        await this.deletePages(shoudDeletePages);
      }
    } catch (err) {
      logger.error('deletePages:ES Error', err);
    }
  }

  async syncDescendantsPagesUpdated(parentPage, user) {
    return await this.updateOrInsertDescendantsPagesById(parentPage, user);
  }

  async syncDescendantsPagesDeleted(
    pages,
    user,
  ): Promise<
    Awaited<ReturnType<ElasticsearchClientDelegator['bulk']>> | undefined
  > {
    for (let i = 0; i < pages.length; i++) {
      logger.debug('SearchClient.syncDescendantsPagesDeleted', pages[i].path);
    }

    try {
      return await this.deletePages(pages);
    } catch (err) {
      logger.error('deletePages:ES Error', err);
    }
  }

  async syncPageDeleted(
    page,
    user,
  ): Promise<
    Awaited<ReturnType<ElasticsearchClientDelegator['bulk']>> | undefined
  > {
    logger.debug('SearchClient.syncPageDeleted', page.path);

    try {
      return await this.deletePages([page]);
    } catch (err) {
      logger.error('deletePages:ES Error', err);
    }
  }

  async syncBookmarkChanged(pageId) {
    logger.debug('SearchClient.syncBookmarkChanged', pageId);

    return await this.updateOrInsertPageById(pageId);
  }

  async syncCommentChanged(comment) {
    logger.debug('SearchClient.syncCommentChanged', comment);

    return await this.updateOrInsertPageById(comment.pageId);
  }

  async syncTagChanged(page) {
    logger.debug('SearchClient.syncTagChanged', page.path);

    return await this.updateOrInsertPageById(page._id);
  }
}

export default ElasticsearchDelegator;
