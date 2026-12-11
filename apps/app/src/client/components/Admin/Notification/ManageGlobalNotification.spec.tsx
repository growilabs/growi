import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';

import { NotifyType } from '~/client/interfaces/global-notification';
import { apiv3Post } from '~/client/util/apiv3-client';

import ManageGlobalNotification from './ManageGlobalNotification';

vi.mock('next/router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('jotai', () => ({
  useAtomValue: () => true,
}));

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Post: vi.fn(),
}));

vi.mock('~/client/util/toastr', () => ({
  toastError: vi.fn(),
}));

vi.mock('~/states/server-configurations', () => ({
  isMailerSetupAtom: {},
}));

vi.mock('~/stores/global-notification', () => ({
  useSWRxGlobalNotification: () => ({}),
}));

describe('ManageGlobalNotification recipients', () => {
  it('uses identical radio wrappers for Email and Slack', () => {
    render(<ManageGlobalNotification />);

    const email = screen.getByRole('radio', { name: 'Email' });
    const slack = screen.getByRole('radio', { name: 'Slack' });
    expect(email.closest('.form-check')?.className).toBe('form-check');
    expect(slack.closest('.form-check')?.className).toBe('form-check');
  });

  it('gives the radio group the Notify to name', () => {
    render(<ManageGlobalNotification />);

    const group = screen.getByRole('group', {
      name: 'notification_settings.notify_to',
    });
    expect(within(group).getAllByRole('radio')).toHaveLength(2);
  });

  it('still switches recipients and submits the selected type', async () => {
    render(<ManageGlobalNotification />);

    expect(screen.getByPlaceholderText('Email')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Slack' }));
    const slackInput = screen.getByPlaceholderText('Slack Channel');
    expect(screen.queryByPlaceholderText('Email')).toBeNull();
    fireEvent.change(slackInput, { target: { value: 'wiki-updates' } });
    fireEvent.click(screen.getByRole('button', { name: 'commons:Update' }));

    await waitFor(() => {
      expect(apiv3Post).toHaveBeenCalledWith(
        '/notification-setting/global-notification',
        expect.objectContaining({
          notifyType: NotifyType.SLACK,
          slackChannels: 'wiki-updates',
        }),
      );
    });

    fireEvent.click(screen.getByRole('radio', { name: 'Email' }));
    expect(screen.getByPlaceholderText('Email')).toBeTruthy();
    expect(screen.queryByPlaceholderText('Slack Channel')).toBeNull();
  });
});
