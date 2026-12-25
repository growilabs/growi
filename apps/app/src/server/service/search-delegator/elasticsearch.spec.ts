import type { estypes } from '@elastic/elasticsearch8';
import mongoose from 'mongoose';
import type { Namespace } from 'socket.io';
import type { MockInstance } from 'vitest';
import {
  type DeepMockProxy,
  type MockProxy,
  mock,
  mockDeep,
} from 'vitest-mock-extended';

import { AuditlogEsSyncStatus } from '~/features/auditlog-es-sync/server';
import { SocketEventName } from '~/interfaces/websocket';
import type { ESQueryTerms } from '~/server/interfaces/search';
import type { ActivityDocument } from '~/server/models/activity';
import { configManager } from '~/server/service/config-manager/config-manager';
import type { SocketIoService } from '~/server/service/socket-io';

import ElasticsearchDelegator from './elasticsearch';
import { injectClient } from './elasticsearch.testing';
import type { ElasticsearchClientDelegator } from './elasticsearch-client-delegator';
import type { ES8ClientDelegator } from './elasticsearch-client-delegator/es8-client-delegator';
import { getClient } from './elasticsearch-client-delegator/get-client';

vi.mock('~/server/service/config-manager/config-manager', () => ({
  default: { getConfig: vi.fn() },
  configManager: { getConfig: vi.fn() },
}));

vi.mock('./elasticsearch-client-delegator/get-client', () => ({
  getClient: vi.fn(),
}));

vi.mock('~/features/auditlog-es-sync/server', () => ({
  AuditlogEsSyncStatus: { setUnsynced: vi.fn() },
}));

export const createMockESQueryTerms = (
  overrides: Partial<ESQueryTerms> = {},
): ESQueryTerms => {
  return {
    match: [],
    not_match: [],
    phrase: [],
    not_phrase: [],
    prefix: [],
    not_prefix: [],
    tag: [],
    not_tag: [],
    author: [],
    not_author: [],
    editor: [],
    not_editor: [],
    group: [],
    not_group: [],
    ...overrides,
  };
};

type AliasesByIndex = Record<string, string[]>;

// Applies index and alias operations to an in-memory cluster, so tests assert the
// resulting layout instead of the calls that produced it.
const fakeCluster = (
  client: DeepMockProxy<ES8ClientDelegator>,
  initial: AliasesByIndex,
) => {
  let layout: AliasesByIndex = { ...initial };
  const { indices } = client;
  const drop = (names: string[]) => {
    layout = Object.fromEntries(
      Object.entries(layout).filter(([index]) => !names.includes(index)),
    );
  };

  indices.getAlias.mockImplementation(async () =>
    Object.fromEntries(
      Object.entries(layout).map(([index, aliases]) => [
        index,
        { aliases: Object.fromEntries(aliases.map((a) => [a, {}])) },
      ]),
    ),
  );
  indices.create.mockImplementation(async ({ index, aliases }) => {
    layout = { ...layout, [index]: Object.keys(aliases ?? {}) };
    return mock<estypes.IndicesCreateResponse>();
  });
  indices.delete.mockImplementation(async ({ index }) => {
    drop([index].flat());
    return mock<estypes.IndicesDeleteResponse>();
  });
  indices.updateAliases.mockImplementation(async ({ actions = [] }) => {
    // All or nothing, like Elasticsearch.
    let next = layout;
    const aliasesOf = (index: string): string[] => {
      if (next[index] == null) throw new Error(`no such index [${index}]`);
      return next[index];
    };
    for (const { add, remove, remove_index: removeIndex } of actions) {
      if (add?.index != null && add.alias != null) {
        next = { ...next, [add.index]: [...aliasesOf(add.index), add.alias] };
      }
      if (remove?.index != null && remove.alias != null) {
        const { index, alias } = remove;
        const aliases = aliasesOf(index);
        if (remove.must_exist && !aliases.includes(alias.toString())) {
          throw new Error(`aliases [${alias}] missing`);
        }
        next = { ...next, [index]: aliases.filter((a) => a !== alias) };
      }
      if (removeIndex?.index != null) {
        aliasesOf(removeIndex.index);
        next = Object.fromEntries(
          Object.entries(next).filter(([index]) => index !== removeIndex.index),
        );
      }
    }
    layout = next;
    return mock<estypes.IndicesUpdateAliasesResponse>();
  });
  indices.stats.mockResolvedValue(
    mock<estypes.IndicesStatsResponse>({ indices: {} }),
  );

  return { getLayout: () => layout };
};

