import type { Namespace } from './vault-instruction.js';

/** Transitional: the pre-placement request body, kept until the old compose path is deleted. */
export interface LegacyComposeViewRequest {
  readonly userId: string;
  readonly namespaces: ReadonlyArray<Namespace>;
}

export interface VaultReader {
  readonly userId: string;
  readonly groupIds: readonly string[];
}

/** Request body for the POST /internal/compose-view RPC call to vault-manager. */
export interface ComposeViewRequest {
  readonly reader: VaultReader;
  readonly expectedFormatVersion: number;
}

/** Response from the compose-view RPC. viewRef identifies the per-user ephemeral view. */
export interface ComposeViewResponse {
  readonly viewRef: string;
  readonly commitOid: string;
}
