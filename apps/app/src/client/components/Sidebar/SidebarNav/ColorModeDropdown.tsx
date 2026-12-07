import type { FC } from 'react';
import { memo } from 'react';
import {
  DropdownItem,
  DropdownMenu,
  DropdownToggle,
  UncontrolledDropdown,
} from 'reactstrap';

import { Themes, useNextThemes } from '~/stores-universal/use-next-themes';

import styles from './ColorModeDropdown.module.scss';

type ColorModeOption = {
  readonly theme: Themes;
  readonly label: string;
  readonly iconName: string;
};

// Labels follow the approved design mock, which shows them in English regardless of locale
const COLOR_MODE_OPTIONS: readonly ColorModeOption[] = [
  { theme: Themes.LIGHT, label: 'Light', iconName: 'light_mode' },
  { theme: Themes.DARK, label: 'Dark', iconName: 'dark_mode' },
  { theme: Themes.SYSTEM, label: 'Auto', iconName: 'contrast' },
];

export const ColorModeDropdown: FC = memo(() => {
  const { theme, setTheme, isForcedByGrowiTheme } = useNextThemes();

  // A GROWI theme that supports only one color scheme ignores the selection
  if (isForcedByGrowiTheme) {
    return null;
  }

  return (
    <UncontrolledDropdown direction="end">
      <DropdownToggle
        className="btn btn-primary d-flex align-items-center justify-content-center"
        aria-label="Color mode"
      >
        <span className="material-symbols-outlined" aria-hidden>
          contrast
        </span>
      </DropdownToggle>

      <DropdownMenu
        container="body"
        className={styles['color-mode-dropdown-menu']}
      >
        {COLOR_MODE_OPTIONS.map(({ theme: optionTheme, label, iconName }) => {
          const isActive = optionTheme === theme;
          return (
            <DropdownItem
              key={optionTheme}
              active={isActive}
              aria-current={isActive}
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
});
