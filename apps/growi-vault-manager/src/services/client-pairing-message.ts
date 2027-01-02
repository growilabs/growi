import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';

/** Explains the GROWI / vault-manager version pairing to the operator of a refused request or instruction. */
export const CLIENT_PAIRING_EXPLANATION =
  'This comes from GROWI v8.0 or earlier. vault-manager 2.x works only with GROWI v8.1 or later; with GROWI v8.0, use vault-manager 1.x.';

export const formatMismatchMessage = (requested: unknown): string =>
  `format version mismatch: vault-manager is at ${VAULT_PLACEMENT_FORMAT_VERSION}, request expects ${String(requested)}`;
