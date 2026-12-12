import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { NotAvailable } from './NotAvailable';

describe('NotAvailable', () => {
  it('keeps showing its tooltip when re-rendered while the tooltip is open', async () => {
    const { container, rerender } = render(
      <NotAvailable isDisabled title="Not available for guest">
        <button type="button">create</button>
      </NotAvailable>,
    );

    // The disabled child cannot receive pointer events, so the wrapper is the hover target
    const wrapper = container.firstElementChild;
    if (wrapper == null) throw new Error('wrapper not rendered');
    fireEvent.mouseOver(wrapper);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(
      'Not available for guest',
    );

    // e.g. a virtualized list re-rendering the row while the pointer stays on it
    rerender(
      <NotAvailable isDisabled title="Not available for guest">
        <button type="button">create</button>
      </NotAvailable>,
    );

    expect(screen.getByRole('tooltip')).toHaveTextContent(
      'Not available for guest',
    );
  });
});
