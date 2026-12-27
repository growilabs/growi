import type { JSX, ReactNode } from 'react';

type DecisionButtonProps = {
  readonly className: string;
  readonly isBusy: boolean;
  readonly describedBy?: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
};

// aria-disabled rather than disabled: pressing the button makes it busy, and a
// disabled button would drop the keyboard focus it was pressed with.
export const DecisionButton = ({
  className,
  isBusy,
  describedBy,
  onClick,
  children,
}: DecisionButtonProps): JSX.Element => (
  <button
    type="button"
    className={`btn ${className} ${isBusy ? 'disabled' : ''}`}
    aria-disabled={isBusy}
    aria-describedby={describedBy}
    onClick={() => {
      if (!isBusy) {
        onClick();
      }
    }}
  >
    {children}
  </button>
);
