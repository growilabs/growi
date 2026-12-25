import { AUDITLOG_SUGGESTION_QUERY_MAX_LENGTH } from '~/interfaces/activity';

import type { AuditLogSearchField } from './search-scopes';

const AUDITLOG_SEARCH_MIN_QUERY_LENGTH = 2;

export type SuggestionOption =
  | { kind: 'username'; value: string; status: 'active' | 'inactive' }
  | { kind: 'endpoint'; value: string };

export type SearchSuggestionsResult = {
  fields: readonly AuditLogSearchField[];
  // Everything the API returned, before filterBy
  options: readonly SuggestionOption[];
  error: boolean;
  isLoading: boolean;
  // Refetches the current keyword; a failed result is otherwise kept as is
  retry: () => void;
};

export type SuggestionGroup =
  | {
      state: 'options';
      field: AuditLogSearchField;
      options: readonly SuggestionOption[];
    }
  | { state: 'error' }
  | { state: 'empty' };

export function toSuggestionQuery(text: string): string {
  const [pathPart] = text.split('?', 1);
  const keyword = pathPart.trim();
  if (keyword.length < AUDITLOG_SEARCH_MIN_QUERY_LENGTH) {
    return '';
  }
  return keyword.slice(0, AUDITLOG_SUGGESTION_QUERY_MAX_LENGTH);
}

type FreshnessArgs = {
  currentText: string;
  fetchedForKeyword: string;
};

// The single staleness predicate shared by filterBy and renderMenu.
export function isFreshForText({
  currentText,
  fetchedForKeyword,
}: FreshnessArgs): boolean {
  return (
    toSuggestionQuery(currentText) === toSuggestionQuery(fetchedForKeyword)
  );
}

export function isSameSuggestion(
  a: SuggestionOption,
  b: SuggestionOption,
): boolean {
  return a.kind === b.kind && a.value === b.value;
}

type ShouldShowSuggestionOptionArgs = FreshnessArgs & {
  option: SuggestionOption;
  selected: readonly SuggestionOption[];
};

export function shouldShowSuggestionOption({
  option,
  currentText,
  fetchedForKeyword,
  selected,
}: ShouldShowSuggestionOptionArgs): boolean {
  if (!isFreshForText({ currentText, fetchedForKeyword })) {
    return false;
  }
  return !selected.some((s) => isSameSuggestion(s, option));
}

type BuildSuggestionGroupsArgs = FreshnessArgs & {
  // renderMenu's results (after filterBy)
  visibleOptions: readonly SuggestionOption[];
  // SearchSuggestionsResult.options.length (before filterBy)
  fetchedOptionCount: number;
  fields: readonly AuditLogSearchField[];
  error: boolean;
  isLoading: boolean;
};

export function buildSuggestionGroups({
  visibleOptions,
  fetchedOptionCount,
  fields,
  error,
  isLoading,
  currentText,
  fetchedForKeyword,
}: BuildSuggestionGroupsArgs): SuggestionGroup[] {
  const isFresh = isFreshForText({ currentText, fetchedForKeyword });

  if (error && isFresh) {
    return [{ state: 'error' }];
  }

  if (
    !isLoading &&
    isFresh &&
    toSuggestionQuery(currentText) !== '' &&
    fetchedOptionCount === 0
  ) {
    return [{ state: 'empty' }];
  }

  return fields.flatMap((field): SuggestionGroup[] => {
    const options = visibleOptions.filter((option) => option.kind === field);
    return options.length > 0 ? [{ state: 'options', field, options }] : [];
  });
}
