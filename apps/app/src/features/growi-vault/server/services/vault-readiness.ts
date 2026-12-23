import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';

import type { BootstrapState } from '../models/vault-sync-state';

export type VaultReadiness =
  | { readonly kind: 'ready' }
  | { readonly kind: 'bootstrap-not-done'; readonly state: BootstrapState }
  | { readonly kind: 'rebuild-required' };

/** Whether a rebuild is under way in the given bootstrap state. */
export const isRebuilding = (
  state: BootstrapState | null,
): state is 'running' | 'verifying' =>
  state === 'running' || state === 'verifying';

/**
 * Decides whether clones are accepted. A rebuild under way comes first: only
 * the rebuild writes the format version, so until it has, clients must hear
 * that it is in progress (requirement 7.2). Otherwise the format version is
 * checked before the bootstrap state, which says nothing about whether
 * content in another format can be served.
 */
export const decideReadiness = (input: {
  readonly bootstrapState: BootstrapState | null;
  readonly contentFormatVersion: number | null | undefined;
}): VaultReadiness => {
  if (isRebuilding(input.bootstrapState)) {
    return { kind: 'bootstrap-not-done', state: input.bootstrapState };
  }
  if (input.contentFormatVersion !== VAULT_PLACEMENT_FORMAT_VERSION) {
    return { kind: 'rebuild-required' };
  }
  if (input.bootstrapState !== 'done') {
    return {
      kind: 'bootstrap-not-done',
      state: input.bootstrapState ?? 'pending',
    };
  }
  return { kind: 'ready' };
};
