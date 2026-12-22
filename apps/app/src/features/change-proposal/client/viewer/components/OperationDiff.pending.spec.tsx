// @vitest-environment happy-dom

import { fireEvent, render, screen } from '@testing-library/react';
import { SWRConfig } from 'swr';

import type { OperationView } from '../../../interfaces';
import { OperationDiff } from './OperationDiff';

const mocks = vi.hoisted(() => ({ apiv3Get: vi.fn(), apiv3Post: vi.fn() }));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/client/util/apiv3-client', () => mocks);
vi.mock('../../shared/diff', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../shared/diff')>()),
  UnifiedDiffView: ({ unifiedDiff }: { unifiedDiff: string }) => (
    <pre data-testid="unified-diff">{unifiedDiff}</pre>
  ),
}));

const pendingEdit: OperationView = {
  key: 'op-1',
  type: 'edit',
  status: 'pending',
  page: { id: 'page-1', path: '/p' },
  baseRevisionId: 'rev-base',
  proposedBody: 'same\nnew\n',
};

const renderDiff = (operation: OperationView): void => {
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <OperationDiff operation={operation} />
    </SWRConfig>,
  );
};

const open = (): void => {
  fireEvent.click(
    screen.getByText('change_proposal_viewer.operation.show_diff'),
  );
};

describe('OperationDiff of a pending operation', () => {
  beforeEach(() => {
    mocks.apiv3Get.mockReset();
    mocks.apiv3Post.mockReset();
  });

  it('shows the change from the base body once opened', async () => {
    mocks.apiv3Get.mockResolvedValue({
      data: { revision: { body: 'same\nold\n' } },
    });
    renderDiff(pendingEdit);
    expect(mocks.apiv3Get).not.toHaveBeenCalled();

    open();

    const lines = (
      await screen.findByTestId('unified-diff')
    ).textContent?.split('\n');
    expect(lines).toEqual(expect.arrayContaining([' same', '-old', '+new']));
  });

  it('says the diff is unavailable when the base body cannot be fetched', async () => {
    mocks.apiv3Get.mockRejectedValue([]);
    renderDiff(pendingEdit);

    open();

    expect(
      await screen.findByText(
        'change_proposal_viewer.operation.diff_unavailable',
      ),
    ).toBeTruthy();
  });
});
