import type { ElasticsearchClientDelegator } from './elasticsearch-client-delegator';

/**
 * The names the app addresses. Both resolve to one concrete index
 * (`<write>-<digits>`, a "generation") except while a rebuild is filling a new one.
 * Before the first rebuild after an upgrade, `write` is itself a concrete index.
 */
export interface AuditlogIndexNames {
  readonly write: string;
  readonly read: string;
}

export const AUDITLOG_INDEX_NAMES: AuditlogIndexNames = {
  write: 'auditlogs',
  read: 'auditlogs-alias',
};

export interface AuditlogIndexState {
  readonly names: AuditlogIndexNames;
  /** Every concrete index this module may delete, referenced or not. */
  readonly indices: readonly string[];
  readonly writeTargets: readonly string[];
  readonly readTargets: readonly string[];
}

// Narrower than the client's own type, whose ES8 and ES9 versions are incompatible.
export type AuditlogAliasAction =
  | { add: { index: string; alias: string } }
  | { remove: { index: string; alias: string; must_exist: true } }
  | { remove_index: { index: string } };

export const toGenerationName = (
  names: AuditlogIndexNames,
  generation: number,
): string => `${names.write}-${generation}`;

// '' is the legacy index itself, '-tmp' the copy its rebuild used to leave behind.
const MANAGED_SUFFIX = /^(?:|-tmp|-\d+)$/;

const isManagedIndex = (names: AuditlogIndexNames, index: string): boolean =>
  index.startsWith(names.write) &&
  MANAGED_SUFFIX.test(index.slice(names.write.length));

export const readAuditlogIndexState = async (
  client: ElasticsearchClientDelegator,
  names: AuditlogIndexNames,
): Promise<AuditlogIndexState> => {
  // Keyed by concrete index name; an index without aliases is listed too.
  const response = await client.indices.getAlias({ index: `${names.write}*` });
  const managed = Object.entries(response)
    .filter(([index]) => isManagedIndex(names, index))
    .sort(([a], [b]) => a.localeCompare(b));

  const holdersOf = (name: string): string[] =>
    managed
      .filter(([index, { aliases }]) => index === name || name in aliases)
      .map(([index]) => index);

  return {
    names,
    indices: managed.map(([index]) => index),
    writeTargets: holdersOf(names.write),
    readTargets: holdersOf(names.read),
  };
};

const isOnlyTarget = (targets: readonly string[], index: string): boolean =>
  targets.length === 1 && targets[0] === index;

export const isWritingOnlyTo = (
  state: AuditlogIndexState,
  index: string,
): boolean => isOnlyTarget(state.writeTargets, index);

export const isAuditlogIndexNormalized = (state: AuditlogIndexState): boolean =>
  state.writeTargets.length === 1 &&
  isOnlyTarget(state.readTargets, state.writeTargets[0]);

export const findUnreferencedIndices = (state: AuditlogIndexState): string[] =>
  state.indices.filter(
    (index) =>
      !state.writeTargets.includes(index) && !state.readTargets.includes(index),
  );

const isLegacyLayout = (state: AuditlogIndexState): boolean =>
  state.indices.includes(state.names.write);

const moveAlias = (
  alias: string,
  from: readonly string[],
  to: string,
): AuditlogAliasAction[] => [
  ...from
    .filter((index) => index !== to)
    // Without must_exist ES answers 200 and still applies the `add` when the alias has
    // already moved, leaving it on two indices, which rejects every later write.
    .map((index) => ({ remove: { index, alias, must_exist: true as const } })),
  ...(from.includes(to) ? [] : [{ add: { index: to, alias } }]),
];

/** Direct live writes at `newIndex`; suggestions stay on the old generation, if any. */
export const buildSwitchActions = (
  state: AuditlogIndexState,
  newIndex: string,
): AuditlogAliasAction[] => {
  const { names, writeTargets, readTargets } = state;
  if (!isLegacyLayout(state)) {
    return [
      ...moveAlias(names.write, writeTargets, newIndex),
      ...(readTargets.length === 0
        ? [{ add: { index: newIndex, alias: names.read } }]
        : []),
    ];
  }
  // An alias cannot share its name with an existing index, so the legacy index has to
  // go in the same request that adds the alias.
  const replaced = [...new Set([...writeTargets, ...readTargets])];
  return [
    ...replaced.map((index) => ({ remove_index: { index } })),
    { add: { index: newIndex, alias: names.write } },
    { add: { index: newIndex, alias: names.read } },
  ];
};

/**
 * Direct suggestions at the filled `newIndex` and drop every other generation.
 * Re-adding the write alias with must_exist makes the request fail as a whole if live
 * writes have left `newIndex`, so it can never remove the index they moved to.
 */
export const buildFinishActions = (
  state: AuditlogIndexState,
  newIndex: string,
): AuditlogAliasAction[] => [
  {
    remove: { index: newIndex, alias: state.names.write, must_exist: true },
  },
  { add: { index: newIndex, alias: state.names.write } },
  ...(state.readTargets.includes(newIndex)
    ? []
    : [{ add: { index: newIndex, alias: state.names.read } }]),
  ...state.indices
    .filter((index) => index !== newIndex)
    .map((index) => ({ remove_index: { index } })),
];

/**
 * Return live writes to the generation that still serves suggestions. Deleting
 * `newIndex` must be a separate, later request: removing the index being written to
 * can fail writes in flight.
 */
export const buildRollbackActions = (
  state: AuditlogIndexState,
  newIndex: string,
): AuditlogAliasAction[] => {
  const fallback = state.readTargets.find((index) => index !== newIndex);
  if (fallback == null || !isWritingOnlyTo(state, newIndex)) return [];
  return moveAlias(state.names.write, state.writeTargets, fallback);
};

/** Make both names resolve to one index, preferring the one serving suggestions. */
export const buildNormalizeActions = (
  state: AuditlogIndexState,
): AuditlogAliasAction[] => {
  const { names, writeTargets, readTargets } = state;
  const survivor = isLegacyLayout(state)
    ? names.write
    : (readTargets[0] ?? writeTargets[0]);
  if (survivor == null) return [];
  return [
    ...moveAlias(names.write, writeTargets, survivor),
    ...moveAlias(names.read, readTargets, survivor),
  ];
};
