// @vitest-environment happy-dom

import { render, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';

import { OperationDiff } from './OperationDiff';

const mocks = vi.hoisted(() => ({ apiv3Get: vi.fn() }));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/client/util/apiv3-client', () => ({ apiv3Get: mocks.apiv3Get }));
vi.mock('~/stores-universal/use-next-themes', () => ({
  Themes: { DARK: 'dark', LIGHT: 'light' },
  useNextThemes: () => ({ theme: undefined }),
}));
vi.mock('~/stores/admin/customize', () => ({
  useSWRxGrowiThemeSetting: () => ({ data: undefined }),
}));

const renderDiff = (
  operation: Parameters<typeof OperationDiff>[0]['operation'],
) =>
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <OperationDiff operation={operation} />
    </SWRConfig>,
  );

describe('OperationDiff', () => {
  beforeEach(() => {
    mocks.apiv3Get.mockReset();
  });

  it('shows a diff between the LF-normalized base revision and the new body', async () => {
    mocks.apiv3Get.mockResolvedValue({
      data: { revision: { body: 'same\r\nold line\r\n' } },
    });

    const { container } = renderDiff({
      key: 'op-1',
      type: 'edit',
      page: { id: 'page-1', path: '/p' },
      baseRevisionId: 'rev-1',
      proposedBody: 'same\nnew line\n',
    });

    expect(
      screen.getByText('change_proposal_viewer.operation.diff_loading'),
    ).toBeTruthy();
    await waitFor(() => expect(container.textContent).toContain('new line'));
    expect(mocks.apiv3Get).toHaveBeenCalledWith('/revisions/rev-1', {
      pageId: 'page-1',
    });
    // An unchanged line must not show as changed because of CRLF.
    const textOf = (selector: string) =>
      Array.from(container.querySelectorAll(selector))
        .map((el) => el.textContent)
        .join(' ');
    expect(textOf('.d2h-del')).toContain('old line');
    expect(textOf('.d2h-ins')).toContain('new line');
    expect(textOf('.d2h-del')).not.toContain('same');
    expect(textOf('.d2h-ins')).not.toContain('same');
  });

  it('says the diff is unavailable when the base revision cannot be fetched', async () => {
    mocks.apiv3Get.mockRejectedValue(new Error('gone'));

    renderDiff({
      key: 'op-1',
      type: 'edit',
      page: { id: 'page-1', path: '/p' },
      baseRevisionId: 'rev-1',
      proposedBody: 'new',
    });

    expect(
      await screen.findByText(
        'change_proposal_viewer.operation.diff_unavailable',
      ),
    ).toBeTruthy();
  });

  it('shows the body of a create without fetching anything', () => {
    renderDiff({
      key: 'op-2',
      type: 'create',
      path: '/new',
      proposedBody: 'brand new body',
    });

    expect(screen.getByText('brand new body')).toBeTruthy();
    expect(mocks.apiv3Get).not.toHaveBeenCalled();
  });
});
