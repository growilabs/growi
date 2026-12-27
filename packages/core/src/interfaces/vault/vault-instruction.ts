/**
 * Operations of the placement contract. They carry page ids, run ids and a reconcile scope only:
 * never grants or revisions, and a scope's path only selects pages, never decides placement.
 */
export const VAULT_INSTRUCTION_OPS = [
  'place-pages',
  'reconcile',
  'rebuild',
] as const;
export type VaultInstructionOp = (typeof VAULT_INSTRUCTION_OPS)[number];

/** Upper bound of page ids per place-pages instruction, per placement, and per reconcile step. */
export const VAULT_PLACEMENT_BATCH_SIZE = 500;

export type VaultReconcileScope =
  | { readonly kind: 'all' }
  | { readonly kind: 'subtree'; readonly pagePath: string }
  | { readonly kind: 'page'; readonly pagePath: string };

/** The kinds of a reconcile scope, for schema enums. */
export const VAULT_RECONCILE_SCOPE_KINDS = [
  'all',
  'subtree',
  'page',
] as const satisfies readonly VaultReconcileScope['kind'][];

export type VaultInstruction =
  | {
      readonly op: 'place-pages';
      readonly payload: { readonly pageIds: readonly string[] };
    }
  | {
      readonly op: 'reconcile';
      readonly payload: {
        readonly runId: string;
        readonly scope: VaultReconcileScope;
        /** Fail the run when more pages than this are found; null for system runs. */
        readonly maxPages: number | null;
      };
    }
  | { readonly op: 'rebuild'; readonly payload: { readonly runId: string } };

/** A vault namespace string. Format: 'public' | 'restricted-link' | `group-${string}` | `user-${string}-only-me` */
export type Namespace = string;
