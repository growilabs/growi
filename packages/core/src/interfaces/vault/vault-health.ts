import type { VaultApplyRetry } from './vault-apply-retry.js';

export type VaultFormatState = 'ready' | 'rebuild-required';

/** Body of vault-manager's GET /health when its checks pass (`since` is serialized as JSON). */
export interface VaultManagerHealth {
  readonly status: 'ok';
  readonly formatVersion: number;
  readonly formatState: VaultFormatState;
  readonly applyRetry:
    | (Omit<VaultApplyRetry, 'since'> & { since: string })
    | null;
}
