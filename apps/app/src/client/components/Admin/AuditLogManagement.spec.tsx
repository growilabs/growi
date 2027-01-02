import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createStore, Provider } from 'jotai';

import type { SupportedActionType } from '~/interfaces/activity';
import {
  auditLogAvailableActionsAtom,
  auditLogEnabledAtom,
} from '~/states/server-configurations';

import { AuditLogManagement } from './AuditLogManagement';

const { apiv3Post, useSWRxActivity } = vi.hoisted(() => ({
  apiv3Post: vi.fn(),
  useSWRxActivity: vi.fn(),
}));

vi.mock('~/client/util/apiv3-client', () => ({ apiv3Post }));
vi.mock('~/client/util/toastr', () => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));
vi.mock('~/stores/activity', () => ({ useSWRxActivity }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
// Fetches the username suggestions, which are irrelevant to the actions filter.
vi.mock('./AuditLog/AuditLogUsernameTypeahead', () => ({
  AuditLogUsernameTypeahead: () => null,
}));
// Imports a stylesheet module that only a build generates.
vi.mock('./AuditLog/DateRangePicker', () => ({
  DateRangePicker: ({
    onChange,
  }: {
    onChange: (dates: [Date, Date | null]) => void;
  }) => (
    <>
      <button
        type="button"
        onClick={() => onChange([new Date(2026, 11, 1), null])}
      >
        pick one day
      </button>
      <button
        type="button"
        onClick={() => onChange([new Date(2026, 11, 1), new Date(2026, 11, 3)])}
      >
        pick three days
      </button>
    </>
  ),
}));

const AVAILABLE: SupportedActionType[] = ['PAGE_CREATE', 'PAGE_UPDATE'];

const CATEGORY = 'admin:audit_log_action_category.Page';
const PAGE_CREATE = 'admin:audit_log_action.PAGE_CREATE';
const EXPORT = /audit_log_management\.export$/;

const renderList = () => {
  const store = createStore();
  store.set(auditLogEnabledAtom, true);
  store.set(auditLogAvailableActionsAtom, AVAILABLE);
  render(
    <Provider store={store}>
      <AuditLogManagement />
    </Provider>,
  );
};

const openExport = async () => {
  await userEvent.click(screen.getByRole('button', { name: EXPORT }));
  return within(screen.getByRole('dialog'));
};

const listFilter = () => useSWRxActivity.mock.lastCall?.[2];
const listActions = () => useSWRxActivity.mock.lastCall?.[2].actions;

describe('AuditLogManagement', () => {
  beforeEach(() => {
    apiv3Post.mockReset().mockResolvedValue(undefined);
    useSWRxActivity.mockReset().mockReturnValue({
      data: { docs: [], totalDocs: 0, totalPages: 0 },
      mutate: vi.fn(),
    });
  });

  it('changes only the export when the labels in the export dialog are clicked', async () => {
    renderList();
    const dialog = await openExport();

    await userEvent.click(dialog.getByText(CATEGORY));
    expect(dialog.getByRole('button', { name: EXPORT })).toBeDisabled();

    await userEvent.click(dialog.getByText(PAGE_CREATE));
    await userEvent.click(dialog.getByRole('button', { name: EXPORT }));

    expect(apiv3Post).toHaveBeenCalledWith('/audit-log-bulk-export', {
      filters: { actions: ['PAGE_CREATE'] },
    });
    expect(listActions()).toBeUndefined();
  });

  it('opens the export with the categories unchecked when the list has no action selected, and one click selects them', async () => {
    renderList();
    await userEvent.click(screen.getByRole('checkbox', { name: CATEGORY }));
    expect(listActions()).toEqual([]);

    const dialog = await openExport();
    const category = dialog.getByRole('checkbox', { name: CATEGORY });
    expect(category).not.toBeChecked();

    await userEvent.click(category);

    expect(category).toBeChecked();
    expect(dialog.getByRole('button', { name: EXPORT })).toBeEnabled();
  });

  it('unchecks a category when one of its actions is unselected, and checks it again on clear', async () => {
    renderList();
    const category = screen.getByRole('checkbox', { name: CATEGORY });

    await userEvent.click(screen.getByRole('checkbox', { name: PAGE_CREATE }));
    expect(category).not.toBeChecked();

    await userEvent.click(
      screen.getByRole('button', { name: 'admin:audit_log_management.clear' }),
    );
    expect(category).toBeChecked();
  });

  it.each([
    { pick: 'pick one day', dateTo: new Date(2026, 11, 1, 23, 59, 59, 999) },
    { pick: 'pick three days', dateTo: new Date(2026, 11, 3, 23, 59, 59, 999) },
  ])('requests the same period for the list and the export after "$pick"', async ({
    pick,
    dateTo,
  }) => {
    renderList();
    await userEvent.click(screen.getByRole('button', { name: pick }));

    const dialog = await openExport();
    await userEvent.click(dialog.getByRole('button', { name: EXPORT }));

    const period = {
      dateFrom: new Date(2026, 11, 1).toISOString(),
      dateTo: dateTo.toISOString(),
    };
    expect(listFilter()).toEqual({ usernames: [], ...period });
    // Compared as sent: JSON turns a Date into its ISO string.
    const [, exportBody] = apiv3Post.mock.calls[0];
    expect(JSON.parse(JSON.stringify(exportBody))).toEqual({ filters: period });
  });
});
