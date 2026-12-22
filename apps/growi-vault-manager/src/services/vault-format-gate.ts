import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';

import { VaultSyncStateModel } from '../models/vault-sync-state.js';

export type FormatState =
  | { readonly kind: 'ready' }
  | {
      readonly kind: 'rebuild-required';
      readonly contentFormatVersion: number | null;
    };

// Until the first load, the stored version is unknown, so the safe answer is
// "rebuild required" rather than trusting content we have not checked.
let formatState: FormatState = {
  kind: 'rebuild-required',
  contentFormatVersion: null,
};

/** Returns the cached judgment; never reads the DB. */
export const readFormatState = (): FormatState => formatState;

/** Reads the stored version once and refreshes the cached judgment. */
export const loadFormatState = async (): Promise<void> => {
  const state = await VaultSyncStateModel.getSingleton();
  const stored = state?.contentFormatVersion ?? null;
  formatState =
    stored === VAULT_PLACEMENT_FORMAT_VERSION
      ? { kind: 'ready' }
      : { kind: 'rebuild-required', contentFormatVersion: stored };
};
