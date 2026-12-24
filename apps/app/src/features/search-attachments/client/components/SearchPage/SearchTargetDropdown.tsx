import { type JSX, useState } from 'react';
import { useTranslation } from 'next-i18next';
import {
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownToggle,
} from 'reactstrap';

import type { SearchTarget } from '../../interfaces';

import styles from './SearchTargetDropdown.module.scss';

type SearchTargetDropdownProps = {
  readonly value: SearchTarget;
  readonly onChange: (next: SearchTarget) => void;
};

const SEARCH_TARGETS: readonly SearchTarget[] = ['all', 'pages', 'attachments'];

/**
 * The search target dropdown (design.md, SearchTargetDropdown).
 */
export const SearchTargetDropdown = (
  props: SearchTargetDropdownProps,
): JSX.Element => {
  const { value, onChange } = props;
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);

  const labelOf = (target: SearchTarget): string =>
    t(`search_result.attachment_search.target.${target}`);

  const buttonLabel = t('search_result.attachment_search.target.button', {
    target: labelOf(value),
  });

  return (
    <div className={styles['target-dropdown']}>
      <Dropdown
        isOpen={isOpen}
        toggle={() => setIsOpen((prev) => !prev)}
        className="d-flex"
      >
        <DropdownToggle
          color="outline-neutral-secondary"
          className="d-flex align-items-center text-start mw-100 flex-grow-1 flex-lg-grow-0"
          aria-label={buttonLabel}
          title={buttonLabel}
        >
          <span className="material-symbols-outlined fs-5 me-1">target</span>
          <span className="text-truncate">{labelOf(value)}</span>
          <span className="material-symbols-outlined fs-5 ms-auto ps-1">
            expand_more
          </span>
        </DropdownToggle>
        <DropdownMenu>
          {SEARCH_TARGETS.map((target) => (
            <DropdownItem
              key={target}
              active={target === value}
              onClick={() => onChange(target)}
            >
              {labelOf(target)}
            </DropdownItem>
          ))}
        </DropdownMenu>
      </Dropdown>
    </div>
  );
};
