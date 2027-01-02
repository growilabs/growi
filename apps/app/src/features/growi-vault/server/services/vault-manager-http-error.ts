/** A non-2xx answer from vault-manager, keeping the status for callers that map it. */
export class VaultManagerHttpError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'VaultManagerHttpError';
    this.status = status;
  }
}
