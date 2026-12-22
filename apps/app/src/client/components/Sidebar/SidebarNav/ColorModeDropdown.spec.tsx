import { ColorScheme } from '@growi/core';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { NextThemesProvider } from '~/stores-universal/use-next-themes';

import { ColorModeDropdown } from './ColorModeDropdown';

vi.mock('next-i18next', () => ({
  useTranslation: (ns: string) => ({
    t: (key: string) =>
      ns === 'commons' && key === 'personal_dropdown.color_mode'
        ? 'Color mode'
        : key,
  }),
}));

vi.mock('~/states/global', () => ({
  useForcedColorScheme: () => undefined,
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

const selectMode = async (label: string) => {
  await openMenu();
  await userEvent.click(screen.getByRole('option', { name: label }));
};

const expectSelected = (label: string) => {
  const selected = screen
    .getAllByRole('option')
    .filter((option) => option.getAttribute('aria-selected') === 'true');
  expect(selected).toEqual([screen.getByRole('option', { name: label })]);
};

const expectAppliedScheme = async (expected: ColorScheme) => {
  await waitFor(() => {
    expect(document.documentElement.getAttribute('data-bs-theme')).toBe(
      expected,
    );
  });
};

const pressKey = (target: HTMLElement, key: string, which: number) => {
  fireEvent.keyDown(target, { key, which, keyCode: which });
};

describe('ColorModeDropdown', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-bs-theme');
  });

  it('offers Light, Dark and Auto in a labelled list, with Auto selected by default', async () => {
    renderDropdown();
    await openMenu();

    expect(screen.getByRole('listbox', { name: 'Color mode' })).toBeVisible();
    expectSelected('Auto');
  });

  it('applies Dark to the page and marks it selected', async () => {
    renderDropdown();

    await selectMode('Dark');

    await expectAppliedScheme(ColorScheme.DARK);
    await openMenu();
    expectSelected('Dark');
  });

  it('switches back to Light after Dark was chosen', async () => {
    renderDropdown();
    await selectMode('Dark');
    await expectAppliedScheme(ColorScheme.DARK);

    await selectMode('Light');

    await expectAppliedScheme(ColorScheme.LIGHT);
    await openMenu();
    expectSelected('Light');
  });

  it('can be operated with the keyboard alone', async () => {
    renderDropdown();
    const toggle = screen.getByRole('button', { name: 'Color mode' });

    // reactstrap reads the legacy `which` code, which user-event does not set
    pressKey(toggle, 'Enter', 13);
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Auto' })).toHaveFocus();
    });
    pressKey(screen.getByRole('option', { name: 'Auto' }), 'ArrowUp', 38);
    expect(screen.getByRole('option', { name: 'Dark' })).toHaveFocus();
    pressKey(screen.getByRole('option', { name: 'Dark' }), 'Enter', 13);

    await expectAppliedScheme(ColorScheme.DARK);
    expect(toggle).toHaveFocus();
  });

  it('moves focus to the selected option when opened with the keyboard', async () => {
    renderDropdown();
    await selectMode('Dark');
    await expectAppliedScheme(ColorScheme.DARK);
    const toggle = screen.getByRole('button', { name: 'Color mode' });
    toggle.focus();

    pressKey(toggle, 'Enter', 13);

    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Dark' })).toHaveFocus();
    });
  });

  it('closes with Escape and returns focus to the button', async () => {
    renderDropdown();
    const toggle = screen.getByRole('button', { name: 'Color mode' });
    pressKey(toggle, 'Enter', 13);
    await waitFor(() => {
      expect(screen.getByRole('option', { name: 'Auto' })).toHaveFocus();
    });

    pressKey(screen.getByRole('option', { name: 'Auto' }), 'Escape', 27);

    await waitFor(() => {
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    });
    expect(toggle).toHaveFocus();
  });

  it('keeps the selection across a reload', async () => {
    const { unmount } = renderDropdown();
    await selectMode('Dark');
    unmount();

    renderDropdown();
    await openMenu();

    expectSelected('Dark');
  });
});
