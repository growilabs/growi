import type { JSX } from 'react';

type AttachmentMatchCountBadgeProps = {
  readonly countText: string;
};

export const AttachmentMatchCountBadge = (
  props: AttachmentMatchCountBadgeProps,
): JSX.Element => (
  <span className="badge rounded-pill bg-primary-subtle text-primary-emphasis ms-2">
    {props.countText}
  </span>
);