describe('ElasticsearchDelegator', () => {
  let delegator: ElasticsearchDelegator;
  let mockSocketIo: MockProxy<SocketIoService>;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(configManager.getConfig).mockImplementation((key) => {
      if (key === 'app:elasticsearchVersion') return 8;
      return false;
    });

    mockSocketIo = mock<SocketIoService>();
    delegator = new ElasticsearchDelegator(mockSocketIo);
  });

  describe('appendCriteriaForQueryString()', () => {
    it('adds no filter clause when no author/editor terms are present', () => {
      const terms = createMockESQueryTerms();
      const query = delegator.createSearchQuery();

      delegator.appendCriteriaForQueryString(query, terms);

      expect(query.body?.query.bool?.filter).toEqual([]);
    });

    it('filters by author via a should (OR) clause', () => {
      const terms = createMockESQueryTerms({ author: ['dennis'] });
      const query = delegator.createSearchQuery();

      delegator.appendCriteriaForQueryString(query, terms);

      expect(query.body?.query.bool?.filter).toContainEqual({
        bool: { should: [{ term: { username: 'dennis' } }] },
      });
    });

    it('excludes the author via a must_not clause', () => {
      const terms = createMockESQueryTerms({ not_author: ['dennis'] });
      const query = delegator.createSearchQuery();

      delegator.appendCriteriaForQueryString(query, terms);

      expect(query.body?.query.bool?.filter).toContainEqual({
        bool: { must_not: [{ term: { username: 'dennis' } }] },
      });
    });

    it('filters by editor via a should (OR) clause', () => {
      const terms = createMockESQueryTerms({ editor: ['dennis'] });
      const query = delegator.createSearchQuery();

      delegator.appendCriteriaForQueryString(query, terms);

      expect(query.body?.query.bool?.filter).toContainEqual({
        bool: { should: [{ term: { last_update_username: 'dennis' } }] },
      });
    });

    it('excludes the editor via a must_not clause', () => {
      const terms = createMockESQueryTerms({ not_editor: ['alice'] });
      const query = delegator.createSearchQuery();

      delegator.appendCriteriaForQueryString(query, terms);

      expect(query.body?.query.bool?.filter).toContainEqual({
        bool: { must_not: [{ term: { last_update_username: 'alice' } }] },
      });
    });

    it('combines author and editor as separate AND-ed filter clauses', () => {
      const terms = createMockESQueryTerms({
        editor: ['dennis'],
        author: ['alice'],
      });
      const query = delegator.createSearchQuery();

      delegator.appendCriteriaForQueryString(query, terms);

      expect(query.body?.query.bool?.filter).toContainEqual({
        bool: { should: [{ term: { last_update_username: 'dennis' } }] },
      });
      expect(query.body?.query.bool?.filter).toContainEqual({
        bool: { should: [{ term: { username: 'alice' } }] },
      });
    });

    it('combines two authors into a single OR (should) clause', () => {
      const terms = createMockESQueryTerms({ author: ['dennis', 'alice'] });
      const query = delegator.createSearchQuery();

      delegator.appendCriteriaForQueryString(query, terms);

      expect(query.body?.query.bool?.filter).toContainEqual({
        bool: {
          should: [
            { term: { username: 'dennis' } },
            { term: { username: 'alice' } },
          ],
        },
      });
    });

    it('combines two editors into a single OR (should) clause', () => {
      const terms = createMockESQueryTerms({ editor: ['dennis', 'alice'] });
      const query = delegator.createSearchQuery();

      delegator.appendCriteriaForQueryString(query, terms);

      expect(query.body?.query.bool?.filter).toContainEqual({
        bool: {
          should: [
            { term: { last_update_username: 'dennis' } },
            { term: { last_update_username: 'alice' } },
          ],
        },
      });
    });
  });

  describe('appendCriteriaForGroupFilter()', () => {
    it('filters by group via a terms filter clause', () => {
      const terms = createMockESQueryTerms({ group: ['dev-1'] });
      const query = delegator.createSearchQuery();

      const resolvedFilterData = {
        groupIds: ['id1'],
        notGroupIds: [],
      };

      delegator.appendCriteriaForGroupFilter(query, terms, resolvedFilterData);

      expect(query.body?.query.bool?.filter).toContainEqual({
        terms: { granted_groups: ['id1'] },
      });
    });

    it('excludes the group via a must_not clause', () => {
      const terms = createMockESQueryTerms({ not_group: ['dev-1'] });
      const query = delegator.createSearchQuery();

      const resolvedFilterData = {
        groupIds: [],
        notGroupIds: ['id1'],
      };

      delegator.appendCriteriaForGroupFilter(query, terms, resolvedFilterData);

      expect(query.body?.query.bool?.must_not).toContainEqual({
        terms: { granted_groups: ['id1'] },
      });
    });

    it('combines two groups into a single terms filter clause', () => {
      const terms = createMockESQueryTerms({ group: ['dev-1', 'dev-2'] });
      const query = delegator.createSearchQuery();

      const resolvedFilterData = {
        groupIds: ['id1', 'id2'],
        notGroupIds: [],
      };

      delegator.appendCriteriaForGroupFilter(query, terms, resolvedFilterData);

      expect(query.body?.query.bool?.filter).toContainEqual({
        terms: { granted_groups: ['id1', 'id2'] },
      });
    });

    it('applies group as a filter clause and not-group as a must_not clause', () => {
      const terms = createMockESQueryTerms({
        group: ['dev-1'],
        not_group: ['dev-2'],
      });
      const query = delegator.createSearchQuery();

      const resolvedFilterData = {
        groupIds: ['id1'],
        notGroupIds: ['id2'],
      };

      delegator.appendCriteriaForGroupFilter(query, terms, resolvedFilterData);

      expect(query.body?.query.bool?.filter).toContainEqual({
        terms: { granted_groups: ['id1'] },
      });
      expect(query.body?.query.bool?.must_not).toContainEqual({
        terms: { granted_groups: ['id2'] },
      });
    });

    it('keeps the positive group clause even when no group ids resolve (matching nothing)', () => {
      const terms = createMockESQueryTerms({ group: ['nonexistent'] });
      const query = delegator.createSearchQuery();

      const resolvedFilterData = {
        groupIds: [],
        notGroupIds: [],
      };

      delegator.appendCriteriaForGroupFilter(query, terms, resolvedFilterData);

      expect(query.body?.query.bool?.filter).toContainEqual({
        terms: { granted_groups: [] },
      });
    });

    it('does nothing when resolvedFilterData is undefined', () => {
      const terms = createMockESQueryTerms({ group: ['dev-1'] });
      const query = delegator.createSearchQuery();

      const resolvedFilterData = undefined;

      delegator.appendCriteriaForGroupFilter(query, terms, resolvedFilterData);

      expect(query.body?.query.bool?.filter).toBeUndefined();
      expect(query.body?.query.bool?.must_not).toBeUndefined();
    });

    it('keeps the negative group clause even when no not-group ids resolve (excluding nothing)', () => {
      const terms = createMockESQueryTerms({ not_group: ['nonexistent'] });
      const query = delegator.createSearchQuery();

      const resolvedFilterData = {
        groupIds: [],
        notGroupIds: [],
      };

      delegator.appendCriteriaForGroupFilter(query, terms, resolvedFilterData);

      expect(query.body?.query.bool?.must_not).toContainEqual({
        terms: { granted_groups: [] },
      });
    });

    it('pushes no group clause when no group terms are present', () => {
      const terms = createMockESQueryTerms();
      const query = delegator.createSearchQuery();

      const resolvedFilterData = {
        groupIds: [],
        notGroupIds: [],
      };

      delegator.appendCriteriaForGroupFilter(query, terms, resolvedFilterData);

      expect(query.body?.query.bool?.filter).toEqual([]);
      expect(query.body?.query.bool?.must_not).toEqual([]);
    });
  });

  // Contract of dropping Elasticsearch 7 support: the delegator must be
  // constructable only for the supported versions (8, 9) and must reject any
  // other value of ELASTICSEARCH_VERSION with a clear error instead of silently
  // falling back.
  describe('ElasticsearchDelegator constructor — supported version gate', () => {
    // Use the same module-mocked configManager the rest of the file relies on
    // (a vi.spyOn + restoreAllMocks strategy here would clobber that module mock
    // and break the shared beforeEach for later tests).
    const stubElasticsearchVersion = (version: number | undefined) => {
      vi.mocked(configManager.getConfig).mockImplementation((key: string) => {
        if (key === 'app:elasticsearchVersion') return version;
        if (key === 'app:elasticsearchReindexOnBoot') return false;
        return undefined;
      });
    };

    it.each([8, 9])('accepts supported version %i', (version) => {
      stubElasticsearchVersion(version);
      expect(() => new ElasticsearchDelegator(mockSocketIo)).not.toThrow();
    });

    it('rejects Elasticsearch 7 (support removed)', () => {
      stubElasticsearchVersion(7);
      expect(() => new ElasticsearchDelegator(mockSocketIo)).toThrow(
        'Unsupported Elasticsearch version',
      );
    });

    it.each([
      6,
      10,
      undefined,
    ])('rejects unsupported/invalid version %s', (version) => {
      stubElasticsearchVersion(version);
      expect(() => new ElasticsearchDelegator(mockSocketIo)).toThrow(
        'Unsupported Elasticsearch version',
      );
    });
  });

  describe('searchAuditlogByFuzzyWildcard()', () => {
    const makeBuckets = (keys: string[]) =>
      keys.map((key) => ({ key, doc_count: 1 }));

    describe('ES8/9 path', () => {
      let mockES8Client: MockProxy<ES8ClientDelegator>;

      beforeEach(() => {
        mockES8Client = mock<ES8ClientDelegator>({ delegatorVersion: 8 });
        mockES8Client.search.mockResolvedValue(
          mock<estypes.SearchResponse>({
            aggregations: {
              unique_values: { buckets: makeBuckets(['alice', 'bob']) },
            },
          }),
        );
        injectClient(delegator, mockES8Client);
      });

      it('should escape *, ?, \\ in query', async () => {
        await delegator.searchAuditlogByFuzzyWildcard(
          'username',
          'a*b?c\\d',
          10,
        );

        expect(mockES8Client.search).toHaveBeenCalledWith(
          expect.objectContaining({
            query: expect.objectContaining({
              bool: expect.objectContaining({
                should: expect.arrayContaining([
                  expect.objectContaining({
                    wildcard: expect.objectContaining({
                      username: expect.objectContaining({
                        value: 'a\\*b\\?c\\\\d*',
                        case_insensitive: true,
                      }),
                    }),
                  }),
                  expect.objectContaining({
                    fuzzy: expect.objectContaining({
                      username: expect.objectContaining({
                        value: 'a\\*b\\?c\\\\d',
                        fuzziness: 'AUTO',
                      }),
                    }),
                  }),
                ]),
              }),
            }),
          }),
        );
      });

      it('should match endpoint by case-sensitive prefix only, without fuzzy', async () => {
        await delegator.searchAuditlogByFuzzyWildcard(
          'endpoint',
          '/_api/v3/page',
          10,
        );

        expect(mockES8Client.search).toHaveBeenCalledWith(
          expect.objectContaining({
            query: {
              bool: {
                should: [
                  {
                    wildcard: {
                      endpoint: {
                        value: '/_api/v3/page*',
                        case_insensitive: false,
                      },
                    },
                  },
                ],
              },
            },
          }),
        );
      });

      it('should use auditlogs-alias as index', async () => {
        await delegator.searchAuditlogByFuzzyWildcard('username', 'alice', 10);

        expect(mockES8Client.search).toHaveBeenCalledWith(
          expect.objectContaining({ index: 'auditlogs-alias' }),
        );
      });

      it('should use flat format without body wrapper', async () => {
        await delegator.searchAuditlogByFuzzyWildcard('username', 'alice', 10);

        expect(mockES8Client.search).toHaveBeenCalledWith(
          expect.objectContaining({ size: 0 }),
        );
        expect(mockES8Client.search).not.toHaveBeenCalledWith(
          expect.objectContaining({ body: expect.anything() }),
        );
      });

      it('should pass limit to terms.size', async () => {
        await delegator.searchAuditlogByFuzzyWildcard('username', 'alice', 5);

        expect(mockES8Client.search).toHaveBeenCalledWith(
          expect.objectContaining({
            aggs: expect.objectContaining({
              unique_values: expect.objectContaining({
                terms: expect.objectContaining({ size: 5 }),
              }),
            }),
          }),
        );
      });

      it('should return bucket keys as string array', async () => {
        const result = await delegator.searchAuditlogByFuzzyWildcard(
          'username',
          'alice',
          10,
        );

        expect(result).toEqual(['alice', 'bob']);
      });

      it('should return [] when rawBuckets is not an array', async () => {
        mockES8Client.search.mockResolvedValue(
          mock<estypes.SearchResponse>({
            aggregations: { unique_values: { buckets: 'invalid' } },
          }),
        );

        const result = await delegator.searchAuditlogByFuzzyWildcard(
          'username',
          'alice',
          10,
        );

        expect(result).toEqual([]);
      });
    });

    describe('unknown client type', () => {
      beforeEach(() => {
        injectClient(delegator, {
          delegatorVersion: 0,
        } as unknown as ElasticsearchClientDelegator);
      });

      it('should return []', async () => {
        const result = await delegator.searchAuditlogByFuzzyWildcard(
          'username',
          'alice',
          10,
        );

        expect(result).toEqual([]);
      });
    });
  });

  describe.each([
    'ensureAuditlogIndex',
    'normalizeAuditlogIndices',
  ] as const)('%s()', (method) => {
    let mockES8Client: DeepMockProxy<ES8ClientDelegator>;

    beforeEach(() => {
      mockES8Client = mockDeep<ES8ClientDelegator>({ delegatorVersion: 8 });
      injectClient(delegator, mockES8Client);
    });

    it.each<[string, AliasesByIndex, AliasesByIndex]>([
      [
        'creates the first generation with both aliases on an empty cluster',
        {},
        { 'auditlogs-0': ['auditlogs', 'auditlogs-alias'] },
      ],
      [
        'keeps the legacy layout as it is',
        { auditlogs: ['auditlogs-alias'] },
        { auditlogs: ['auditlogs-alias'] },
      ],
      [
        'attaches a missing read alias',
        { auditlogs: [] },
        { auditlogs: ['auditlogs-alias'] },
      ],
      [
        'attaches a missing write alias',
        { 'auditlogs-1': ['auditlogs-alias'] },
        { 'auditlogs-1': ['auditlogs-alias', 'auditlogs'] },
      ],
    ])('%s', async (_name, initial, expected) => {
      const cluster = fakeCluster(mockES8Client, initial);

      await delegator[method]();

      expect(cluster.getLayout()).toEqual(expected);
    });

    // This is the only path by which a field added to the mapping reaches an upgraded
    // instance that has not been rebuilt.
    it('pushes the current mapping onto the index', async () => {
      fakeCluster(mockES8Client, { auditlogs: ['auditlogs-alias'] });

      await delegator[method]();

      expect(mockES8Client.indices.putMapping).toHaveBeenCalledWith({
        index: 'auditlogs',
        properties: {
          username: { type: 'keyword' },
          endpoint: { type: 'keyword' },
        },
      });
    });

    it('attaches the alias even when the mapping update is rejected', async () => {
      const cluster = fakeCluster(mockES8Client, { auditlogs: [] });
      mockES8Client.indices.putMapping.mockRejectedValue(
        new Error('illegal_argument_exception'),
      );

      await expect(delegator[method]()).rejects.toThrow(
        'illegal_argument_exception',
      );
      expect(cluster.getLayout()).toEqual({ auditlogs: ['auditlogs-alias'] });
    });

    describe('when the existing index predates a mapped field', () => {
      const givenExistingProperties = (
        properties: Record<string, { type: 'keyword' }>,
      ) => {
        mockES8Client.indices.getMapping.mockResolvedValue({
          auditlogs: { mappings: { properties } },
        });
      };

      beforeEach(() => {
        fakeCluster(mockES8Client, { auditlogs: ['auditlogs-alias'] });
      });

      // Documents indexed before the field existed never carry it, so only a
      // rebuild makes them findable by it.
      it('flags the auditlog index as needing a rebuild', async () => {
        givenExistingProperties({ username: { type: 'keyword' } });

        await delegator[method]();

        expect(AuditlogEsSyncStatus.setUnsynced).toHaveBeenCalledWith(true);
      });

      it('does not flag the index when every mapped field already exists', async () => {
        givenExistingProperties({
          username: { type: 'keyword' },
          endpoint: { type: 'keyword' },
        });

        await delegator[method]();

        expect(AuditlogEsSyncStatus.setUnsynced).not.toHaveBeenCalled();
      });

      it('still completes the mapping sync when the flag cannot be saved', async () => {
        givenExistingProperties({ username: { type: 'keyword' } });
        vi.mocked(AuditlogEsSyncStatus.setUnsynced).mockRejectedValueOnce(
          new Error('prisma unavailable'),
        );

        await expect(delegator[method]()).resolves.toBeUndefined();
        expect(mockES8Client.indices.putMapping).toHaveBeenCalled();
      });
    });
  });

  describe('auditlog index layouts that boot and admin normalization treat differently', () => {
    let mockES8Client: DeepMockProxy<ES8ClientDelegator>;

    beforeEach(() => {
      mockES8Client = mockDeep<ES8ClientDelegator>({ delegatorVersion: 8 });
      injectClient(delegator, mockES8Client);
    });

    const SPLIT: AliasesByIndex = {
      'auditlogs-1': ['auditlogs-alias'],
      'auditlogs-2': ['auditlogs'],
    };

    // Another process may be in the middle of this rebuild.
    it('leaves aliases on different generations alone at boot', async () => {
      const cluster = fakeCluster(mockES8Client, SPLIT);

      await delegator.ensureAuditlogIndex();

      expect(cluster.getLayout()).toEqual(SPLIT);
    });

    it('converges on the generation serving suggestions when an admin normalizes', async () => {
      const cluster = fakeCluster(mockES8Client, SPLIT);

      await delegator.normalizeAuditlogIndices();

      expect(cluster.getLayout()).toEqual({
        'auditlogs-1': ['auditlogs-alias', 'auditlogs'],
      });
    });

    it('drops a tmp index left by an older version only when an admin normalizes', async () => {
      const leftover = { auditlogs: [], 'auditlogs-tmp': ['auditlogs-alias'] };
      const cluster = fakeCluster(mockES8Client, leftover);

      await delegator.ensureAuditlogIndex();
      expect(cluster.getLayout()).toEqual(leftover);

      await delegator.normalizeAuditlogIndices();
      expect(cluster.getLayout()).toEqual({ auditlogs: ['auditlogs-alias'] });
    });

    it('replaces generations without any alias only when an admin normalizes', async () => {
      const cluster = fakeCluster(mockES8Client, { 'auditlogs-0': [] });

      await expect(delegator.ensureAuditlogIndex()).rejects.toThrow();
      expect(cluster.getLayout()).toEqual({ 'auditlogs-0': [] });

      await delegator.normalizeAuditlogIndices();
      expect(cluster.getLayout()).toEqual({
        'auditlogs-0': ['auditlogs', 'auditlogs-alias'],
      });
    });
  });

  describe('rebuildAuditlogIndex()', () => {
    let mockES8Client: DeepMockProxy<ES8ClientDelegator>;
    let mockAdminSocket: MockProxy<Namespace>;
    let addAllAuditlogsSpy: MockInstance<
      ElasticsearchDelegator['addAllAuditlogs']
    >;

    const OLD = 'auditlogs-1';
    const BOTH = ['auditlogs', 'auditlogs-alias'];

    const newGenerationIn = (layout: AliasesByIndex): string | undefined =>
      Object.keys(layout).find((index) => /^auditlogs-\d{13}$/.test(index));

    beforeEach(() => {
      mockES8Client = mockDeep<ES8ClientDelegator>({ delegatorVersion: 8 });
      injectClient(delegator, mockES8Client);
      mockAdminSocket = mock<Namespace>();
      mockSocketIo.getAdminSocket.mockReturnValue(mockAdminSocket);
      vi.mocked(AuditlogEsSyncStatus.setUnsynced).mockResolvedValue();
      // addAllAuditlogs streams from MongoDB, so it cannot run in a unit test.
      addAllAuditlogsSpy = vi
        .spyOn(delegator, 'addAllAuditlogs')
        .mockResolvedValue({ totalCount: 100, count: 100 });
    });

    it.each<[string, AliasesByIndex]>([
      ['the current layout', { [OLD]: BOTH }],
      ['the legacy layout', { auditlogs: ['auditlogs-alias'] }],
      ['an empty cluster', {}],
      [
        'a rebuild that crashed midway',
        {
          [OLD]: ['auditlogs-alias'],
          'auditlogs-2': ['auditlogs'],
          'auditlogs-tmp': [],
        },
      ],
    ])('ends with both names on one new generation, from %s', async (_name, initial) => {
      const cluster = fakeCluster(mockES8Client, initial);

      await delegator.rebuildAuditlogIndex();

      const layout = cluster.getLayout();
      const created = newGenerationIn(layout);
      expect(Object.keys(layout)).toEqual([created]);
      expect(Object.values(layout)[0].toSorted()).toEqual(BOTH);
    });

    // The backfill has to start after live writes moved, or a write landing in between
    // would be in neither the old snapshot nor the new generation.
    it('backfills once live writes go to the new generation, while suggestions stay on the old one', async () => {
      const cluster = fakeCluster(mockES8Client, { [OLD]: BOTH });
      let layoutAtBackfill: AliasesByIndex = {};
      addAllAuditlogsSpy.mockImplementation(async () => {
        layoutAtBackfill = cluster.getLayout();
        return { totalCount: 0, count: 0 };
      });

      await delegator.rebuildAuditlogIndex();

      const created = newGenerationIn(layoutAtBackfill);
      expect(layoutAtBackfill).toEqual({
        [OLD]: ['auditlogs-alias'],
        [created ?? '']: ['auditlogs'],
      });
    });

    it('raises the unsynced flag before touching any index and clears it on success', async () => {
      const cluster = fakeCluster(mockES8Client, { [OLD]: BOTH });
      const flagChanges: { value: boolean; indices: string[] }[] = [];
      vi.mocked(AuditlogEsSyncStatus.setUnsynced).mockImplementation(
        async (value) => {
          flagChanges.push({
            value,
            indices: Object.keys(cluster.getLayout()),
          });
        },
      );

      await delegator.rebuildAuditlogIndex();

      const created = newGenerationIn(cluster.getLayout());
      expect(flagChanges).toEqual([
        { value: true, indices: [OLD] },
        { value: false, indices: [created] },
      ]);
    });

    it('fails without touching the indices when the unsynced flag cannot be raised', async () => {
      const cluster = fakeCluster(mockES8Client, {
        [OLD]: BOTH,
        'auditlogs-2': [],
      });
      vi.mocked(AuditlogEsSyncStatus.setUnsynced).mockRejectedValue(
        new Error('db unavailable'),
      );

      await expect(
        delegator.rebuildAuditlogIndex({ shouldEmitProgress: true }),
      ).rejects.toThrow('db unavailable');

      expect(cluster.getLayout()).toEqual({ [OLD]: BOTH, 'auditlogs-2': [] });
      expect(mockAdminSocket.emit).toHaveBeenCalledWith(
        SocketEventName.AuditlogRebuildingFailed,
        { error: 'db unavailable' },
      );
    });

    describe('when the backfill fails', () => {
      beforeEach(() => {
        addAllAuditlogsSpy.mockRejectedValue(new Error('backfill failed'));
      });

      it('returns to the old generation and keeps the unsynced flag', async () => {
        const cluster = fakeCluster(mockES8Client, { [OLD]: BOTH });

        await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow(
          'backfill failed',
        );

        expect(Object.keys(cluster.getLayout())).toEqual([OLD]);
        expect(cluster.getLayout()[OLD].toSorted()).toEqual(BOTH);
        expect(AuditlogEsSyncStatus.setUnsynced).toHaveBeenLastCalledWith(true);
      });

      // The index being written to must never be removed by the request that moves the
      // alias off it: Elasticsearch can fail writes in flight.
      it('deletes the new generation only after live writes have left it', async () => {
        const cluster = fakeCluster(mockES8Client, { [OLD]: BOTH });
        const aliasesWhenDeleted: string[][] = [];
        const applyDelete =
          mockES8Client.indices.delete.getMockImplementation();
        mockES8Client.indices.delete.mockImplementation(async (params) => {
          aliasesWhenDeleted.push(
            ...[params.index].flat().map((index) => cluster.getLayout()[index]),
          );
          return (
            (await applyDelete?.(params)) ??
            mock<estypes.IndicesDeleteResponse>()
          );
        });

        await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow();

        expect(aliasesWhenDeleted).toEqual([[]]);
      });

      it('keeps the new generation usable when a legacy migration left nothing to return to', async () => {
        const cluster = fakeCluster(mockES8Client, {
          auditlogs: ['auditlogs-alias'],
        });

        await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow(
          'backfill failed',
        );

        expect(Object.values(cluster.getLayout())).toEqual([BOTH]);
        expect(AuditlogEsSyncStatus.setUnsynced).toHaveBeenLastCalledWith(true);
      });

      // The admin page re-reads the index state once on this event, and a split layout
      // would leave its rebuild button disabled.
      it('emits AuditlogRebuildingFailed only after the rollback', async () => {
        fakeCluster(mockES8Client, { [OLD]: BOTH });
        let normalizedAtEvent: Promise<boolean> | undefined;
        mockAdminSocket.emit.mockImplementation((event) => {
          if (event === SocketEventName.AuditlogRebuildingFailed) {
            normalizedAtEvent = delegator
              .getAuditlogInfoForAdmin()
              .then((info) => info.isNormalized);
          }
          return true;
        });

        await expect(
          delegator.rebuildAuditlogIndex({ shouldEmitProgress: true }),
        ).rejects.toThrow('backfill failed');

        await expect(normalizedAtEvent).resolves.toBe(true);
        expect(mockAdminSocket.emit).not.toHaveBeenCalledWith(
          SocketEventName.FinishAddAuditlog,
          expect.anything(),
        );
      });

      // The old generation may lack fields that the new one was created with.
      it('pushes the mapping again before the next live write', async () => {
        fakeCluster(mockES8Client, { [OLD]: BOTH });
        mockES8Client.bulk.mockResolvedValue({
          errors: false,
          items: [],
          took: 0,
        });
        await delegator.ensureAuditlogIndex();
        await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow();
        mockES8Client.indices.putMapping.mockClear();

        await delegator.bulkSyncAuditlogs([], [new mongoose.Types.ObjectId()]);

        expect(mockES8Client.indices.putMapping).toHaveBeenCalled();
      });

      it('rethrows the original error even when the rollback fails', async () => {
        fakeCluster(mockES8Client, { [OLD]: BOTH });
        addAllAuditlogsSpy.mockImplementation(async () => {
          mockES8Client.indices.updateAliases.mockRejectedValue(
            new Error('rollback failed'),
          );
          throw new Error('backfill failed');
        });

        await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow(
          'backfill failed',
        );
      });
    });

    // Elasticsearch may still apply a request that timed out on the client.
    it('keeps the new generation when a timed-out switch could still be applied', async () => {
      const cluster = fakeCluster(mockES8Client, { [OLD]: BOTH });
      const applySwitch =
        mockES8Client.indices.updateAliases.getMockImplementation();
      let applyLate: (() => unknown) | undefined;
      mockES8Client.indices.updateAliases.mockImplementationOnce(
        async (params) => {
          applyLate = () => applySwitch?.(params);
          throw new Error('Request timed out');
        },
      );

      await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow(
        'Request timed out',
      );
      await applyLate?.();

      const writeTargets = Object.values(cluster.getLayout()).filter(
        (aliases) => aliases.includes('auditlogs'),
      );
      expect(writeTargets).toHaveLength(1);
      expect(AuditlogEsSyncStatus.setUnsynced).not.toHaveBeenCalledWith(false);
    });

    it('fails and keeps the flag when live writes are moved away just before it finishes', async () => {
      const cluster = fakeCluster(mockES8Client, { [OLD]: BOTH });
      const apply = mockES8Client.indices.updateAliases.getMockImplementation();
      mockES8Client.indices.updateAliases.mockImplementation(async (params) => {
        const isFinishing = params?.actions?.some(
          (action) => action.remove_index != null,
        );
        const created = newGenerationIn(cluster.getLayout()) ?? '';
        if (isFinishing) {
          await apply?.({
            actions: [
              { remove: { index: created, alias: 'auditlogs' } },
              { add: { index: OLD, alias: 'auditlogs' } },
            ],
          });
        }
        return (
          (await apply?.(params)) ??
          mock<estypes.IndicesUpdateAliasesResponse>()
        );
      });

      await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow('missing');

      expect(cluster.getLayout()[OLD].toSorted()).toEqual(BOTH);
      expect(AuditlogEsSyncStatus.setUnsynced).not.toHaveBeenCalledWith(false);
    });

    it('rejects a second rebuild while one is running, without disturbing it', async () => {
      const cluster = fakeCluster(mockES8Client, { [OLD]: BOTH });
      let second: PromiseSettledResult<unknown> | undefined;
      addAllAuditlogsSpy.mockImplementationOnce(async () => {
        [second] = await Promise.allSettled([
          delegator.rebuildAuditlogIndex({ shouldEmitProgress: true }),
        ]);
        return { totalCount: 1, count: 1 };
      });

      await delegator.rebuildAuditlogIndex({ shouldEmitProgress: true });

      expect(second?.status).toBe('rejected');
      expect(Object.keys(cluster.getLayout())).toHaveLength(1);
      expect(mockAdminSocket.emit).not.toHaveBeenCalledWith(
        SocketEventName.AuditlogRebuildingFailed,
        expect.anything(),
      );
    });

    it('accepts a new rebuild after a failed one', async () => {
      fakeCluster(mockES8Client, { [OLD]: BOTH });
      addAllAuditlogsSpy.mockRejectedValueOnce(new Error('backfill failed'));
      await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow();

      await expect(delegator.rebuildAuditlogIndex()).resolves.toEqual({
        totalCount: 100,
        count: 100,
      });
    });

    it('keeps the old generation when creating the new one fails', async () => {
      const cluster = fakeCluster(mockES8Client, { [OLD]: BOTH });
      mockES8Client.indices.create.mockRejectedValue(new Error('forbidden'));

      await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow(
        'forbidden',
      );

      expect(cluster.getLayout()).toEqual({ [OLD]: BOTH });
      expect(addAllAuditlogsSpy).not.toHaveBeenCalled();
    });

    it('fails instead of reporting success when an admin normalizes during the backfill', async () => {
      const cluster = fakeCluster(mockES8Client, { [OLD]: BOTH });
      addAllAuditlogsSpy.mockImplementation(async () => {
        await delegator.normalizeAuditlogIndices();
        return { totalCount: 0, count: 0 };
      });

      await expect(delegator.rebuildAuditlogIndex()).rejects.toThrow(
        'superseded',
      );

      expect(Object.keys(cluster.getLayout())).toEqual([OLD]);
      expect(AuditlogEsSyncStatus.setUnsynced).not.toHaveBeenCalledWith(false);
    });

    it('returns the counts and emits FinishAddAuditlog on success', async () => {
      fakeCluster(mockES8Client, { [OLD]: BOTH });

      const result = await delegator.rebuildAuditlogIndex({
        shouldEmitProgress: true,
      });

      expect(result).toEqual({ totalCount: 100, count: 100 });
      expect(mockAdminSocket.emit).toHaveBeenCalledWith(
        SocketEventName.FinishAddAuditlog,
        { totalCount: 100, count: 100 },
      );
    });

    // The ES rebuild itself succeeded, so the client should not be left stuck in a
    // processing state just because the unrelated flag write failed.
    it('still emits FinishAddAuditlog when clearing the unsynced flag fails', async () => {
      fakeCluster(mockES8Client, { [OLD]: BOTH });
      vi.mocked(AuditlogEsSyncStatus.setUnsynced).mockImplementation(
        async (value) => {
          if (!value) throw new Error('db unavailable');
        },
      );

      await delegator.rebuildAuditlogIndex({ shouldEmitProgress: true });

      expect(mockAdminSocket.emit).toHaveBeenCalledWith(
        SocketEventName.FinishAddAuditlog,
        { totalCount: 100, count: 100 },
      );
    });
  });

  describe('rebuildIndex()', () => {
    let mockES8Client: DeepMockProxy<ES8ClientDelegator>;
    let addAllPagesSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      mockES8Client = mockDeep<ES8ClientDelegator>({ delegatorVersion: 8 });
      injectClient(delegator, mockES8Client);
      mockES8Client.indices.exists.mockResolvedValue(false);
      // addAllPages streams from MongoDB, so it cannot run in a unit test — stub it.
      addAllPagesSpy = vi
        .spyOn(delegator, 'addAllPages')
        .mockResolvedValue({ totalCount: 0, count: 0 });
    });

    describe('with shouldEmitProgress: true', () => {
      let mockAdminSocket: MockProxy<Namespace>;

      beforeEach(() => {
        mockAdminSocket = mock<Namespace>();
        mockSocketIo.getAdminSocket.mockReturnValue(mockAdminSocket);
      });

      it('emits FinishAddPage only after normalizeIndices has completed', async () => {
        addAllPagesSpy.mockResolvedValue({ totalCount: 10, count: 10 });
        const normalizeSpy = vi.spyOn(delegator, 'normalizeIndices');

        await delegator.rebuildIndex({ shouldEmitProgress: true });

        expect(mockAdminSocket.emit).toHaveBeenCalledOnce();
        expect(mockAdminSocket.emit).toHaveBeenCalledWith(
          SocketEventName.FinishAddPage,
          { totalCount: 10, count: 10 },
        );
        // Regression guard: previously FinishAddPage fired from within addAllPages,
        // racing the client's post-finish isNormalized poll against normalizeIndices.
        expect(normalizeSpy.mock.invocationCallOrder[0]).toBeLessThan(
          vi.mocked(mockAdminSocket.emit).mock.invocationCallOrder[0],
        );
      });

      it('still emits FinishAddPage when normalizeIndices fails after a successful rebuild', async () => {
        addAllPagesSpy.mockResolvedValue({ totalCount: 10, count: 10 });
        vi.spyOn(delegator, 'normalizeIndices').mockRejectedValue(
          new Error('normalize failed'),
        );

        // Regression guard: previously an unswallowed normalize failure in the
        // `finally` block masked a successful rebuild, rejecting rebuildIndex
        // and leaving the client stuck (no FinishAddPage, no RebuildingFailed).
        await expect(
          delegator.rebuildIndex({ shouldEmitProgress: true }),
        ).resolves.toBeUndefined();

        expect(mockAdminSocket.emit).toHaveBeenCalledWith(
          SocketEventName.FinishAddPage,
          { totalCount: 10, count: 10 },
        );
      });

      it('does not emit FinishAddPage when the rebuild fails', async () => {
        mockES8Client.reindex.mockRejectedValue(new Error('reindex failed'));

        await expect(
          delegator.rebuildIndex({ shouldEmitProgress: true }),
        ).rejects.toThrow('reindex failed');

        expect(mockAdminSocket.emit).toHaveBeenCalledWith(
          SocketEventName.RebuildingFailed,
          { error: 'reindex failed' },
        );
        expect(mockAdminSocket.emit).not.toHaveBeenCalledWith(
          SocketEventName.FinishAddPage,
          expect.anything(),
        );
      });
    });

    it('does not emit any socket event when shouldEmitProgress is false', async () => {
      const mockAdminSocket = mock<Namespace>();
      mockSocketIo.getAdminSocket.mockReturnValue(mockAdminSocket);

      await delegator.rebuildIndex({ shouldEmitProgress: false });

      expect(mockAdminSocket.emit).not.toHaveBeenCalled();
    });
  });

  describe('getAuditlogInfoForAdmin()', () => {
    let mockES8Client: DeepMockProxy<ES8ClientDelegator>;

    beforeEach(() => {
      mockES8Client = mockDeep<ES8ClientDelegator>({ delegatorVersion: 8 });
      injectClient(delegator, mockES8Client);
    });

    it.each<[AliasesByIndex, boolean]>([
      [{ auditlogs: ['auditlogs-alias'] }, true],
      [{ 'auditlogs-1': ['auditlogs', 'auditlogs-alias'] }, true],
      [{ auditlogs: [] }, false],
      [
        { 'auditlogs-1': ['auditlogs-alias'], 'auditlogs-2': ['auditlogs'] },
        false,
      ],
    ])('%j -> isNormalized: %s', async (layout, expected) => {
      fakeCluster(mockES8Client, layout);

      const info = await delegator.getAuditlogInfoForAdmin();

      expect(info.isNormalized).toBe(expected);
      expect(Object.keys(info.aliases)).toEqual(Object.keys(layout));
    });

    it('returns empty indices and aliases when no index exists', async () => {
      fakeCluster(mockES8Client, {});

      await expect(delegator.getAuditlogInfoForAdmin()).resolves.toEqual({
        indices: [],
        aliases: [],
        isNormalized: false,
      });
    });
  });

  describe('bulkSyncAuditlogs()', () => {
    let mockES8Client: DeepMockProxy<ES8ClientDelegator>;

    const makeActivity = (username?: string, endpoint?: string) =>
      mock<ActivityDocument>({
        _id: new mongoose.Types.ObjectId(),
        snapshot: { username },
        endpoint,
      });

    beforeEach(() => {
      mockES8Client = mockDeep<ES8ClientDelegator>({ delegatorVersion: 8 });
      fakeCluster(mockES8Client, { auditlogs: ['auditlogs-alias'] });
      mockES8Client.bulk.mockResolvedValue(
        mock<Awaited<ReturnType<typeof mockES8Client.bulk>>>({
          errors: false,
          items: [],
        }),
      );
      injectClient(delegator, mockES8Client);
    });

    describe('when boot could not push the mapping', () => {
      beforeEach(() => {
        mockES8Client.indices.putMapping.mockRejectedValueOnce(
          new Error('connection reset'),
        );
      });

      // A write before the mapping lands makes ES dynamically map endpoint as text,
      // which no later putMapping can turn back into keyword.
      it('does not write anything while the mapping still cannot be pushed', async () => {
        await delegator.normalizeAuditlogIndices().catch(() => {});
        mockES8Client.indices.putMapping.mockRejectedValueOnce(
          new Error('connection reset'),
        );

        await expect(
          delegator.bulkSyncAuditlogs([makeActivity('alice', '/login')], []),
        ).rejects.toThrow('connection reset');
        expect(mockES8Client.bulk).not.toHaveBeenCalled();
      });

      it('pushes the mapping before writing once it can', async () => {
        await delegator.normalizeAuditlogIndices().catch(() => {});

        await delegator.bulkSyncAuditlogs(
          [makeActivity('alice', '/login')],
          [],
        );

        expect(mockES8Client.indices.putMapping).toHaveBeenCalledTimes(2);
        expect(
          mockES8Client.indices.putMapping.mock.invocationCallOrder[1],
        ).toBeLessThan(mockES8Client.bulk.mock.invocationCallOrder[0]);
      });

      // A rebuild may be running (on this or another instance) while live batches
      // arrive; deleting or creating indices here would wreck it.
      it('retries only the mapping push, without deleting or creating indices', async () => {
        await delegator.normalizeAuditlogIndices().catch(() => {});
        mockES8Client.indices.delete.mockClear();
        mockES8Client.indices.create.mockClear();

        await delegator.bulkSyncAuditlogs(
          [makeActivity('alice', '/login')],
          [],
        );

        expect(mockES8Client.indices.delete).not.toHaveBeenCalled();
        expect(mockES8Client.indices.create).not.toHaveBeenCalled();
      });
    });

    // No retry can fix these (a conflicting field type, or missing privileges), so
    // holding writes back would only stop the sync for nothing.
    it.each([
      400, 401, 403,
    ])('writes with the existing mapping when ES rejects the mapping with %i', async (statusCode) => {
      const rejection = Object.assign(new Error('rejected'), { statusCode });
      mockES8Client.indices.putMapping.mockRejectedValue(rejection);
      await delegator.normalizeAuditlogIndices().catch(() => {});

      await delegator.bulkSyncAuditlogs([makeActivity('alice', '/login')], []);

      expect(mockES8Client.bulk).toHaveBeenCalled();
    });

    // A conflicting field type is fixed by a rebuild, which recreates the index
    // with the current mapping.
    it('flags the auditlog index as needing a rebuild when the mapping conflicts (400)', async () => {
      const rejection = Object.assign(new Error('rejected'), {
        statusCode: 400,
      });
      mockES8Client.indices.putMapping.mockRejectedValue(rejection);

      await delegator.normalizeAuditlogIndices().catch(() => {});

      expect(AuditlogEsSyncStatus.setUnsynced).toHaveBeenCalledWith(true);
    });

    // Missing privileges also block the rebuild's own index creation, so asking
    // the admin to rebuild would not help; the error log carries the cause.
    it.each([
      401, 403,
    ])('does not flag the index for a rebuild when the mapping is rejected with %i', async (statusCode) => {
      const rejection = Object.assign(new Error('rejected'), { statusCode });
      mockES8Client.indices.putMapping.mockRejectedValue(rejection);

      await delegator.normalizeAuditlogIndices().catch(() => {});

      expect(AuditlogEsSyncStatus.setUnsynced).not.toHaveBeenCalled();
    });

    const givenReconnectableConfig = () => {
      vi.mocked(configManager.getConfig).mockImplementation((key) => {
        if (key === 'app:elasticsearchVersion') return 8;
        if (key === 'app:elasticsearchUri') return 'http://es:9200/growi';
        return false;
      });
    };

    it('does not mark a newly connected cluster as synced by a push to the old one', async () => {
      givenReconnectableConfig();
      let finishOldPush: () => void = () => {};
      mockES8Client.indices.putMapping.mockReturnValueOnce(
        new Promise((resolve) => {
          finishOldPush = () => resolve(mock());
        }),
      );
      const oldPush = delegator.normalizeAuditlogIndices();
      await vi.waitFor(() =>
        expect(mockES8Client.indices.putMapping).toHaveBeenCalled(),
      );

      const newClient = mockDeep<ES8ClientDelegator>({ delegatorVersion: 8 });
      newClient.bulk.mockResolvedValue(
        mock<Awaited<ReturnType<typeof newClient.bulk>>>({
          errors: false,
          items: [],
        }),
      );
      vi.mocked(getClient).mockResolvedValue(newClient);
      await delegator.initClient();
      finishOldPush();
      await oldPush;

      await delegator.bulkSyncAuditlogs([makeActivity('alice')], []);

      expect(newClient.indices.putMapping).toHaveBeenCalled();
    });

    it('does not write to a newly connected cluster when the reconnect happened mid-push', async () => {
      givenReconnectableConfig();
      let finishOldPush: () => void = () => {};
      mockES8Client.indices.putMapping.mockReturnValueOnce(
        new Promise((resolve) => {
          finishOldPush = () => resolve(mock());
        }),
      );
      const pendingWrite = delegator.bulkSyncAuditlogs(
        [makeActivity('alice', '/login')],
        [],
      );
      await vi.waitFor(() =>
        expect(mockES8Client.indices.putMapping).toHaveBeenCalled(),
      );

      const newClient = mockDeep<ES8ClientDelegator>({ delegatorVersion: 8 });
      vi.mocked(getClient).mockResolvedValue(newClient);
      await delegator.initClient();
      finishOldPush();

      await expect(pendingWrite).rejects.toThrow();
      expect(newClient.bulk).not.toHaveBeenCalled();
    });

    it('pushes the mapping again after reconnecting to ES', async () => {
      givenReconnectableConfig();
      vi.mocked(getClient).mockResolvedValue(mockES8Client);
      await delegator.normalizeAuditlogIndices();

      await delegator.initClient();
      await delegator.bulkSyncAuditlogs([makeActivity('alice')], []);

      expect(mockES8Client.indices.putMapping).toHaveBeenCalledTimes(2);
      expect(
        mockES8Client.indices.putMapping.mock.invocationCallOrder[1],
      ).toBeLessThan(mockES8Client.bulk.mock.invocationCallOrder[0]);
    });

    it('does not push the mapping again once boot has pushed it', async () => {
      await delegator.normalizeAuditlogIndices();

      await delegator.bulkSyncAuditlogs([makeActivity('alice')], []);

      expect(mockES8Client.indices.putMapping).toHaveBeenCalledTimes(1);
    });

    it('indexes upserts through the write name, not the read alias', async () => {
      const activity = makeActivity('alice');

      await delegator.bulkSyncAuditlogs([activity], []);

      expect(mockES8Client.bulk).toHaveBeenCalledWith({
        body: [
          { index: { _index: 'auditlogs', _id: activity._id.toString() } },
          { username: 'alice' },
        ],
      });
    });

    it('deletes by id through the write name, not the read alias', async () => {
      const id = new mongoose.Types.ObjectId();

      await delegator.bulkSyncAuditlogs([], [id]);

      expect(mockES8Client.bulk).toHaveBeenCalledWith({
        body: [{ delete: { _index: 'auditlogs', _id: id.toString() } }],
      });
    });

    it('includes endpoint alongside username when both are present', async () => {
      const activity = makeActivity('alice', '/_api/v3/pages/revert');

      await delegator.bulkSyncAuditlogs([activity], []);

      expect(mockES8Client.bulk).toHaveBeenCalledWith({
        body: [
          { index: { _index: 'auditlogs', _id: activity._id.toString() } },
          { username: 'alice', endpoint: '/_api/v3/pages/revert' },
        ],
      });
    });

    it('indexes upserts that have an endpoint but no username', async () => {
      const activity = makeActivity(undefined, '/_api/v3/pages/revert');

      await delegator.bulkSyncAuditlogs([activity], []);

      expect(mockES8Client.bulk).toHaveBeenCalledWith({
        body: [
          { index: { _index: 'auditlogs', _id: activity._id.toString() } },
          { endpoint: '/_api/v3/pages/revert' },
        ],
      });
    });

    it('strips the query string from endpoint so credentials passed as access_token are not indexed', async () => {
      const activity = makeActivity(
        'alice',
        '/_api/v3/pages/list?access_token=secret&path=/',
      );

      await delegator.bulkSyncAuditlogs([activity], []);

      expect(mockES8Client.bulk).toHaveBeenCalledWith({
        body: [
          { index: { _index: 'auditlogs', _id: activity._id.toString() } },
          { username: 'alice', endpoint: '/_api/v3/pages/list' },
        ],
      });
    });

    // Activity.createByParameters defaults endpoint to '', so '' — not undefined —
    // is what an activity without an endpoint actually carries.
    it('omits endpoint when it is an empty string', async () => {
      const activity = makeActivity('alice', '');

      await delegator.bulkSyncAuditlogs([activity], []);

      expect(mockES8Client.bulk).toHaveBeenCalledWith({
        body: [
          { index: { _index: 'auditlogs', _id: activity._id.toString() } },
          { username: 'alice' },
        ],
      });
    });

    it('skips upserts whose username and endpoint are both empty strings', async () => {
      await delegator.bulkSyncAuditlogs([makeActivity('', '')], []);

      expect(mockES8Client.bulk).not.toHaveBeenCalled();
    });

    it('skips upserts whose endpoint is nothing but a query string', async () => {
      await delegator.bulkSyncAuditlogs(
        [makeActivity('', '?access_token=secret')],
        [],
      );

      expect(mockES8Client.bulk).not.toHaveBeenCalled();
    });

    it('skips upserts that have neither username nor endpoint', async () => {
      await delegator.bulkSyncAuditlogs([makeActivity()], []);

      expect(mockES8Client.bulk).not.toHaveBeenCalled();
    });

    it('does not call bulk when there is nothing to sync', async () => {
      await delegator.bulkSyncAuditlogs([], []);

      expect(mockES8Client.bulk).not.toHaveBeenCalled();
    });

    it('throws with the failed item count when the response reports per-item errors', async () => {
      mockES8Client.bulk.mockResolvedValue({
        took: 0,
        errors: true,
        items: [
          {
            index: {
              _index: 'auditlogs',
              status: 400,
              error: { type: 'mapper_exception' },
            },
          },
        ],
      });

      await expect(
        delegator.bulkSyncAuditlogs([makeActivity('alice')], []),
      ).rejects.toThrow('1 failed items');
    });

    it('throws a debuggable message when the errors flag is set without a matching item error', async () => {
      mockES8Client.bulk.mockResolvedValue({
        took: 0,
        errors: true,
        items: [
          { index: { _index: 'auditlogs', status: 200, result: 'created' } },
        ],
      });

      await expect(
        delegator.bulkSyncAuditlogs([makeActivity('alice')], []),
      ).rejects.toThrow('errors flag set but no per-item error');
    });
  });
});
