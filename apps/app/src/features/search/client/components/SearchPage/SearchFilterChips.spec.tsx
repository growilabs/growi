import { useRef, useState } from 'react';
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

import { SearchFilterChips } from './SearchFilterChips';

const scopeProps = {
  includeUserPages: false,
  includeTrashPages: false,
  onIncludeUserPagesChange: vi.fn(),
  onIncludeTrashPagesChange: vi.fn(),
  onClearAll: vi.fn(),
};

const filtersOf = (
  overrides: Partial<SearchFilterState>,
): SearchFilterState => ({
  ...createEmptyFilterState(),
  ...overrides,
});

// Controlled harness so an onChange that empties the filters actually re-renders
// and unmounts the chip bar — the condition under which focus must hand off to
// the fallback element. A no-op onChange would keep the bar mounted and hide the bug.
const ControlledChips = ({
  initialFilters,
  initialIncludeUserPages,
}: {
  initialFilters: SearchFilterState;
  initialIncludeUserPages?: boolean;
}) => {
  const [filters, setFilters] = useState(initialFilters);
  const [includeUserPages, setIncludeUserPages] = useState(
    initialIncludeUserPages ?? false,
  );
  const fallbackRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={fallbackRef} data-testid="fallback" readOnly />
      <SearchFilterChips
        {...scopeProps}
        filters={filters}
        onChange={setFilters}
        includeUserPages={includeUserPages}
        onIncludeUserPagesChange={setIncludeUserPages}
        onClearAll={() => {
          setFilters(createEmptyFilterState());
          setIncludeUserPages(false);
        }}
        fallbackFocusRef={fallbackRef}
      />
    </>
  );
};

describe('SearchFilterChips', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders a chip for every active filter value', () => {
    render(
      <SearchFilterChips
        {...scopeProps}
        filters={filtersOf({ authors: ['alice'], tags: ['help', 'guide'] })}
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByText('alice')).toBeInTheDocument();
    expect(screen.getByText('help')).toBeInTheDocument();
    expect(screen.getByText('guide')).toBeInTheDocument();
  });

  it('exposes the chips as a labelled group for assistive tech', () => {
    render(
      <SearchFilterChips
        {...scopeProps}
        filters={filtersOf({ authors: ['alice'] })}
        onChange={vi.fn()}
      />,
    );

    expect(screen.getByRole('group', { name: 'Filters' })).toBeInTheDocument();
  });

  it('renders a single chip for a duplicated value', () => {
    render(
      <SearchFilterChips
        {...scopeProps}
        filters={filtersOf({ authors: ['alice', 'alice'] })}
        onChange={vi.fn()}
      />,
    );

    expect(screen.getAllByText('alice')).toHaveLength(1);
  });

  it('renders nothing when no filter is set', () => {
    const { container } = render(
      <SearchFilterChips
        {...scopeProps}
        filters={createEmptyFilterState()}
        onChange={vi.fn()}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('removes only the clicked value, keeping the rest of the field', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SearchFilterChips
        {...scopeProps}
        filters={filtersOf({ tags: ['help', 'guide'] })}
        onChange={onChange}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Remove Tag: help' }));

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ tags: ['guide'] }),
    );
  });

  it('moves focus to the clear-all button after removing a chip', async () => {
    const user = userEvent.setup();
    render(
      <SearchFilterChips
        {...scopeProps}
        filters={filtersOf({ tags: ['help', 'guide'] })}
        onChange={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Remove Tag: help' }));

    expect(screen.getByRole('button', { name: 'Clear all' })).toHaveFocus();
  });

  it('asks for a single clear of filters and scopes when "clear all" is clicked', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <SearchFilterChips
        {...scopeProps}
        filters={filtersOf({ authors: ['alice'], groups: ['eng'] })}
        includeTrashPages
        onChange={onChange}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Clear all' }));

    expect(scopeProps.onClearAll).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
    expect(scopeProps.onIncludeTrashPagesChange).not.toHaveBeenCalled();
  });

  describe('scope chips', () => {
    it('shows a chip for each included scope, even with no filter set', () => {
      render(
        <SearchFilterChips
          {...scopeProps}
          filters={createEmptyFilterState()}
          includeUserPages
          includeTrashPages
          onChange={vi.fn()}
        />,
      );

      expect(
        screen.getByRole('group', { name: 'Filters' }),
      ).toBeInTheDocument();
      expect(screen.getByText('include /user')).toBeInTheDocument();
      expect(screen.getByText('include /trash')).toBeInTheDocument();
    });

    it('removes a scope from its chip', async () => {
      const user = userEvent.setup();
      render(
        <SearchFilterChips
          {...scopeProps}
          filters={filtersOf({ tags: ['help'] })}
          includeUserPages
          includeTrashPages
          onChange={vi.fn()}
        />,
      );

      await user.click(
        screen.getByRole('button', { name: 'Remove include /trash' }),
      );

      expect(scopeProps.onIncludeTrashPagesChange).toHaveBeenCalledWith(false);
      expect(scopeProps.onIncludeUserPagesChange).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Clear all' })).toHaveFocus();
    });

    it('keeps the bar while a scope remains after the last filter chip is removed', async () => {
      const user = userEvent.setup();
      render(
        <ControlledChips
          initialFilters={filtersOf({ tags: ['help'] })}
          initialIncludeUserPages
        />,
      );

      await user.click(
        screen.getByRole('button', { name: 'Remove Tag: help' }),
      );

      expect(screen.getByRole('button', { name: 'Clear all' })).toHaveFocus();
    });

    it('hands focus to the fallback when removing the last scope unmounts the bar', async () => {
      const user = userEvent.setup();
      render(
        <ControlledChips
          initialFilters={createEmptyFilterState()}
          initialIncludeUserPages
        />,
      );

      await user.click(
        screen.getByRole('button', { name: 'Remove include /user' }),
      );

      expect(
        screen.queryByRole('group', { name: 'Filters' }),
      ).not.toBeInTheDocument();
      expect(screen.getByTestId('fallback')).toHaveFocus();
    });
  });

  it('hands focus to the fallback element when removing the last chip unmounts the bar', async () => {
    const user = userEvent.setup();
    render(<ControlledChips initialFilters={filtersOf({ tags: ['help'] })} />);

    await user.click(screen.getByRole('button', { name: 'Remove Tag: help' }));

    // The bar unmounts once no filter remains, so focus must not fall to <body>.
    expect(
      screen.queryByRole('button', { name: 'Clear all' }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('fallback')).toHaveFocus();
  });

  it('hands focus to the fallback element when "clear all" unmounts the bar', async () => {
    const user = userEvent.setup();
    render(
      <ControlledChips
        initialFilters={filtersOf({ authors: ['alice'], tags: ['help'] })}
        initialIncludeUserPages
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Clear all' }));

    expect(
      screen.queryByRole('group', { name: 'Filters' }),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId('fallback')).toHaveFocus();
  });
});
