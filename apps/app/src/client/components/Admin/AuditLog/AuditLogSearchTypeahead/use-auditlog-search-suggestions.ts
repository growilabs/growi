import { useCallback } from 'react';

import type { AuditlogSuggestionsResponse } from '~/interfaces/activity';
import { useSWRxAuditlogSuggestions } from '~/stores/activity';

import type { AuditLogSearchField, AuditLogSearchScope } from './search-scopes';
import { AUDITLOG_SEARCH_SCOPES } from './search-scopes';
import type {
  SearchSuggestionsResult,
  SuggestionOption,
} from './search-suggestion-options';
import { toSuggestionQuery } from './search-suggestion-options';

export const AUDITLOG_SEARCH_SUGGESTION_LIMIT = 5;

const toFieldOptions = (
  field: AuditLogSearchField,
  data: AuditlogSuggestionsResponse | undefined,
): SuggestionOption[] => {
  switch (field) {
    case 'username':
      return [
        ...(data?.username?.activeUsernames ?? []).map(
          (value): SuggestionOption => ({
            kind: 'username',
            value,
            status: 'active',
          }),
        ),
        ...(data?.username?.inactiveUsernames ?? []).map(
          (value): SuggestionOption => ({
            kind: 'username',
            value,
            status: 'inactive',
          }),
        ),
      ];
    case 'endpoint':
      return (data?.endpoint?.endpoints ?? []).map(
        (value): SuggestionOption => ({ kind: 'endpoint', value }),
      );
  }
};

export const useAuditLogSearchSuggestions = (
  keyword: string,
  scope: AuditLogSearchScope,
): SearchSuggestionsResult => {
  const fields =
    AUDITLOG_SEARCH_SCOPES.find((row) => row.scope === scope)?.fields ?? [];

  const { data, error, isLoading, mutate } = useSWRxAuditlogSuggestions(
    fields,
    toSuggestionQuery(keyword),
    AUDITLOG_SEARCH_SUGGESTION_LIMIT,
  );

  const retry = useCallback(() => {
    mutate();
  }, [mutate]);

  const hasError = error != null;

  return {
    fields,
    options: fields.flatMap((field) => toFieldOptions(field, data)),
    error: hasError,
    isLoading: hasError ? false : isLoading,
    retry,
  };
};
