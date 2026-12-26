import type { IAuditLogBulkExportFilters } from '../../interfaces/audit-log-bulk-export';

/**
 * Normalizes filter values to ensure that logically equivalent filters,
 * regardless of order or formatting differences, generate the same hash.
 *
 * A key is added only when its filter is non-empty, so the serialized form
 * (and hence the filterHash) of filters without a newer key stays unchanged.
 */
export function canonicalizeFilters(
  filters: IAuditLogBulkExportFilters,
): Record<string, unknown> {
  const normalized: Record<string, unknown> = {};

  if (filters.users?.length) {
    normalized.users = filters.users.map(String).sort();
  }
  if (filters.actions?.length) {
    normalized.actions = [...filters.actions].sort();
  }
  if (filters.dateFrom) {
    normalized.dateFrom = new Date(filters.dateFrom).toISOString();
  }
  if (filters.dateTo) {
    normalized.dateTo = new Date(filters.dateTo).toISOString();
  }
  if (filters.endpoints?.length) {
    normalized.endpoints = [...new Set(filters.endpoints)].sort();
  }
  return normalized;
}
