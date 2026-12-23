import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { SORT_AXIS, SORT_ORDER } from '~/interfaces/search';

import { createEmptyFilterState } from '../../utils/search-query';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, arg?: string | { target?: string }) => {
      if (typeof arg === 'string') return arg;
      if (arg?.target != null) return `include ${arg.target}`;
      return key;
    },
  }),
}));

vi.mock('./SearchModalTriggerinput', async () => {
  const React = await import('react');
  return {
    SearchModalTriggerinput: React.forwardRef<HTMLInputElement>(
      (_props, ref) => <input ref={ref} data-testid="keyword-input" />,
    ),
  };
});
vi.mock('./SearchOptionModal', () => ({
  SearchOptionModalLazyLoaded: () => null,
}));
vi.mock('./SearchFilterPanel', () => ({ SearchFilterPanel: () => null }));

import SearchControl from './SearchControl';

const baseProps = {
  isEnableSort: true,
  isEnableFilter: false,
  disableUserPages: false,
  initialSearchConditions: {},
  extraControls: null,
};

// The dropdown items are always in the DOM, so the toggle is found by its
// Bootstrap hook rather than by accessible name.
const sortToggleOf = (container: HTMLElement): HTMLElement => {
  const toggle = container.querySelector<HTMLElement>(
    '[data-bs-toggle="dropdown"]',
  );
  if (toggle == null) {
    throw new Error('sort toggle not found');
  }
  return toggle;
};

describe('SearchControl', () => {
  describe('leadingControl', () => {
    it('places the element first in the controls row and wraps the row below lg', () => {
      render(
        <SearchControl
          {...baseProps}
          leadingControl={<div data-testid="leading">scope</div>}
          extraControls={<div data-testid="extra">extra</div>}
        />,
      );

      const leading = screen.getByTestId('leading');
      const row = leading.closest('.search-control');
      expect(row).not.toBeNull();
      expect(row).toHaveClass('flex-wrap');
      // The leading element sits in a full-width item that comes first.
      const leadingItem = leading.parentElement;
      expect(row?.firstElementChild).toBe(leadingItem);
      expect(leadingItem).toHaveClass('col-12', 'col-lg-auto');
      // The other controls stay in the same row, after it.
      expect(row).toContainElement(screen.getByTestId('extra'));
    });

    it('renders no leading item when it is not given', () => {
      const { container } = render(<SearchControl {...baseProps} />);

      const row = sortToggleOf(container).closest('.search-control');
      expect(row?.firstElementChild).toContainElement(sortToggleOf(container));
      expect(row).not.toHaveClass('flex-wrap');
    });
  });

  describe('isSortDisabled', () => {
    it('shows relevance, disables the sort button, and keeps the chosen sort', () => {
      const initialSearchConditions = {
        sort: SORT_AXIS.UPDATED_AT,
        order: SORT_ORDER.ASC,
      };
      const { container, rerender } = render(
        <SearchControl
          {...baseProps}
          initialSearchConditions={initialSearchConditions}
          isSortDisabled
        />,
      );

      const toggle = sortToggleOf(container);
      expect(toggle).toBeDisabled();
      expect(toggle).toHaveTextContent(
        `search_result.sort_axis.${SORT_AXIS.RELATION_SCORE}`,
      );

      rerender(
        <SearchControl
          {...baseProps}
          initialSearchConditions={initialSearchConditions}
          isSortDisabled={false}
        />,
      );

      expect(sortToggleOf(container)).toHaveTextContent(
        `search_result.sort_axis.${SORT_AXIS.UPDATED_AT}`,
      );
    });

    it('shows the chosen sort and leaves the toggle enabled otherwise', () => {
      const { container } = render(
        <SearchControl
          {...baseProps}
          initialSearchConditions={{ sort: SORT_AXIS.UPDATED_AT }}
        />,
      );

      const toggle = sortToggleOf(container);
      expect(toggle).toBeEnabled();
      expect(toggle).toHaveTextContent(
        `search_result.sort_axis.${SORT_AXIS.UPDATED_AT}`,
      );
    });
  });

  describe('filter dropdown', () => {
    const filterProps = {
      ...baseProps,
      isEnableFilter: true,
      onSearchInvoked: vi.fn(),
    };

    beforeEach(() => {
      vi.clearAllMocks();
    });

    const filterToggle = () => screen.getByRole('button', { name: /Filters/ });

    it('shows the number of active filter values and scopes on the button', () => {
      render(
        <SearchControl
          {...filterProps}
          initialSearchConditions={{
            filters: { ...createEmptyFilterState(), authors: ['alice'] },
            includeTrashPages: true,
          }}
        />,
      );

      expect(filterToggle()).toHaveTextContent(/Filters\s*2/);
    });

    it('re-runs the search when a scope is changed in the dropdown', async () => {
      const user = userEvent.setup();
      render(<SearchControl {...filterProps} />);

      await user.click(filterToggle());
      await user.click(
        screen.getByRole('checkbox', { name: 'include /trash' }),
      );

      expect(filterProps.onSearchInvoked).toHaveBeenLastCalledWith(
        '',
        expect.objectContaining({ includeTrashPages: true }),
      );
      expect(
        screen.getByRole('button', { name: 'Remove include /trash' }),
      ).toBeInTheDocument();
    });

    it('re-runs the search without a scope removed from the chip row', async () => {
      const user = userEvent.setup();
      render(
        <SearchControl
          {...filterProps}
          initialSearchConditions={{ includeUserPages: true }}
        />,
      );

      await user.click(
        screen.getByRole('button', { name: 'Remove include /user' }),
      );

      expect(filterProps.onSearchInvoked).toHaveBeenLastCalledWith(
        '',
        expect.objectContaining({ includeUserPages: false }),
      );
    });

    it('clears filters and scopes with a single search from "clear all"', async () => {
      const user = userEvent.setup();
      render(
        <SearchControl
          {...filterProps}
          initialSearchConditions={{
            keyword: 'sandbox',
            filters: { ...createEmptyFilterState(), tags: ['help'] },
            includeUserPages: true,
            includeTrashPages: true,
          }}
        />,
      );

      await user.click(screen.getByRole('button', { name: 'Clear all' }));

      expect(filterProps.onSearchInvoked).toHaveBeenCalledTimes(1);
      expect(filterProps.onSearchInvoked).toHaveBeenCalledWith(
        'sandbox',
        expect.objectContaining({
          filters: createEmptyFilterState(),
          includeUserPages: false,
          includeTrashPages: false,
        }),
      );
      expect(filterToggle()).not.toHaveTextContent(/\d/);
    });
  });
});
