import { type JSX, useId } from 'react';

/** A labelled text input with an example inside the field and a supplementary hint below it. */
export const PairingField = ({
  label,
  hint,
  placeholder,
  value,
  onChange,
  isLast = false,
}: {
  label: string;
  hint: string;
  placeholder: string;
  value: string;
  onChange: (value: string) => void;
  isLast?: boolean;
}): JSX.Element => {
  // useId() output is safe for id=/htmlFor=/aria-describedby (getElementById does
  // not parse the colons as CSS) -- see apps/app/.claude/rules/ui-pitfalls.md.
  // Only a reactstrap `target` prop would be unsafe, and none is used here.
  const inputId = useId();
  const hintId = useId();

  return (
    <div className={isLast ? 'mb-0' : 'mb-3'}>
      <label className="form-label" htmlFor={inputId}>
        {label}
      </label>
      <input
        id={inputId}
        type="text"
        className="form-control"
        value={value}
        placeholder={placeholder}
        aria-describedby={hintId}
        onChange={(e) => onChange(e.target.value)}
        required
      />
      <div id={hintId} className="form-text">
        {hint}
      </div>
    </div>
  );
};
