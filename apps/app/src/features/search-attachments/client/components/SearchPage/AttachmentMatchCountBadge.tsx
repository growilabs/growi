import type { JSX } from 'react';

type AttachmentMatchCountBadgeProps = {
  readonly countText: string;
  readonly isMuted?: boolean;
};

export const AttachmentMatchCountBadge = (
  props: AttachmentMatchCountBadgeProps,
): JSX.Element => (
  <span
    className={`badge rounded-pill ms-2 ${
      props.isMuted
        ? 'bg-secondary-subtle text-secondary-emphasis'
        : 'bg-primary-subtle text-primary-emphasis'
    }`}
  >
    {props.countText}
  </span>
);
