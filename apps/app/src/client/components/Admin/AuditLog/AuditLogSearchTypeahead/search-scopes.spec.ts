import {
  AUDITLOG_SEARCH_SCOPES,
  DEFAULT_AUDITLOG_SEARCH_SCOPE,
} from './search-scopes';

const findRow = (scope: string) => {
  const row = AUDITLOG_SEARCH_SCOPES.find((r) => r.scope === scope);
  if (row == null) {
    throw new Error(`scope row "${scope}" is missing`);
  }
  return row;
};

describe('AUDITLOG_SEARCH_SCOPES', () => {
  it('lists all, username, endpoint in that order', () => {
    expect(AUDITLOG_SEARCH_SCOPES.map((r) => r.scope)).toEqual([
      'all',
      'username',
      'endpoint',
    ]);
  });

  it('makes "all" search usernames before endpoints, and each other scope only its own field', () => {
    expect(findRow('all').fields).toEqual(['username', 'endpoint']);
    expect(findRow('username').fields).toEqual(['username']);
    expect(findRow('endpoint').fields).toEqual(['endpoint']);
  });

  it('labels the dropdown button with the scope selector prompt while "all" is selected', () => {
    expect(findRow('all').buttonLabelKey).toBe(
      'admin:audit_log_management.search.scope_selector',
    );
  });

  it('labels the dropdown button with the option label for every other scope', () => {
    const others = AUDITLOG_SEARCH_SCOPES.filter((r) => r.scope !== 'all');
    for (const row of others) {
      expect(row.buttonLabelKey).toBe(row.labelKey);
    }
  });

  it('uses the agreed option label keys', () => {
    expect(AUDITLOG_SEARCH_SCOPES.map((r) => r.labelKey)).toEqual([
      'admin:audit_log_management.search.scope.all',
      'admin:audit_log_management.search.scope.username',
      'admin:audit_log_management.search.scope.endpoint',
    ]);
  });

  it('defaults to "all"', () => {
    expect(DEFAULT_AUDITLOG_SEARCH_SCOPE).toBe('all');
  });
});
