import { ColorScheme } from '@growi/core';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { NextThemesProvider } from '~/stores-universal/use-next-themes';

import { ColorModeDropdown } from './ColorModeDropdown';

const state = vi.hoisted(() => ({
  forcedColorScheme: undefined as ColorScheme | undefined,
}));

vi.mock('~/states/global', () => ({
  useForcedColorScheme: () => state.forcedColorScheme,
}));

const renderDropdown = () =>
  render(
    <NextThemesProvider>
      <ColorModeDropdown />
    </NextThemesProvider>,
  );

const openMenu = async () => {
  await userEvent.click(screen.getByRole('button', { name: 'Color mode' }));
};

describe('ColorModeDropdown', () => {
  beforeEach(() => {
    state.forcedColorScheme = undefined;
    localStorage.clear();
    document.documentElement.removeAttribute('data-bs-theme');
  });

  it('offers Light, Dark and Auto, with Auto selected by default', async () => {
    renderDropdown();
    await openMenu();

    expect(screen.getByRole('menuitem', { name: 'Light' })).toHaveAttribute(
      'aria-current',
      'false',
    );
    expect(screen.getByRole('menuitem', { name: 'Dark' })).toHaveAttribute(
      'aria-current',
      'false',
    );
    expect(screen.getByRole('menuitem', { name: 'Auto' })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it.each([
    ['Dark', ColorScheme.DARK],
    ['Light', ColorScheme.LIGHT],
  ])('applies %s to the page and marks it selected', async (label, expected) => {
    renderDropdown();
    await openMenu();

    await userEvent.click(screen.getByRole('menuitem', { name: label }));

    await waitFor(() => {
      expect(document.documentElement.getAttribute('data-bs-theme')).toBe(
        expected,
      );
    });
    await openMenu();
    expect(screen.getByRole('menuitem', { name: label })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('keeps the selection across a reload', async () => {
    const { unmount } = renderDropdown();
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Dark' }));
    unmount();

    renderDropdown();
    await openMenu();

    expect(screen.getByRole('menuitem', { name: 'Dark' })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('is not shown when the GROWI theme forces a single color scheme', () => {
    state.forcedColorScheme = ColorScheme.LIGHT;

    renderDropdown();

    expect(
      screen.queryByRole('button', { name: 'Color mode' }),
    ).not.toBeInTheDocument();
  });
});
