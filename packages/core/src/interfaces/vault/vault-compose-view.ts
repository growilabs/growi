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
