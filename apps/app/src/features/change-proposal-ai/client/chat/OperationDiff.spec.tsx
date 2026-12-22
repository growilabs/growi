// @vitest-environment happy-dom

import { render, screen } from '@testing-library/react';
import { SWRConfig } from 'swr';

import { OperationDiff } from './OperationDiff';

const mocks = vi.hoisted(() => ({ apiv3Get: vi.fn() }));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/client/util/apiv3-client', () => ({ apiv3Get: mocks.apiv3Get }));
vi.mock(
  '~/features/change-proposal/client/shared/diff',
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import('~/features/change-proposal/client/shared/diff')
    >()),
    UnifiedDiffView: ({ unifiedDiff }: { unifiedDiff: string }) => (
      <pre data-testid="unified-diff">{unifiedDiff}</pre>
    ),
  }),
);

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

    renderDiff({
      key: 'op-1',
      type: 'edit',
      page: { id: 'page-1', path: '/p' },
      baseRevisionId: 'rev-1',
      proposedBody: 'same\nnew line\n',
    });

    expect(
      screen.getByText('change_proposal_viewer.operation.diff_loading'),
    ).toBeTruthy();
    const diff = await screen.findByTestId('unified-diff');
    expect(mocks.apiv3Get).toHaveBeenCalledWith('/revisions/rev-1', {
      pageId: 'page-1',
    });
    const lines = (diff.textContent ?? '').split('\n');
    expect(lines).toContain('-old line');
    expect(lines).toContain('+new line');
    // An unchanged line must not show as changed because of CRLF.
    expect(lines).toContain(' same');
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
