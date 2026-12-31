export class AuditLogBulkExportJobLeaseLostError extends Error {
  constructor() {
    super('Audit-log-bulk-export job is no longer held by this run');
  }
}
