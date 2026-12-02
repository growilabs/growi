import type { JSX } from 'react';

import {
  FIXED_PART_CLASS_NAME,
  SEPARATOR_CLASS_NAME,
} from './truncated-path-row-classes';

export const PathSeparator = (): JSX.Element => (
  <span
    className={`${SEPARATOR_CLASS_NAME} ${FIXED_PART_CLASS_NAME} text-muted`}
  >
    /
  </span>
);
