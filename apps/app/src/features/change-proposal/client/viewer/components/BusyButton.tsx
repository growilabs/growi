import { forwardRef, type ReactNode } from 'react';

type BusyButtonProps = {
  readonly className: string;
  readonly isBusy: boolean;
  readonly describedBy?: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
};

// aria-disabled rather than disabled: pressing the button makes it busy, and a
// disabled button would drop the keyboard focus it was pressed with.
export const BusyButton = forwardRef<HTMLButtonElement, BusyButtonProps>(
  ({ className, isBusy, describedBy, onClick, children }, ref) => (
    <button
      ref={ref}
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
  ),
);
BusyButton.displayName = 'BusyButton';
