import {
  type JSX,
  type KeyboardEvent,
  useCallback,
  useId,
  useState,
} from 'react';
import { useTranslation } from 'next-i18next';
import { Dropdown, DropdownMenu, DropdownToggle } from 'reactstrap';

import type { SearchFilterState } from '../../utils/search-query';
import { SearchFilterPanel } from './SearchFilterPanel';

import styles from './SearchFilterDropdown.module.scss';

type SearchFilterDropdownProps = {
  readonly filters: SearchFilterState;
  readonly onFiltersChange: (filters: SearchFilterState) => void;
  readonly disableUserPages?: boolean;
  readonly includeUserPages: boolean;
  readonly includeTrashPages: boolean;
  readonly onIncludeUserPagesChange: (include: boolean) => void;
  readonly onIncludeTrashPagesChange: (include: boolean) => void;
};

// Bootstrap's global JS handles keydown on every `.dropdown-menu` in the
// capture phase and throws when it finds no `data-bs-toggle` toggle, which a
// reactstrap toggle lacks; Esc from the inputs here would hit that. Renaming
// the class keeps this menu out of its reach.
const menuCssModule = { 'dropdown-menu': styles['filter-menu'] };

// Counts distinct values, matching the chips, which de-duplicate them.
const countActiveConditions = (
  filters: SearchFilterState,
  includedScopes: readonly boolean[],
): number =>
  Object.values(filters).reduce(
    (sum, values) => sum + new Set(values).size,
    0,
  ) + includedScopes.filter(Boolean).length;

/**
 * The xl+ "Filters" dropdown holding the filter panel and the search scopes
 * (design.md, SearchFilterDropdown).
 */
export const SearchFilterDropdown = (
  props: SearchFilterDropdownProps,
): JSX.Element => {
  const {
    filters,
    onFiltersChange,
    disableUserPages,
    includeUserPages,
    includeTrashPages,
    onIncludeUserPagesChange,
    onIncludeTrashPagesChange,
  } = props;
  const { t } = useTranslation();

  const [isOpen, setIsOpen] = useState(false);
  // Defer mounting the panel (and its data fetches) until first opened.
  const [hasOpened, setHasOpened] = useState(false);
  const toggleId = useId();
  const userScopeId = useId();
  const trashScopeId = useId();

  const toggle = useCallback(() => {
    setHasOpened(true);
    setIsOpen((prev) => !prev);
  }, []);

  // reactstrap's Dropdown ignores keys from inputs, and for other targets it
  // swallows Enter/Space/letters meant for the panel's own controls, so keys
  // stop here and Esc is handled by hand.
  const menuKeyDownHandler = useCallback(
    (e: KeyboardEvent<HTMLElement>) => {
      e.stopPropagation();
      if (e.key !== 'Escape') {
        return;
      }
      // A suggestion or group list open inside takes this Esc for itself.
      if (
        e.target instanceof HTMLElement &&
        e.target.getAttribute('aria-expanded') === 'true'
      ) {
        return;
      }
      setIsOpen(false);
      document.getElementById(toggleId)?.focus();
    },
    [toggleId],
  );

  const count = countActiveConditions(filters, [
    !disableUserPages && includeUserPages,
    includeTrashPages,
  ]);

  return (
    // `inNavbar` turns off Popper; with `position-static`, the menu is placed
    // against the controls row (see SearchFilterDropdown.module.scss).
    <Dropdown
      isOpen={isOpen}
      toggle={toggle}
      inNavbar
      a11y={false}
      className="position-static"
    >
      <DropdownToggle
        id={toggleId}
        color="outline-neutral-secondary"
        className="d-flex align-items-center"
      >
        <span className="material-symbols-outlined fs-5 me-1">tune</span>
        {t('search_result.filter', 'Filters')}
        {count > 0 && <span className="badge bg-primary ms-2">{count}</span>}
      </DropdownToggle>
      <DropdownMenu
        cssModule={menuCssModule}
        className="bg-body border rounded shadow"
        onKeyDown={menuKeyDownHandler}
      >
        {hasOpened && (
          <div className="pb-3">
            <SearchFilterPanel filters={filters} onChange={onFiltersChange} />
            <hr className="my-0 mx-3" />
            <div className="px-3 pt-3">
              <div className="form-label text-secondary mb-1">
                {t('search_result.filter_scope', 'Search scope')}
              </div>
              <div className="d-flex flex-wrap gap-3">
                {!disableUserPages && (
                  <div className="form-check">
                    <input
                      className="form-check-input"
                      type="checkbox"
                      id={userScopeId}
                      checked={includeUserPages}
                      onChange={(e) =>
                        onIncludeUserPagesChange(e.target.checked)
                      }
                    />
                    <label className="form-check-label" htmlFor={userScopeId}>
                      {t('Include Subordinated Target Page', {
                        target: '/user',
                      })}
                    </label>
                  </div>
                )}
                <div className="form-check">
                  <input
                    className="form-check-input"
                    type="checkbox"
                    id={trashScopeId}
                    checked={includeTrashPages}
                    onChange={(e) =>
                      onIncludeTrashPagesChange(e.target.checked)
                    }
                  />
                  <label className="form-check-label" htmlFor={trashScopeId}>
                    {t('Include Subordinated Target Page', {
                      target: '/trash',
                    })}
                  </label>
                </div>
              </div>
            </div>
          </div>
        )}
      </DropdownMenu>
    </Dropdown>
  );
};
