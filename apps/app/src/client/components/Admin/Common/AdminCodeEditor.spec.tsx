import { render } from '@testing-library/react';
import { mock } from 'vitest-mock-extended';

import { useNextThemes } from '~/stores-universal/use-next-themes';

import { AdminCodeEditor } from './AdminCodeEditor';

vi.mock('~/stores-universal/use-next-themes');

const setDarkMode = (isDarkMode: boolean) => {
  // Only isDarkMode is consumed by AdminCodeEditor; auto-stub the rest.
  vi.mocked(useNextThemes).mockReturnValue(
    mock<ReturnType<typeof useNextThemes>>({ isDarkMode }),
  );
};

describe('AdminCodeEditor', () => {
  it('follows the admin light theme', () => {
    setDarkMode(false);
    const { container } = render(
      <AdminCodeEditor language="css" value="" onChange={vi.fn()} />,
    );

    expect(container.querySelector('.cm-theme-light')).not.toBeNull();
    expect(container.querySelector('.cm-theme-dark')).toBeNull();
  });

  it('follows the admin dark theme', () => {
    setDarkMode(true);
    const { container } = render(
      <AdminCodeEditor language="css" value="" onChange={vi.fn()} />,
    );

    expect(container.querySelector('.cm-theme-dark')).not.toBeNull();
    expect(container.querySelector('.cm-theme-light')).toBeNull();
  });
});
