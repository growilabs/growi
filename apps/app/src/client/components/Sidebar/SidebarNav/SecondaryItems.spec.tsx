import { ColorScheme } from '@growi/core';
import { render, screen } from '@testing-library/react';

import { SecondaryItems } from './SecondaryItems';

const state = vi.hoisted(() => ({
  isGuestUser: false,
  forcedColorScheme: undefined as ColorScheme | undefined,
}));

vi.mock('~/states/context', () => ({
  useIsAdmin: () => false,
  useIsGuestUser: () => state.isGuestUser,
}));
vi.mock('~/states/global', () => ({
  useForcedColorScheme: () => state.forcedColorScheme,
}));
vi.mock('./HelpDropdown', () => ({ HelpDropdown: () => null }));
vi.mock('./PersonalDropdown', () => ({
  PersonalDropdown: () => <div>personal-dropdown</div>,
}));
vi.mock('./ColorModeDropdown', () => ({
  ColorModeDropdown: () => <div>color-mode-dropdown</div>,
}));

describe('SecondaryItems', () => {
  beforeEach(() => {
    state.forcedColorScheme = undefined;
  });

  it('shows the color mode switcher instead of the personal menu to a guest', async () => {
    state.isGuestUser = true;

    render(<SecondaryItems />);

    expect(await screen.findByText('color-mode-dropdown')).toBeInTheDocument();
    expect(screen.queryByText('personal-dropdown')).not.toBeInTheDocument();
  });

  it('shows the personal menu and no color mode switcher to a logged-in user', async () => {
    state.isGuestUser = false;

    render(<SecondaryItems />);

    expect(await screen.findByText('personal-dropdown')).toBeInTheDocument();
    expect(screen.queryByText('color-mode-dropdown')).not.toBeInTheDocument();
  });

  it('shows neither to a guest when the GROWI theme forces a single color scheme', () => {
    state.isGuestUser = true;
    state.forcedColorScheme = ColorScheme.LIGHT;

    render(<SecondaryItems />);

    expect(screen.queryByText('color-mode-dropdown')).not.toBeInTheDocument();
    expect(screen.queryByText('personal-dropdown')).not.toBeInTheDocument();
  });
});
