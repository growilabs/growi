import type { JSX } from 'react';

import { splitFileName } from '../../utils/split-file-name';

type FileNameWithExtensionProps = {
  readonly originalName: string;
};

// Only the stem shrinks, so the extension stays readable in a narrow row.
export const FileNameWithExtension = (
  props: FileNameWithExtensionProps,
): JSX.Element => {
  const { originalName } = props;
  const { stem, ext } = splitFileName(originalName);

  return (
    <span
      className="d-inline-flex align-items-baseline"
      style={{ minWidth: 0, maxWidth: '100%' }}
      title={originalName}
    >
      <span className="text-truncate">{stem}</span>
      {ext !== '' && <span className="flex-shrink-0">{ext}</span>}
    </span>
  );
};
