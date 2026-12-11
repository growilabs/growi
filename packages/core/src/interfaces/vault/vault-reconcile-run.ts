import type { VaultReconcileScope } from './vault-instruction.js';

export type VaultReconcileRunFailure =
  | { readonly kind: 'limit-exceeded' }
  | { readonly kind: 'rebuild-required' }
  | { readonly kind: 'error'; readonly message: string };

/** The kinds of a run failure, for schema enums. */
export const VAULT_RECONCILE_FAILURE_KINDS = [
  'limit-exceeded',
  'rebuild-required',
  'error',
] as const satisfies readonly VaultReconcileRunFailure['kind'][];

/** The statuses of a run, for schema enums. */
export const VAULT_RECONCILE_RUN_STATUSES = [
  'running',
  'done',
  'failed',
] as const satisfies readonly VaultReconcileRunState['status'][];

export type VaultReconcileRunState =
  | { readonly status: 'running' }
  | { readonly status: 'done'; readonly completedAt: Date }
  | {
      readonly status: 'failed';
      readonly completedAt: Date;
      readonly failure: VaultReconcileRunFailure;
    };

export type VaultReconcileRunView = VaultReconcileRunState & {
  readonly runId: string;
  readonly scope: VaultReconcileScope;
  readonly isRebuild: boolean;
  readonly placedPageCount: number;
  readonly startedAt: Date;
};
