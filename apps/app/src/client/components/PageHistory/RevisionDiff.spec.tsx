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

// The wrapped layout is CSS only, so it is checked in a browser by
// playwright/20-basic-features/revision-comparison-word-wrap.spec.ts.
describe('RevisionDiff', () => {
  it.each([
    false,
    true,
  ])('renders both sides of the diff (word wrap: %s)', (isWordWrapEnabled) => {
    const { container } = render(diff(isWordWrapEnabled));

    expect(container.querySelectorAll('.d2h-file-side-diff')).toHaveLength(2);
    expect(container.textContent).toContain('old line');
    expect(container.textContent).toContain('new line');
  });
});
