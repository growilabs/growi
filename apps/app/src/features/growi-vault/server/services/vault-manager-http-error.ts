/** A non-2xx answer from vault-manager, keeping the status and body for callers that map them. */
export class VaultManagerHttpError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(message: string, status: number, body: string) {
    super(message);
    this.name = 'VaultManagerHttpError';
    this.status = status;
    this.body = body;
  }
}
