import type { VaultApplyRetry } from './vault-apply-retry.js';

export type VaultFormatState = 'ready' | 'rebuild-required';

/**
 * Body of vault-manager's GET /health when its checks pass (`since` is serialized as JSON).
 * The endpoint needs no authentication, so the retry carries no error message: that can
 * hold namespace names and page paths, and is shown in the admin UI only.
 */
export interface VaultManagerHealth {
  readonly status: 'ok';
  readonly formatVersion: number;
  readonly formatState: VaultFormatState;
  /** Lists the fields it may show, so a field added to VaultApplyRetry stays out of it. */
  readonly applyRetry:
    | (Pick<VaultApplyRetry, 'op' | 'attempts'> & { since: string })
    | null;
}
