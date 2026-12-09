import type { FC, FocusEvent } from 'react';
import { useTranslation } from 'next-i18next';
import {
  DropdownItem,
  DropdownMenu,
  DropdownToggle,
  UncontrolledDropdown,
} from 'reactstrap';

import { Themes, useNextThemes } from '~/stores-universal/use-next-themes';

import styles from './ColorModeDropdown.module.scss';

// Labels follow the approved design mock, which shows them in English regardless of locale
const COLOR_MODE_OPTIONS = [
  { theme: Themes.LIGHT, label: 'Light', iconName: 'light_mode' },
  { theme: Themes.DARK, label: 'Dark', iconName: 'dark_mode' },
  { theme: Themes.SYSTEM, label: 'Auto', iconName: 'contrast' },
] as const;

// reactstrap always focuses the first item on open; a listbox should land on the selected option
const focusSelectedOptionOnEnter = (e: FocusEvent<HTMLElement>): void => {
  const menu = e.currentTarget;
  if (e.relatedTarget instanceof Node && menu.contains(e.relatedTarget)) {
    return;
  }
  const selected = menu.querySelector<HTMLElement>('[aria-selected="true"]');
  if (selected != null && selected !== e.target) {
    selected.focus();
  }
};

export const ColorModeDropdown: FC = () => {
  const { t } = useTranslation('commons');
  const { theme, setTheme } = useNextThemes();
  const menuLabel = t('personal_dropdown.color_mode');

  // reactstrap's listbox mode keeps its built-in keyboard navigation, which only
  // looks for role="menuitem" or role="option" items
  return (
    <UncontrolledDropdown direction="end" menuRole="listbox">
      <DropdownToggle
        className="btn btn-primary d-flex align-items-center justify-content-center"
        aria-label={menuLabel}
      >
        <span className="material-symbols-outlined" aria-hidden>
          contrast
        </span>
      </DropdownToggle>

      <DropdownMenu
        container="body"
        className={styles['color-mode-dropdown-menu']}
        aria-label={menuLabel}
        onFocus={focusSelectedOptionOnEnter}
      >
        {COLOR_MODE_OPTIONS.map(({ theme: optionTheme, label, iconName }) => {
          const isActive = optionTheme === theme;
          return (
            <DropdownItem
              key={optionTheme}
              active={isActive}
              aria-selected={isActive}
              className="d-flex align-items-center my-1"
              onClick={() => setTheme(optionTheme)}
            >
              <span className="material-symbols-outlined me-2" aria-hidden>
                {iconName}
              </span>
              <span className="flex-grow-1">{label}</span>
              {isActive && (
                <span className="material-symbols-outlined ms-3" aria-hidden>
                  check
                </span>
              )}
            </DropdownItem>
          );
        })}
      </DropdownMenu>
    </UncontrolledDropdown>
  );
};
