// @vitest-environment happy-dom

import type { IRevisionHasId } from '@growi/core';
import { render } from '@testing-library/react';
import { mock } from 'vitest-mock-extended';

import { RevisionDiff } from './RevisionDiff';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/stores-universal/use-next-themes', () => ({
  Themes: { DARK: 'dark', LIGHT: 'light' },
  useNextThemes: () => ({ theme: undefined }),
}));
vi.mock('~/stores/admin/customize', () => ({
  useSWRxGrowiThemeSetting: () => ({ data: undefined }),
}));

const makeRevision = (id: string, body: string): IRevisionHasId =>
  mock<IRevisionHasId>({
    _id: id,
    pageId: 'page-id',
    body,
    createdAt: new Date('2026-01-01T00:00:00Z'),
  });

const diff = (isWordWrapEnabled: boolean) => (
  <RevisionDiff
    revisionDiffOpened
    isWordWrapEnabled={isWordWrapEnabled}
    previousRevision={makeRevision('rev1', 'old line\n')}
    currentRevision={makeRevision('rev2', 'new line\n')}
    currentPageId="page-id"
    currentPagePath="/path"
    onClose={vi.fn()}
  />
);

// The wrapping layout itself is CSS; playwright/20-basic-features/revision-comparison-word-wrap.spec.ts
// checks it in a browser. This covers the class that CSS hangs on.
describe('RevisionDiff', () => {
  it('renders both sides of the diff', () => {
    const { container } = render(diff(false));

    expect(container.querySelectorAll('.d2h-file-side-diff')).toHaveLength(2);
    expect(container.textContent).toContain('old line');
    expect(container.textContent).toContain('new line');
  });

  it('marks the diff as wrapped only while word wrap is enabled', () => {
    const { container, rerender } = render(diff(true));
    expect(
      container.querySelector('.word-wrap .revision-history-diff'),
    ).not.toBeNull();

    rerender(diff(false));
    expect(container.querySelector('.word-wrap')).toBeNull();
    expect(container.querySelector('.revision-history-diff')).not.toBeNull();
  });
});
