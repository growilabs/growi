// @vitest-environment happy-dom

import { fireEvent, render, screen } from '@testing-library/react';

import {
  OPERATION_REASON_LABEL_KEYS,
  OPERATION_STATUS_LABEL_KEYS,
  OPERATION_TYPE_LABEL_KEYS,
} from '~/features/change-proposal/client/shared';

import { OperationRow } from './OperationRow';

const mocks = vi.hoisted(() => ({ diffModuleLoads: vi.fn() }));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('./OperationDiff', () => {
  mocks.diffModuleLoads();
  return {
    OperationDiff: () => <div data-testid="operation-diff" />,
  };
});

describe('OperationRow', () => {
  beforeEach(() => {
    mocks.diffModuleLoads.mockClear();
  });

  it('shows the type, path, status and reason with core label keys', () => {
    render(
      <OperationRow
        operation={{
          key: 'op-1',
          type: 'edit',
          status: 'stale',
          reason: 'base-revision-changed',
          page: { id: 'page-1', path: '/page/one' },
          baseRevisionId: 'rev-1',
          proposedBody: 'new',
        }}
      />,
    );

    expect(screen.getByText(OPERATION_TYPE_LABEL_KEYS.edit)).toBeTruthy();
    expect(screen.getByText('/page/one')).toBeTruthy();
    expect(screen.getByText(OPERATION_STATUS_LABEL_KEYS.stale)).toBeTruthy();
    expect(
      screen.getByText(OPERATION_REASON_LABEL_KEYS['base-revision-changed']),
    ).toBeTruthy();
  });

  it('shows the source and the destination of a move, without a body toggle', () => {
    render(
      <OperationRow
        operation={{
          key: 'op-2',
          type: 'move',
          status: 'pending',
          fromPath: '/from',
          toPath: '/to',
        }}
      />,
    );

    expect(screen.getByText(OPERATION_TYPE_LABEL_KEYS.move)).toBeTruthy();
    expect(screen.getByText('/from')).toBeTruthy();
    expect(screen.getByText('/to')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the source of a held-draft move that has only page and toPath', () => {
    render(
      <OperationRow
        operation={{
          key: 'op-4',
          type: 'move',
          page: { id: 'page-1', path: '/from' },
          toPath: '/to',
        }}
      />,
    );

    expect(screen.getByText('/from')).toBeTruthy();
    expect(screen.getByText('/to')).toBeTruthy();
  });

  it('shows the path of a create without a status for a held draft', () => {
    render(
      <OperationRow
        operation={{
          key: 'op-3',
          type: 'create',
          path: '/new/page',
          proposedBody: 'body',
        }}
      />,
    );

    expect(screen.getByText(OPERATION_TYPE_LABEL_KEYS.create)).toBeTruthy();
    expect(screen.getByText('/new/page')).toBeTruthy();
    expect(
      screen.getByText('change_proposal_chat.operation.show_body'),
    ).toBeTruthy();
  });

  it('does not load the diff component until the row is opened', async () => {
    render(
      <OperationRow
        operation={{
          key: 'op-1',
          type: 'edit',
          status: 'pending',
          page: { id: 'page-1', path: '/p' },
          baseRevisionId: 'rev-1',
          proposedBody: 'new',
        }}
      />,
    );

    expect(mocks.diffModuleLoads).not.toHaveBeenCalled();
    expect(screen.queryByTestId('operation-diff')).toBeNull();

    fireEvent.click(
      screen.getByText('change_proposal_viewer.operation.show_diff'),
    );

    expect(await screen.findByTestId('operation-diff')).toBeTruthy();
    expect(mocks.diffModuleLoads).toHaveBeenCalledTimes(1);
    expect(
      screen.getByText('change_proposal_viewer.operation.hide_diff'),
    ).toBeTruthy();
  });
});
