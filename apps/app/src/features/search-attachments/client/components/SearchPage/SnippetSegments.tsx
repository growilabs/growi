import type { JSX } from 'react';

import type { ISnippetSegment } from '../../../interfaces/attachment-search';

import styles from './SnippetSegments.module.scss';

type SnippetSegmentsProps = {
  readonly segments: readonly ISnippetSegment[];
};

// Segments are rendered as React text (never as HTML), so extracted file
// content cannot inject markup.
export const SnippetSegments = (props: SnippetSegmentsProps): JSX.Element => {
  const { segments } = props;

  return (
    <>
      {segments.map((segment, index) =>
        segment.highlighted ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and never reordered
          <mark key={index} className={styles.highlight}>
            {segment.text}
          </mark>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: segments are positional and never reordered
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
};
