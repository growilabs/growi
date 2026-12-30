import type { JSX } from 'react';

import { InlineMarkupText } from '../InlineMarkupText';

/** Failure notice shown inside the add-connection modal: a heading and, when there is something to try, ordered steps. */
export const PairingFailureAlert = ({
  title,
  steps = [],
}: {
  title: string;
  steps?: readonly string[];
}): JSX.Element => (
  <div className="alert alert-danger" role="alert">
    <p className={steps.length > 0 ? 'fw-bold mb-2' : 'mb-0'}>{title}</p>
    {steps.length > 0 && (
      <ol className="mb-0 ps-3">
        {steps.map((step) => (
          <li key={step}>
            <InlineMarkupText text={step} />
          </li>
        ))}
      </ol>
    )}
  </div>
);
