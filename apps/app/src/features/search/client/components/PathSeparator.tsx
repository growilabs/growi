import type { JSX } from 'react';

import { FIXED_PART_CLASS_NAME } from './truncated-path-row-classes';

import styles from './TruncatedPathRow.module.scss';

export const PathSeparator = (): JSX.Element => (
  <span className={`${styles.separator} ${FIXED_PART_CLASS_NAME} text-muted`}>
    /
  </span>
);
