import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { mock } from 'vitest-mock-extended';

import { AuditlogEsSyncStatus } from '~/features/auditlog-es-sync/server';
import Activity, { type ActivityDocument } from '~/server/models/activity';
import { configManager } from '~/server/service/config-manager';
import type { SocketIoService } from '~/server/service/socket-io';

import type { AuditlogIndexNames } from './auditlog-index-generation';
import ElasticsearchDelegator from './elasticsearch';

// ELASTICSEARCH_URI is mapped from VITE_ELASTICSEARCH_URI by test/setup/elasticsearch.ts
const elasticsearchUri = process.env.ELASTICSEARCH_URI;

const KEYWORD_MAPPING = {
  properties: { username: { type: 'keyword' }, endpoint: { type: 'keyword' } },
};

describe.skipIf(!elasticsearchUri)(
  'auditlog index rebuild on a real Elasticsearch',
  // Creating an index can take seconds on a busy cluster.
  { timeout: 30_000 },
  () => {
    let names: AuditlogIndexNames;
    let delegator: ElasticsearchDelegator;

    const es = async (method: string, path: string, body?: unknown) => {
      const { origin } = new URL(elasticsearchUri ?? '');
      const res = await fetch(`${origin}/${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        body: body == null ? undefined : JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`${method} ${path}: ${await res.text()}`);
      return res.json();
    };

    const getLayout = async (): Promise<Record<string, string[]>> => {
      const response: Record<string, { aliases: object }> = await es(
        'GET',
        `${names.write}*/_alias`,
      );
      return Object.fromEntries(
        Object.entries(response).map(([index, { aliases }]) => [
          index,
          Object.keys(aliases).sort(),
        ]),
      );
    };

    const getEndpointTypes = async (): Promise<string[]> => {
      const response: Record<
        string,
        { mappings: { properties: { endpoint: { type: string } } } }
      > = await es('GET', `${names.write}*/_mapping`);
      return Object.values(response).map(
        ({ mappings }) => mappings.properties.endpoint.type,
      );
    };

    const suggest = async (prefix: string): Promise<string[]> => {
      await es('POST', `${names.read}/_refresh`);
      const found = await delegator.searchAuditlogByFuzzyWildcard(
        'endpoint',
        prefix,
        10_000,
      );
      return found.sort();
    };

    let seq = 0;
    const recordActivity = async (
      endpoint: string,
    ): Promise<ActivityDocument> => {
      const _id = new mongoose.Types.ObjectId();
      await mongoose.connection.collection('activities').insertOne({
        _id,
        // Keeps the unique index on (user, target, action, createdAt) satisfied.
        action: `test-action-${seq++}`,
        endpoint,
      });
      return mock<ActivityDocument>({ _id, endpoint, snapshot: undefined });
    };

    // What an older version leaves behind: a concrete index under the write name.
    const givenLegacyLayout = async (endpoints: string[]) => {
      await es('PUT', names.write, {
        mappings: KEYWORD_MAPPING,
        aliases: { [names.read]: {} },
      });
      const activities = await Promise.all(endpoints.map(recordActivity));
      await delegator.bulkSyncAuditlogs(activities, []);
    };

    const failBackfillOnce = () => {
      vi.spyOn(delegator, 'addAllAuditlogs').mockRejectedValueOnce(
        new Error('backfill failed'),
      );
    };

    // Runs `during` once live writes go to the new generation, then backfills for real.
    const duringBackfill = (during: () => Promise<void>) => {
      const backfill = delegator.addAllAuditlogs.bind(delegator);
      vi.spyOn(delegator, 'addAllAuditlogs').mockImplementationOnce(
        async (option) => {
          await during();
          return backfill(option);
        },
      );
    };

    const createDelegator = async () => {
      const created = new ElasticsearchDelegator(
        mock<SocketIoService>(),
        names,
      );
      await created.initClient();
      return created;
    };

    beforeEach(async () => {
      await configManager.loadConfigs();
      // Not `auditlogs-<digits>`: a dev server on the same cluster could clean it up.
      const write = `test-auditlogs-${randomUUID()}`;
      names = { write, read: `${write}-alias` };
      delegator = await createDelegator();
      await Activity.deleteMany({});
      await AuditlogEsSyncStatus.setUnsynced(false);
    });

    afterEach(async () => {
      vi.restoreAllMocks();
      const created = Object.keys(await getLayout());
      if (created.length > 0) await es('DELETE', created.join(','));
      await Activity.deleteMany({});
      await AuditlogEsSyncStatus.setUnsynced(false);
    });

    it('migrates the legacy layout, and can rebuild again afterwards', async () => {
      await givenLegacyLayout(['/_api/a']);

      await delegator.rebuildAuditlogIndex();
      const migrated = await getLayout();
      await delegator.rebuildAuditlogIndex();
      const rebuilt = await getLayout();

      const aliases = [names.write, names.read].sort();
      expect(Object.values(migrated)).toEqual([aliases]);
      expect(Object.values(rebuilt)).toEqual([aliases]);
      expect(Object.keys(rebuilt)).not.toEqual(Object.keys(migrated));
      expect(await getEndpointTypes()).toEqual(['keyword']);
      expect(await suggest('/_api/')).toEqual(['/_api/a']);
      expect((await delegator.getAuditlogInfoForAdmin()).isNormalized).toBe(
        true,
      );
    });

    it.each([
      'legacy',
      'current',
    ])('loses no record written while rebuilding from the %s layout', async (layout) => {
      await givenLegacyLayout(['/_api/before']);
      if (layout === 'current') await delegator.rebuildAuditlogIndex();

      const written = ['/_api/before'];
      let isRebuilding = true;
      // Only replacing the legacy index may fail writes in flight; the change stream
      // retries those.
      const maxAttempts = layout === 'legacy' ? 5 : 1;
      const writeContinuously = async () => {
        while (isRebuilding) {
          const endpoint = `/_api/during-${written.length}`;
          written.push(endpoint);
          // biome-ignore lint/performance/noAwaitInLoops: models a sequential change stream
          const activity = await recordActivity(endpoint);
          for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
              // biome-ignore lint/performance/noAwaitInLoops: sequential retry
              await delegator.bulkSyncAuditlogs([activity], []);
              break;
            } catch (err) {
              if (attempt === maxAttempts) throw err;
            }
          }
        }
      };
      const waitForWrites = async () => {
        const target = written.length + 20;
        await vi.waitFor(() => expect(written.length).toBeGreaterThan(target), {
          timeout: 10_000,
        });
      };

      const writer = writeContinuously();
      try {
        await waitForWrites();
        duringBackfill(waitForWrites);
        await delegator.rebuildAuditlogIndex();
        await waitForWrites();
      } finally {
        isRebuilding = false;
        await writer;
      }

      expect(await suggest('/_api/')).toEqual(written.sort());
      expect(await getEndpointTypes()).toEqual(['keyword']);
    });

    it('keeps serving existing suggestions during and after a failed rebuild, and stays flagged', async () => {
      await givenLegacyLayout(['/_api/a']);
      await delegator.rebuildAuditlogIndex();
      const before = await getLayout();
      let duringRebuild: string[] = [];
      vi.spyOn(delegator, 'addAllAuditlogs').mockImplementationOnce(
        async () => {
          duringRebuild = await suggest('/_api/');
          throw new Error('backfill failed');
        },
      );

      await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow(
        'backfill failed',
      );

      expect(duringRebuild).toEqual(['/_api/a']);
      expect(await suggest('/_api/')).toEqual(['/_api/a']);
      expect(await getLayout()).toEqual(before);
      expect(await AuditlogEsSyncStatus.isUnsynced()).toBe(true);
    });

    it('can rebuild again after the first rebuild from the legacy layout failed', async () => {
      await givenLegacyLayout(['/_api/a']);
      failBackfillOnce();
      await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow();
      expect(await AuditlogEsSyncStatus.isUnsynced()).toBe(true);
      // The admin page only enables its rebuild button in this state.
      expect((await delegator.getAuditlogInfoForAdmin()).isNormalized).toBe(
        true,
      );

      await delegator.rebuildAuditlogIndex();

      expect(await suggest('/_api/')).toEqual(['/_api/a']);
      expect(await AuditlogEsSyncStatus.isUnsynced()).toBe(false);
    });

    it('is not disturbed by another process booting midway', async () => {
      await givenLegacyLayout(['/_api/a']);
      await delegator.rebuildAuditlogIndex();
      const booting = await createDelegator();
      duringBackfill(() => booting.ensureAuditlogIndex());

      await delegator.rebuildAuditlogIndex();

      expect(await suggest('/_api/')).toEqual(['/_api/a']);
      expect(Object.keys(await getLayout())).toHaveLength(1);
    });

    describe('after a process died midway through a rebuild', () => {
      let old: string;

      beforeEach(async () => {
        await givenLegacyLayout(['/_api/a']);
        await delegator.rebuildAuditlogIndex();
        [old] = Object.keys(await getLayout());
        const halfFilled = `${names.write}-1`;
        await es('PUT', halfFilled, { mappings: KEYWORD_MAPPING });
        await es('POST', '_aliases', {
          actions: [
            { remove: { index: old, alias: names.write } },
            { add: { index: halfFilled, alias: names.write } },
          ],
        });
      });

      it('can be normalized and rebuilt', async () => {
        await delegator.normalizeAuditlogIndices();
        expect(Object.keys(await getLayout())).toEqual([old]);

        await delegator.rebuildAuditlogIndex();
        expect(await suggest('/_api/')).toEqual(['/_api/a']);
      });

      it('can be rebuilt directly', async () => {
        await delegator.rebuildAuditlogIndex();

        expect(Object.keys(await getLayout())).toHaveLength(1);
        expect(await suggest('/_api/')).toEqual(['/_api/a']);
      });

      it('returns to the generation serving suggestions when that rebuild fails', async () => {
        failBackfillOnce();
        await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow();

        expect((await getLayout())[old]).toEqual(
          [names.write, names.read].sort(),
        );
        expect(await suggest('/_api/')).toEqual(['/_api/a']);
      });
    });

    it('fails without auto-creating an index when an admin normalizes midway', async () => {
      await givenLegacyLayout(['/_api/a']);
      await delegator.rebuildAuditlogIndex();
      const before = await getLayout();
      duringBackfill(() => delegator.normalizeAuditlogIndices());

      await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow(
        'superseded',
      );

      expect(await getLayout()).toEqual(before);
      expect(await getEndpointTypes()).toEqual(['keyword']);
      expect(await AuditlogEsSyncStatus.isUnsynced()).toBe(true);
    });

    it('fails without auto-creating an index when every index disappears midway', async () => {
      await givenLegacyLayout(['/_api/a']);
      duringBackfill(async () => {
        await es('DELETE', Object.keys(await getLayout()).join(','));
      });

      await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow();

      expect(await getLayout()).toEqual({});
    });

    it('leaves one usable index when several processes boot on an empty cluster', async () => {
      const others = await Promise.all([createDelegator(), createDelegator()]);

      await Promise.allSettled(
        [delegator, ...others].map((d) => d.ensureAuditlogIndex()),
      );

      expect(await getLayout()).toEqual({
        [`${names.write}-0`]: [names.write, names.read].sort(),
      });
      await delegator.bulkSyncAuditlogs([await recordActivity('/_api/a')], []);
      expect(await suggest('/_api/')).toEqual(['/_api/a']);
    });
  },
);
