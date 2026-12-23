import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { SORT_AXIS, SORT_ORDER } from '~/interfaces/search';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import SortControl from './SortControl';

// The dropdown items are always in the DOM, so the toggle is found by its
// Bootstrap hook rather than by accessible name.
const toggleOf = (container: HTMLElement): HTMLElement => {
  const toggle = container.querySelector<HTMLElement>(
    '[data-bs-toggle="dropdown"]',
  );
  if (toggle == null) {
    throw new Error('sort toggle not found');
  }
  return toggle;
};

describe('SortControl', () => {
  it('shows the current sort axis and lets the user pick another one', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <SortControl
        sort={SORT_AXIS.RELATION_SCORE}
        order={SORT_ORDER.DESC}
        onChange={onChange}
      />,
    );

    expect(toggleOf(container)).toHaveTextContent(
      `search_result.sort_axis.${SORT_AXIS.RELATION_SCORE}`,
    );

    await userEvent.click(
      screen.getByRole('button', {
        name: `search_result.sort_axis.${SORT_AXIS.UPDATED_AT}`,
        hidden: true,
      }),
    );
    expect(onChange).toHaveBeenCalledWith(
      SORT_AXIS.UPDATED_AT,
      SORT_ORDER.DESC,
    );
  });

  describe('when disabled', () => {
    it('renders the toggle unclickable and never reports a change', async () => {
      const onChange = vi.fn();
      const { container } = render(
        <SortControl
          sort={SORT_AXIS.RELATION_SCORE}
          order={SORT_ORDER.DESC}
          onChange={onChange}
          disabled
        />,
      );

      const toggle = toggleOf(container);
      expect(toggle).toBeDisabled();

      await userEvent.click(toggle);
      expect(onChange).not.toHaveBeenCalled();
    });
  });
});
