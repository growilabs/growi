import type { estypes } from '@elastic/elasticsearch9';
import { mockDeep } from 'vitest-mock-extended';

import {
  AUDITLOG_INDEX_NAMES,
  type AuditlogIndexState,
  buildFinishActions,
  buildNormalizeActions,
  buildRollbackActions,
  buildSwitchActions,
  findUnreferencedIndices,
  isAuditlogIndexNormalized,
  readAuditlogIndexState,
} from './auditlog-index-generation';
import type { ES9ClientDelegator } from './elasticsearch-client-delegator/es9-client-delegator';

const A = 'auditlogs-100';
const B = 'auditlogs-200';
const STALE = 'auditlogs-150';

const readState = (
  aliasesByIndex: Record<string, string[]>,
): Promise<AuditlogIndexState> => {
  const client = mockDeep<ES9ClientDelegator>({ delegatorVersion: 9 });
  const response: estypes.IndicesGetAliasResponse = Object.fromEntries(
    Object.entries(aliasesByIndex).map(([index, aliases]) => [
      index,
      { aliases: Object.fromEntries(aliases.map((alias) => [alias, {}])) },
    ]),
  );
  client.indices.getAlias.mockResolvedValue(response);
  return readAuditlogIndexState(client, AUDITLOG_INDEX_NAMES);
};

const W = 'auditlogs';
const R = 'auditlogs-alias';

const LEGACY = { [W]: [R] };
const LEGACY_CRASHED = { [W]: [], 'auditlogs-tmp': [R] };
const HEALTHY = { [A]: [W, R] };
const SPLIT = { [A]: [R], [B]: [W] };

describe('readAuditlogIndexState()', () => {
  it('resolves the write name to the concrete index itself in the legacy layout', async () => {
    const state = await readState(LEGACY);

    expect(state.writeTargets).toEqual([W]);
    expect(state.readTargets).toEqual([W]);
  });

  it('resolves both names through their aliases', async () => {
    const state = await readState(SPLIT);

    expect(state.writeTargets).toEqual([B]);
    expect(state.readTargets).toEqual([A]);
  });

  it('ignores indices that merely share the prefix', async () => {
    const state = await readState({
      ...HEALTHY,
      'auditlogs-backup': [],
      'auditlogs-100-copy': [R],
      auditlogs2: [],
    });

    expect(state.indices).toEqual([A]);
    expect(state.readTargets).toEqual([A]);
  });
});

describe('isAuditlogIndexNormalized()', () => {
  it.each([
    ['legacy layout', LEGACY, true],
    ['both aliases on one generation', HEALTHY, true],
    ['an unreferenced generation is left over', { ...HEALTHY, [B]: [] }, true],
    ['aliases on different generations', SPLIT, false],
    ['legacy rebuild that crashed midway', LEGACY_CRASHED, false],
    ['read alias missing', { [A]: [W] }, false],
    ['write alias missing', { [A]: [R] }, false],
    ['no index', {}, false],
  ])('%s: %s', async (_name, aliases, expected) => {
    expect(isAuditlogIndexNormalized(await readState(aliases))).toBe(expected);
  });
});

describe('buildSwitchActions()', () => {
  it('moves only the write alias, leaving suggestions on the old generation', async () => {
    const state = await readState({ ...HEALTHY, [B]: [] });

    expect(buildSwitchActions(state, B)).toEqual([
      { remove: { index: A, alias: W, must_exist: true } },
      { add: { index: B, alias: W } },
    ]);
  });

  it('replaces the legacy index with both aliases in one request', async () => {
    const state = await readState({ ...LEGACY, [B]: [] });

    expect(buildSwitchActions(state, B)).toEqual([
      { remove_index: { index: W } },
      { add: { index: B, alias: W } },
      { add: { index: B, alias: R } },
    ]);
  });

  it('also replaces the legacy tmp index that holds the read alias', async () => {
    const state = await readState({ ...LEGACY_CRASHED, [B]: [] });

    expect(buildSwitchActions(state, B)).toEqual([
      { remove_index: { index: W } },
      { remove_index: { index: 'auditlogs-tmp' } },
      { add: { index: B, alias: W } },
      { add: { index: B, alias: R } },
    ]);
  });

  // A failed rebuild must still leave a layout from which the admin can rebuild.
  it('also takes the read alias when nothing holds it', async () => {
    const state = await readState({ [B]: [] });

    expect(buildSwitchActions(state, B)).toEqual([
      { add: { index: B, alias: W } },
      { add: { index: B, alias: R } },
    ]);
  });
});

describe('buildFinishActions()', () => {
  const STILL_WRITING_TO_B = [
    { remove: { index: B, alias: W, must_exist: true } },
    { add: { index: B, alias: W } },
  ];

  it('moves the read alias and drops every other generation', async () => {
    const state = await readState({ ...SPLIT, [STALE]: [] });

    expect(buildFinishActions(state, B)).toEqual([
      ...STILL_WRITING_TO_B,
      { add: { index: B, alias: R } },
      { remove_index: { index: A } },
      { remove_index: { index: STALE } },
    ]);
  });

  it('only asserts the write alias after a legacy migration', async () => {
    expect(buildFinishActions(await readState({ [B]: [W, R] }), B)).toEqual(
      STILL_WRITING_TO_B,
    );
  });
});

describe('buildRollbackActions()', () => {
  it('returns the write alias to the generation that serves suggestions', async () => {
    // STALE stands for the half-filled generation of an earlier crashed rebuild.
    const state = await readState({ ...SPLIT, [STALE]: [] });

    expect(buildRollbackActions(state, B)).toEqual([
      { remove: { index: B, alias: W, must_exist: true } },
      { add: { index: A, alias: W } },
    ]);
  });

  it('keeps the new generation when a legacy migration left nothing to return to', async () => {
    expect(buildRollbackActions(await readState({ [B]: [W, R] }), B)).toEqual(
      [],
    );
  });

  it('leaves the write alias alone when another operation has taken it', async () => {
    const state = await readState({ [A]: [W, R], [B]: [] });

    expect(buildRollbackActions(state, B)).toEqual([]);
  });
});

describe('buildNormalizeActions()', () => {
  it('converges on the generation that serves suggestions', async () => {
    expect(buildNormalizeActions(await readState(SPLIT))).toEqual([
      { remove: { index: B, alias: W, must_exist: true } },
      { add: { index: A, alias: W } },
    ]);
  });

  it('converges on the legacy index, whose name cannot become an alias', async () => {
    expect(buildNormalizeActions(await readState(LEGACY_CRASHED))).toEqual([
      { remove: { index: 'auditlogs-tmp', alias: R, must_exist: true } },
      { add: { index: W, alias: R } },
    ]);
  });

  it.each([
    [{ [A]: [W] }, [{ add: { index: A, alias: R } }]],
    [{ [A]: [R] }, [{ add: { index: A, alias: W } }]],
    [HEALTHY, []],
    [LEGACY, []],
    [{}, []],
  ])('%j -> %j', async (aliases, expected) => {
    expect(buildNormalizeActions(await readState(aliases))).toEqual(expected);
  });
});

describe('findUnreferencedIndices()', () => {
  it('lists only the generations neither name resolves to', async () => {
    const state = await readState({ ...SPLIT, [STALE]: [] });

    expect(findUnreferencedIndices(state)).toEqual([STALE]);
  });
});
