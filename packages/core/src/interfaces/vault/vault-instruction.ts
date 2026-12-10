/**
 * Transitional: the pre-placement operations, kept until the old instruction path is
 * deleted so that apps/app and vault-manager keep building meanwhile.
 */
export const LEGACY_VAULT_INSTRUCTION_OPS = [
  'upsert',
  'bulk-upsert',
  'remove',
  'rename-prefix',
  'reset-all',
] as const;
export type LegacyVaultInstructionOp =
  (typeof LEGACY_VAULT_INSTRUCTION_OPS)[number];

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

/** A single entry in a bulk-upsert instruction. */
export interface VaultBulkUpsertEntry {
  readonly pageId: string;
  readonly pagePath: string;
  readonly revisionId: string;
}

/**
 * Payload embedded inside a VaultInstructionDoc.
 * namespace is optional — undefined when op === 'reset-all'.
 * All other fields are optional and op-dependent.
 */
export interface VaultInstructionPayload {
  readonly namespace?: Namespace;
  readonly pageId?: string;
  readonly pagePath?: string;
  readonly revisionId?: string;
  readonly entries?: ReadonlyArray<VaultBulkUpsertEntry>;
  readonly oldPrefix?: string;
  readonly newPrefix?: string;
}

/** A document stored in the vault_instructions collection. op is a top-level field, not inside payload. */
export interface VaultInstructionDoc {
  readonly _id: string;
  readonly op: LegacyVaultInstructionOp;
  readonly payload: VaultInstructionPayload;
  readonly issuedAt: Date;
  readonly processedAt: Date | null;
  readonly abandonedAt: Date | null;
  readonly attempts: number;
  readonly lastError: string | null;
}
