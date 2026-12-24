import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { SearchTarget } from '../../interfaces';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { target?: string }) =>
      options?.target != null ? `target: ${options.target}` : key,
  }),
}));

import { SearchTargetDropdown } from './SearchTargetDropdown';

const itemOf = (target: SearchTarget) =>
  screen.getByRole('menuitem', {
    name: `search_result.attachment_search.target.${target}`,
  });

// reactstrap reads the legacy `which`, which user-event does not set under
// jsdom, so keys are dispatched with fireEvent and an explicit key code.
const KEYS = {
  Enter: { key: 'Enter', which: 13, keyCode: 13 },
  Escape: { key: 'Escape', which: 27, keyCode: 27 },
  ArrowDown: { key: 'ArrowDown', which: 40, keyCode: 40 },
} as const;

const pressKey = (key: keyof typeof KEYS): void => {
  const focused = document.activeElement ?? document.body;
  fireEvent.keyDown(focused, KEYS[key]);
};

const toggleOf = () => screen.getByRole('button', { name: /^target: / });

describe('SearchTargetDropdown', () => {
  it('shows only the selected target on the button, and names the button with its label', () => {
    render(<SearchTargetDropdown value="pages" onChange={vi.fn()} />);

    expect(toggleOf().textContent).toContain(
      'search_result.attachment_search.target.pages',
    );
    expect(toggleOf().textContent).not.toContain('target: ');
    expect(toggleOf()).toHaveAccessibleName(
      'target: search_result.attachment_search.target.pages',
    );
  });

  it.each<SearchTarget>([
    'all',
    'pages',
    'attachments',
  ])('passes %s to the caller when it is picked with the mouse', async (next) => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    // Start from a different target so that picking `next` is a change.
    const current: SearchTarget = next === 'all' ? 'pages' : 'all';
    render(<SearchTargetDropdown value={current} onChange={onChange} />);

    await user.click(toggleOf());
    await user.click(
      screen.getByRole('menuitem', {
        name: `search_result.attachment_search.target.${next}`,
      }),
    );

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(next);
  });

  it('lets a target be picked with the keyboard alone', async () => {
    const onChange = vi.fn();
    render(<SearchTargetDropdown value="all" onChange={onChange} />);

    toggleOf().focus();
    pressKey('Enter');
    // reactstrap moves focus to the first item after the menu has opened.
    await waitFor(() => expect(itemOf('all')).toHaveFocus());
    pressKey('ArrowDown');
    expect(itemOf('pages')).toHaveFocus();
    pressKey('Enter');

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('pages');
  });
});
