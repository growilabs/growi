import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createStore, Provider } from 'jotai';

import type { SupportedActionType } from '~/interfaces/activity';
import { auditLogAvailableActionsAtom } from '~/states/server-configurations';

import { AuditLogExportModal } from './AuditLogExportModal';

const { apiv3Post } = vi.hoisted(() => ({ apiv3Post: vi.fn() }));

vi.mock('~/client/util/apiv3-client', () => ({ apiv3Post }));
vi.mock('~/client/util/toastr', () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
// Fetches the username suggestions, which are irrelevant to the actions filter.
vi.mock('./AuditLogUsernameTypeahead', () => ({
  AuditLogUsernameTypeahead: () => null,
}));
// Imports a stylesheet module that only a build generates.
vi.mock('./DateRangePicker', () => ({ DateRangePicker: () => null }));

const AVAILABLE: SupportedActionType[] = ['PAGE_CREATE', 'PAGE_UPDATE'];

const renderModal = (
  selectedActions: SupportedActionType[],
  availableActions = AVAILABLE,
) => {
  const store = createStore();
  store.set(auditLogAvailableActionsAtom, availableActions);

  render(
    <Provider store={store}>
      <AuditLogExportModal
        isOpen
        onClose={vi.fn()}
        initialActionMap={
          new Map(
            availableActions.map((action) => [
              action,
              selectedActions.includes(action),
            ]),
          )
        }
      />
    </Provider>,
  );

  return screen.getByRole('button', { name: /audit_log_management\.export$/ });
};

const REASON = 'audit_log_management.export_requires_action';

describe('AuditLogExportModal', () => {
  beforeEach(() => {
    apiv3Post.mockReset().mockResolvedValue(undefined);
  });

  it('exports without an actions condition when every action is selected', async () => {
    const exportButton = renderModal(AVAILABLE);

    await userEvent.click(exportButton);

    expect(apiv3Post).toHaveBeenCalledWith('/audit-log-bulk-export', {
      filters: {},
    });
    expect(screen.queryByText(REASON)).not.toBeInTheDocument();
  });

  it('exports only the selected actions when some are unselected', async () => {
    const exportButton = renderModal(['PAGE_UPDATE']);

    await userEvent.click(exportButton);

    expect(apiv3Post).toHaveBeenCalledWith('/audit-log-bulk-export', {
      filters: { actions: ['PAGE_UPDATE'] },
    });
  });

  it('disables the export and shows the reason when no action is selected', () => {
    const exportButton = renderModal([]);

    expect(exportButton).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(REASON);
    expect(exportButton).toHaveAccessibleDescription(REASON);
  });

  it('does not ask for a selection when the settings leave no action to select', () => {
    const exportButton = renderModal([], []);

    expect(exportButton).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent(
      'audit_log_management.no_available_actions',
    );
    expect(screen.queryByText(REASON)).not.toBeInTheDocument();
  });

  it('enables the export again once an action is selected', async () => {
    const exportButton = renderModal([]);
    const status = screen.getByRole('status');
    expect(exportButton).toBeDisabled();

    await userEvent.click(
      screen.getByRole('checkbox', {
        name: 'admin:audit_log_action.PAGE_CREATE',
      }),
    );

    expect(exportButton).toBeEnabled();
    // The live region itself stays, so that a screen reader reads later changes.
    expect(screen.getByRole('status')).toBe(status);
    expect(status).toBeEmptyDOMElement();
  });
});
