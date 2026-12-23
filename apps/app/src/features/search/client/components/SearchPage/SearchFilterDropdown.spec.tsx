import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import {
  createEmptyFilterState,
  type SearchFilterState,
} from '../../utils/search-query';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, arg?: string | { target?: string }) => {
      if (typeof arg === 'string') return arg;
      if (arg?.target != null) return `include ${arg.target}`;
      return key;
    },
  }),
}));

// The real panel needs SWR and Jotai; a stub with one input whose suggestion
// list is open and one without is enough to exercise the dropdown's own keys.
vi.mock('./SearchFilterPanel', () => ({
  SearchFilterPanel: () => (
    <div data-testid="filter-panel">
      <input
        role="combobox"
        aria-label="open list"
        aria-expanded="true"
        aria-controls="suggestions"
        readOnly
      />
      <input aria-label="plain input" readOnly />
    </div>
  ),
}));

import { SearchFilterDropdown } from './SearchFilterDropdown';

const filtersOf = (
  overrides: Partial<SearchFilterState>,
): SearchFilterState => ({
  ...createEmptyFilterState(),
  ...overrides,
});

const baseProps = {
  filters: createEmptyFilterState(),
  onFiltersChange: vi.fn(),
  includeUserPages: false,
  includeTrashPages: false,
  onIncludeUserPagesChange: vi.fn(),
  onIncludeTrashPagesChange: vi.fn(),
};

const toggleOf = () => screen.getByRole('button', { name: /Filters/ });

describe('SearchFilterDropdown', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('active-condition count', () => {
    it('counts every filter value plus each included scope', () => {
      render(
        <SearchFilterDropdown
          {...baseProps}
          filters={filtersOf({ authors: ['alice'], tags: ['help', 'guide'] })}
          includeTrashPages
        />,
      );

      expect(toggleOf()).toHaveTextContent(/Filters\s*4/);
    });

    it('shows no number when nothing is active', () => {
      render(<SearchFilterDropdown {...baseProps} />);

      expect(toggleOf()).not.toHaveTextContent(/\d/);
    });
  });

  it('does not render the contents until first opened', async () => {
    const user = userEvent.setup();
    render(<SearchFilterDropdown {...baseProps} />);

    expect(screen.queryByTestId('filter-panel')).not.toBeInTheDocument();

    await user.click(toggleOf());

    expect(screen.getByTestId('filter-panel')).toBeInTheDocument();
  });

  describe('scope checkboxes', () => {
    it('reflects the props and reports changes', async () => {
      const user = userEvent.setup();
      render(<SearchFilterDropdown {...baseProps} includeUserPages />);
      await user.click(toggleOf());

      const userCheckbox = screen.getByRole('checkbox', {
        name: 'include /user',
      });
      const trashCheckbox = screen.getByRole('checkbox', {
        name: 'include /trash',
      });
      expect(userCheckbox).toBeChecked();
      expect(trashCheckbox).not.toBeChecked();

      await user.click(trashCheckbox);
      await user.click(userCheckbox);

      expect(baseProps.onIncludeTrashPagesChange).toHaveBeenCalledWith(true);
      expect(baseProps.onIncludeUserPagesChange).toHaveBeenCalledWith(false);
    });

    it('hides the /user scope when user pages are disabled', async () => {
      const user = userEvent.setup();
      render(<SearchFilterDropdown {...baseProps} disableUserPages />);
      await user.click(toggleOf());

      expect(
        screen.queryByRole('checkbox', { name: 'include /user' }),
      ).not.toBeInTheDocument();
      expect(
        screen.getByRole('checkbox', { name: 'include /trash' }),
      ).toBeInTheDocument();
    });
  });

  describe('closing', () => {
    it('stays open while the contents are operated', async () => {
      const user = userEvent.setup();
      render(<SearchFilterDropdown {...baseProps} />);
      await user.click(toggleOf());

      await user.click(
        screen.getByRole('checkbox', { name: 'include /trash' }),
      );
      await user.click(screen.getByRole('textbox', { name: 'plain input' }));

      expect(toggleOf()).toHaveAttribute('aria-expanded', 'true');
    });

    it('closes on an outside click without taking focus from the clicked element', async () => {
      const user = userEvent.setup();
      render(
        <>
          <button type="button">outside</button>
          <SearchFilterDropdown {...baseProps} />
        </>,
      );
      await user.click(toggleOf());

      await user.click(screen.getByRole('button', { name: 'outside' }));

      expect(toggleOf()).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByRole('button', { name: 'outside' })).toHaveFocus();
    });

    it('closes on Esc from an input and returns focus to the button', async () => {
      const user = userEvent.setup();
      render(<SearchFilterDropdown {...baseProps} />);
      await user.click(toggleOf());
      await user.click(screen.getByRole('textbox', { name: 'plain input' }));

      await user.keyboard('{Escape}');

      expect(toggleOf()).toHaveAttribute('aria-expanded', 'false');
      expect(toggleOf()).toHaveFocus();
    });

    it('leaves Esc to an open suggestion list inside', async () => {
      const user = userEvent.setup();
      render(<SearchFilterDropdown {...baseProps} />);
      await user.click(toggleOf());
      await user.click(screen.getByRole('combobox', { name: 'open list' }));

      await user.keyboard('{Escape}');

      expect(toggleOf()).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('combobox', { name: 'open list' })).toHaveFocus();
    });
  });
});
