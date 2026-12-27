import type { JSX, ReactNode } from 'react';

type DecisionButtonProps = {
  readonly className: string;
  readonly isBusy: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
};

// aria-disabled rather than disabled: pressing the button makes it busy, and a
// disabled button would drop the keyboard focus it was pressed with.
export const DecisionButton = ({
  className,
  isBusy,
  onClick,
  children,
}: DecisionButtonProps): JSX.Element => (
  <button
    type="button"
    className={`btn ${className} ${isBusy ? 'disabled' : ''}`}
    aria-disabled={isBusy}
    onClick={() => {
      if (!isBusy) {
        onClick();
      }
    }}
  >
    {children}
  </button>
);
