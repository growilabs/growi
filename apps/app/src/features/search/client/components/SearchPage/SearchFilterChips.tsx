import React, { type JSX, useRef } from 'react';
import { useTranslation } from 'next-i18next';

import {
  isFilterStateEmpty,
  type SearchFilterState,
} from '../../utils/search-query';

import styles from './SearchFilterChips.module.scss';

type Props = {
  filters: SearchFilterState;
  includeUserPages: boolean;
  includeTrashPages: boolean;
  fallbackFocusRef?: React.RefObject<HTMLElement | null>;
  onChange: (filters: SearchFilterState) => void;
  onIncludeUserPagesChange: (include: boolean) => void;
  onIncludeTrashPagesChange: (include: boolean) => void;
  // One call for filters and scopes together; see design.md (SearchFilterDropdown).
  onClearAll: () => void;
};

type ChipField = {
  field: keyof SearchFilterState;
  labelKey: string;
  fallback: string;
};

// Display order mirrors the filter panel fields.
const CHIP_FIELDS = [
  {
    field: 'authors',
    labelKey: 'search_result.filter_author',
    fallback: 'Author',
  },
  {
    field: 'editors',
    labelKey: 'search_result.filter_editor',
    fallback: 'Editor',
  },
  { field: 'tags', labelKey: 'search_result.filter_tag', fallback: 'Tag' },
  {
    field: 'groups',
    labelKey: 'search_result.filter_group',
    fallback: 'Group',
  },
] as const satisfies ReadonlyArray<ChipField>;

/**
 * Summarizes the active filters and included search scopes as removable chips.
 * Reads the same state the filter dropdown edits, so the two stay in sync in
 * both directions. Renders nothing when no filter or scope is set.
 */
export const SearchFilterChips = (props: Props): JSX.Element | null => {
  const {
    filters,
    includeUserPages,
    includeTrashPages,
    onChange,
    onIncludeUserPagesChange,
    onIncludeTrashPagesChange,
    onClearAll,
    fallbackFocusRef,
  } = props;
  const { t } = useTranslation();

  // Removing a chip unmounts its button, which would drop focus to <body>. Move
  // focus to the always-present "clear all" button so keyboard users keep their
  // place in the bar. When the removal empties everything, the whole bar (clear
  // all included) unmounts, so we instead move focus to the parent-provided
  // fallback (the search input) — see `fallbackFocusRef`.
  const clearAllRef = useRef<HTMLButtonElement>(null);

  const isEmpty = (
    nextFilters: SearchFilterState,
    nextIncludeUserPages: boolean,
    nextIncludeTrashPages: boolean,
  ) =>
    isFilterStateEmpty(nextFilters) &&
    !nextIncludeUserPages &&
    !nextIncludeTrashPages;

  if (isEmpty(filters, includeUserPages, includeTrashPages)) {
    return null;
  }

  const moveFocusAfterRemoval = (isNowEmpty: boolean) => {
    if (isNowEmpty) {
      fallbackFocusRef?.current?.focus();
    } else {
      clearAllRef.current?.focus();
    }
  };

  const removeValue = (field: keyof SearchFilterState, value: string) => {
    const next = {
      ...filters,
      [field]: filters[field].filter((v) => v !== value),
    };
    onChange(next);
    moveFocusAfterRemoval(isEmpty(next, includeUserPages, includeTrashPages));
  };

  const scopeChips = [
    {
      key: 'user',
      isIncluded: includeUserPages,
      label: t('Include Subordinated Target Page', { target: '/user' }),
      remove: () => {
        onIncludeUserPagesChange(false);
        moveFocusAfterRemoval(isEmpty(filters, false, includeTrashPages));
      },
    },
    {
      key: 'trash',
      isIncluded: includeTrashPages,
      label: t('Include Subordinated Target Page', { target: '/trash' }),
      remove: () => {
        onIncludeTrashPagesChange(false);
        moveFocusAfterRemoval(isEmpty(filters, includeUserPages, false));
      },
    },
  ].filter((chip) => chip.isIncluded);

  const clearAll = () => {
    onClearAll();
    // The bar unmounts once everything is empty, so hand focus to the fallback.
    fallbackFocusRef?.current?.focus();
  };

  const removeLabel = t('search_result.filter_remove', 'Remove');

  return (
    // biome-ignore lint/a11y/useSemanticElements: role="group" + aria-label is the correct ARIA pattern for this inline filter-chip toolbar; a <fieldset> would impose form-grouping semantics and default chrome we do not want
    <div
      role="group"
      aria-label={t('search_result.filter', 'Filters')}
      className={`d-flex flex-wrap align-items-center gap-2 px-md-4 px-3 py-2 ${styles['filter-chips']}`}
    >
      {CHIP_FIELDS.map(({ field, labelKey, fallback }) => {
        const label = t(labelKey, fallback);
        // De-duplicate: a value can appear more than once (e.g. a hand-typed
        // `author:x author:x` hydrated from the URL), which would otherwise
        // produce duplicate React keys and a remove that clears every copy.
        const values = Array.from(new Set(filters[field]));
        return values.map((value) => (
          <span
            key={`${field}:${value}`}
            className={`badge d-inline-flex align-items-center mw-100 ${styles.chip}`}
          >
            <span className={styles['chip-label']}>{label}:</span>
            <span
              className={`text-truncate ${styles['chip-value']}`}
              title={value}
            >
              {value}
            </span>
            <button
              type="button"
              className={`btn border-0 p-0 ms-1 d-inline-flex align-items-center ${styles['chip-remove']}`}
              aria-label={`${removeLabel} ${label}: ${value}`}
              onClick={() => removeValue(field, value)}
            >
              <span className="material-symbols-outlined fs-6">close</span>
            </button>
          </span>
        ));
      })}
      {scopeChips.map(({ key, label, remove }) => (
        <span
          key={`scope:${key}`}
          className={`badge d-inline-flex align-items-center mw-100 ${styles.chip}`}
        >
          <span className={`text-truncate ${styles['chip-value']}`}>
            {label}
          </span>
          <button
            type="button"
            className={`btn border-0 p-0 ms-1 d-inline-flex align-items-center ${styles['chip-remove']}`}
            aria-label={`${removeLabel} ${label}`}
            onClick={remove}
          >
            <span className="material-symbols-outlined fs-6">close</span>
          </button>
        </span>
      ))}
      <button
        ref={clearAllRef}
        type="button"
        className="btn btn-sm btn-link text-decoration-none p-0 ms-1"
        onClick={clearAll}
      >
        {t('search_result.filter_clear', 'Clear all')}
      </button>
    </div>
  );
};
