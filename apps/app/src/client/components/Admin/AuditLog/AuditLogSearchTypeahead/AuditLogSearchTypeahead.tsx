import type { ComponentProps, JSX, ReactNode } from 'react';
import {
  Fragment,
  forwardRef,
  useCallback,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { RenderMenuProps, TypeaheadRef } from 'react-bootstrap-typeahead';
import {
  AsyncTypeahead,
  Menu,
  MenuItem,
  Token,
} from 'react-bootstrap-typeahead';
import { useTranslation } from 'react-i18next';
import {
  DropdownItem,
  DropdownMenu,
  DropdownToggle,
  UncontrolledDropdown,
} from 'reactstrap';

import type { IClearable } from '~/client/interfaces/clearable';

import type { AuditLogSearchField, AuditLogSearchScope } from './search-scopes';
import {
  AUDITLOG_SEARCH_SCOPES,
  DEFAULT_AUDITLOG_SEARCH_SCOPE,
} from './search-scopes';
import type { SuggestionOption } from './search-suggestion-options';
import {
  buildSuggestionGroups,
  isFreshForText,
  shouldShowSuggestionOption,
} from './search-suggestion-options';
import { useAuditLogSearchSuggestions } from './use-auditlog-search-suggestions';

import styles from '../AuditLog.module.scss';

const HEADER_LABEL_KEYS = {
  username: 'admin:audit_log_management.search.header.username',
  endpoint: 'admin:audit_log_management.search.header.endpoint',
} as const satisfies Record<AuditLogSearchField, string>;

const FIELD_ICONS = {
  username: 'person',
  endpoint: 'link',
} as const satisfies Record<AuditLogSearchField, string>;

const MESSAGE_LABEL_KEYS = {
  error: 'admin:audit_log_management.search.fetch_failed',
  empty: 'admin:audit_log_management.search.no_match',
} as const;

// Same labels as the shared UsernameTypeahead: the search.* key set has no
// Active / Inactive label of its own, and these already exist in every locale.
const USER_STATUS_BADGES = {
  active: {
    labelKey: 'commons:username_suggestion.active_user',
    className: 'bg-success',
  },
  inactive: {
    labelKey: 'commons:username_suggestion.inactive_user',
    className: 'bg-secondary',
  },
} as const satisfies Record<
  'active' | 'inactive',
  { labelKey: string; className: string }
>;

const SuggestionItemContent = ({
  option,
}: {
  option: SuggestionOption;
}): JSX.Element => {
  const { t } = useTranslation();

  if (option.kind === 'endpoint') {
    return (
      <span className="d-flex align-items-center gap-2">
        <span
          className="material-symbols-outlined flex-shrink-0"
          aria-hidden="true"
        >
          {FIELD_ICONS.endpoint}
        </span>
        {/* URLs often differ only at the end, so wrap instead of truncating */}
        <span className="text-wrap text-break">{option.value}</span>
      </span>
    );
  }

  const badge = USER_STATUS_BADGES[option.status];
  return (
    <span className="d-flex align-items-center gap-2">
      <span className="text-truncate">{option.value}</span>
      <span className={`badge rounded-pill ${badge.className}`}>
        {t(badge.labelKey)}
      </span>
    </span>
  );
};

const TokenContent = ({
  option,
}: {
  option: SuggestionOption;
}): JSX.Element => (
  <span className="d-inline-flex align-items-center gap-1">
    <span
      className="material-symbols-outlined fs-6 flex-shrink-0"
      aria-hidden="true"
    >
      {FIELD_ICONS[option.kind]}
    </span>
    <span className="text-break">{option.value}</span>
  </span>
);

const MessageItem = ({ children }: { children: ReactNode }): JSX.Element => (
  <div className="dropdown-item-text text-muted">{children}</div>
);

export type AuditLogSearchSelection = {
  usernames: string[];
  endpoints: string[];
};

export type AuditLogSearchTypeaheadProps = {
  onChange: (selection: AuditLogSearchSelection) => void;
};

const toSelection = (
  options: readonly SuggestionOption[],
): AuditLogSearchSelection => ({
  usernames: options.filter((o) => o.kind === 'username').map((o) => o.value),
  endpoints: options.filter((o) => o.kind === 'endpoint').map((o) => o.value),
});

const ScopeDropdown = ({
  scope,
  onSelect,
}: {
  scope: AuditLogSearchScope;
  onSelect: (scope: AuditLogSearchScope) => void;
}): JSX.Element => {
  const { t } = useTranslation();
  const selectedRow = AUDITLOG_SEARCH_SCOPES.find((row) => row.scope === scope);

  return (
    <UncontrolledDropdown group>
      {/* A plain button, so reactstrap adds no btn-secondary for the theme to recolor */}
      <DropdownToggle
        tag="button"
        type="button"
        caret
        className={`btn ${styles['neutral-btn']}`}
        data-testid="auditlog-search-scope-button"
      >
        {selectedRow != null && t(selectedRow.buttonLabelKey)}
      </DropdownToggle>
      <DropdownMenu end data-testid="auditlog-search-scope-menu">
        {AUDITLOG_SEARCH_SCOPES.map((row) => (
          <DropdownItem
            key={row.scope}
            active={row.scope === scope}
            onClick={() => onSelect(row.scope)}
          >
            {t(row.labelKey)}
          </DropdownItem>
        ))}
      </DropdownMenu>
    </UncontrolledDropdown>
  );
};

export const AuditLogSearchTypeahead = forwardRef<
  IClearable,
  AuditLogSearchTypeaheadProps
>(({ onChange }, ref): JSX.Element => {
  const { t } = useTranslation();
  const id = useId();
  const typeaheadRef = useRef<TypeaheadRef>(null);

  const [searchKeyword, setSearchKeyword] = useState<string>('');
  const [selected, setSelected] = useState<SuggestionOption[]>([]);
  const [scope, setScope] = useState<AuditLogSearchScope>(
    DEFAULT_AUDITLOG_SEARCH_SCOPE,
  );

  const { fields, options, error, isLoading, retry } =
    useAuditLogSearchSuggestions(searchKeyword, scope);

  // The parent resets its own state alongside this call, so no `onChange` here.
  // `selected` must be reset too: the library re-syncs from that prop.
  useImperativeHandle(ref, () => ({
    clear() {
      setSelected([]);
      setSearchKeyword('');
      setScope(DEFAULT_AUDITLOG_SEARCH_SCOPE);
      typeaheadRef.current?.clear();
    },
  }));

  // `AsyncTypeahead` cancels its pending debounced search whenever `onSearch`
  // changes identity, so the handler reads the latest state through a ref.
  const latestSearchRef = useRef({ searchKeyword, error, retry });
  useLayoutEffect(() => {
    latestSearchRef.current = { searchKeyword, error, retry };
  }, [searchKeyword, error, retry]);

  const searchHandler = useCallback((nextKeyword: string) => {
    const latest = latestSearchRef.current;
    // The same query keeps the same SWR key, which alone never refetches.
    if (
      latest.error &&
      isFreshForText({
        currentText: nextKeyword,
        fetchedForKeyword: latest.searchKeyword,
      })
    ) {
      latest.retry();
    }
    setSearchKeyword(nextKeyword);
  }, []);

  const changeHandler = useCallback(
    (nextSelected: SuggestionOption[]) => {
      setSelected(nextSelected);
      onChange(toSelection(nextSelected));
    },
    [onChange],
  );

  const renderToken = useCallback(
    (
      option: SuggestionOption,
      {
        onRemove,
        disabled,
      }: Pick<ComponentProps<typeof Token>, 'onRemove' | 'disabled'>,
      index: number,
    ) => (
      <Token
        key={`${option.kind}:${option.value}:${index}`}
        option={option}
        onRemove={onRemove}
        disabled={disabled}
      >
        <TokenContent option={option} />
      </Token>
    ),
    [],
  );

  const filterBy = useCallback(
    (option: SuggestionOption, { text }: { text: string }) =>
      shouldShowSuggestionOption({
        option,
        currentText: text,
        fetchedForKeyword: searchKeyword,
        selected,
      }),
    [searchKeyword, selected],
  );

  const renderMenu = useCallback(
    (
      results: SuggestionOption[],
      menuProps: RenderMenuProps,
      state: { text: string },
    ) => {
      const groups = buildSuggestionGroups({
        visibleOptions: results,
        fetchedOptionCount: options.length,
        fields,
        error,
        isLoading,
        currentText: state.text,
        fetchedForKeyword: searchKeyword,
      });

      // An empty Menu would show the library's default English labels.
      if (groups.length === 0) {
        return <></>;
      }

      // One running position across groups: position 0 drives the Tab / →
      // completion hint, and positions drive arrow-key navigation.
      const groupOffsets = groups.map((_, groupIndex) =>
        groups
          .slice(0, groupIndex)
          .reduce(
            (sum, g) => sum + (g.state === 'options' ? g.options.length : 0),
            0,
          ),
      );
      const items = groups.map((group, groupIndex) => {
        if (group.state !== 'options') {
          return (
            <MessageItem key={group.state}>
              {t(MESSAGE_LABEL_KEYS[group.state])}
            </MessageItem>
          );
        }
        return (
          <Fragment key={group.field}>
            {groupIndex > 0 && <Menu.Divider />}
            <Menu.Header>{t(HEADER_LABEL_KEYS[group.field])}</Menu.Header>
            {group.options.map((option, i) => (
              <MenuItem
                key={`${option.kind}:${option.value}`}
                option={option}
                position={groupOffsets[groupIndex] + i}
              >
                <SuggestionItemContent option={option} />
              </MenuItem>
            ))}
          </Fragment>
        );
      });

      return <Menu {...menuProps}>{items}</Menu>;
    },
    [t, options.length, fields, error, isLoading, searchKeyword],
  );

  return (
    <div className={`input-group ${styles['search-input']}`}>
      <AsyncTypeahead
        ref={typeaheadRef}
        id={id}
        multiple
        delay={400}
        minLength={0}
        // On a cache hit `AsyncTypeahead` skips `onSearch`, so `searchKeyword`
        // would freeze and `filterBy` would hide every option as stale.
        useCache={false}
        filterBy={filterBy}
        placeholder={t('admin:audit_log_management.search.placeholder')}
        isLoading={isLoading}
        options={[...options]}
        selected={selected}
        onSearch={searchHandler}
        onChange={changeHandler}
        renderMenu={renderMenu}
        renderToken={renderToken}
        labelKey={(option: SuggestionOption) => option.value}
      />
      <ScopeDropdown scope={scope} onSelect={setScope} />
    </div>
  );
});

AuditLogSearchTypeahead.displayName = 'AuditLogSearchTypeahead';
