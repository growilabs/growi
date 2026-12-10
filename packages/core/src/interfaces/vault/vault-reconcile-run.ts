import type { VaultReconcileScope } from './vault-instruction.js';

export type VaultReconcileRunFailure =
  | { readonly kind: 'limit-exceeded' }
  | { readonly kind: 'rebuild-required' }
  | { readonly kind: 'error'; readonly message: string };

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
