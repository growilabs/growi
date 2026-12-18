import type { AuditlogSuggestionField } from '~/interfaces/activity';
import { AUDITLOG_SUGGESTION_FIELDS } from '~/interfaces/activity';

export type AuditLogSearchField = AuditlogSuggestionField;
export type AuditLogSearchScope = 'all' | AuditLogSearchField;

type AuditLogSearchScopeDefinition = {
  readonly scope: AuditLogSearchScope;
  readonly fields: readonly AuditLogSearchField[];
  readonly labelKey: string;
  readonly buttonLabelKey: string;
};

const USERNAME_LABEL_KEY = 'admin:audit_log_management.search.scope.username';
const ENDPOINT_LABEL_KEY = 'admin:audit_log_management.search.scope.endpoint';

// Row order is the order of the scope dropdown options and of the suggestion groups.
export const AUDITLOG_SEARCH_SCOPES: readonly AuditLogSearchScopeDefinition[] =
  [
    {
      scope: 'all',
      fields: AUDITLOG_SUGGESTION_FIELDS,
      labelKey: 'admin:audit_log_management.search.scope.all',
      buttonLabelKey: 'admin:audit_log_management.search.scope_selector',
    },
    {
      scope: 'username',
      fields: ['username'],
      labelKey: USERNAME_LABEL_KEY,
      buttonLabelKey: USERNAME_LABEL_KEY,
    },
    {
      scope: 'endpoint',
      fields: ['endpoint'],
      labelKey: ENDPOINT_LABEL_KEY,
      buttonLabelKey: ENDPOINT_LABEL_KEY,
    },
  ];

export const DEFAULT_AUDITLOG_SEARCH_SCOPE: AuditLogSearchScope = 'all';
