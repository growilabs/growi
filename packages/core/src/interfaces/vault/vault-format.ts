/** Version of the format of the placement list; a mismatch makes clone refuse until a rebuild. */
export const VAULT_PLACEMENT_FORMAT_VERSION = 1;

/**
 * Header on the authenticated requests from apps/app to vault-manager that carries
 * VAULT_PLACEMENT_FORMAT_VERSION; vault-manager refuses requests without it.
 */
export const VAULT_CLIENT_FORMAT_HEADER = 'x-growi-vault-format-version';
