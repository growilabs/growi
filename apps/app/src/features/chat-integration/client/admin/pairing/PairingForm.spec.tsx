// Contract of the pairing form: hints and initial values on the four inputs,
// and a failure alert that survives edits but not the next submit.

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiv3Post: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  globalState: {
    siteUrl: undefined as string | undefined,
    appTitle: '',
  },
}));

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Post: mocks.apiv3Post,
}));

vi.mock('~/client/util/toastr', () => ({
  toastError: mocks.toastError,
  toastSuccess: mocks.toastSuccess,
}));

vi.mock('~/states/global', () => ({
  useSiteUrl: () => mocks.globalState.siteUrl,
  useAppTitle: () => mocks.globalState.appTitle,
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { PairingForm } from './PairingForm';

const KEY = 'chat_integration.pairing';
const FAILURE_KEY = 'chat_integration.pairing_failure';

const field = (name: string): HTMLElement =>
  screen.getByLabelText(`${KEY}.${name}.label`);

const renderForm = () => {
  const onPaired = vi.fn();
  const onCancel = vi.fn();
  render(
    <PairingForm
      encryptionConfigured
      onPaired={onPaired}
      onCancel={onCancel}
    />,
  );
  return { onPaired, onCancel };
};

const submit = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: `${KEY}.submit` }));
};

describe('PairingForm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.globalState.siteUrl = 'https://growi.example.test';
    mocks.globalState.appTitle = 'Team Wiki';
  });

  describe('hints and initial values', () => {
    it('puts an example inside every input and a supplementary description under it', () => {
      renderForm();

      for (const name of [
        'registration_code',
        'proxy_uri',
        'growi_uri',
        'growi_label',
      ]) {
        const input = field(name);
        expect(input).toHaveAttribute('placeholder');
        expect(input.getAttribute('placeholder')).not.toBe('');
        expect(input).toHaveAccessibleDescription(`${KEY}.${name}.hint`);
      }
    });

    it('starts with the site URL and the app name, and lets the administrator edit them', async () => {
      const user = userEvent.setup();
      renderForm();

      expect(field('growi_uri')).toHaveValue('https://growi.example.test');
      expect(field('growi_label')).toHaveValue('Team Wiki');

      await user.type(field('growi_label'), ' Extra');
      expect(field('growi_label')).toHaveValue('Team Wiki Extra');
    });

    it('leaves the GROWI URL empty and shows an example when the site URL is not set', () => {
      mocks.globalState.siteUrl = undefined;
      renderForm();

      expect(field('growi_uri')).toHaveValue('');
      expect(field('growi_uri')).toHaveAttribute(
        'placeholder',
        'https://wiki.example.com',
      );
    });
  });

  describe('submitting', () => {
    const fillRequired = async (user: ReturnType<typeof userEvent.setup>) => {
      await user.type(field('registration_code'), 'the-code');
      await user.type(field('proxy_uri'), 'https://proxy.example.test');
    };

    it('sends the four values, including the initial ones, and reports success without a failure alert', async () => {
      mocks.apiv3Post.mockResolvedValue({
        data: { status: 'paired', relationId: 'relation-new' },
      });
      const user = userEvent.setup();
      const { onPaired } = renderForm();

      await fillRequired(user);
      await submit(user);

      await waitFor(() => {
        expect(mocks.apiv3Post).toHaveBeenCalledWith(
          '/chat-integration/admin/pairing',
          {
            registrationCode: 'the-code',
            proxyUri: 'https://proxy.example.test',
            growiUri: 'https://growi.example.test',
            growiLabel: 'Team Wiki',
          },
        );
      });
      expect(mocks.toastSuccess).toHaveBeenCalledWith(`${KEY}.success`);
      expect(onPaired).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });

    it('shows the failure title and its steps in an alert for a non-paired outcome, without a toast', async () => {
      mocks.apiv3Post.mockResolvedValue({ data: { status: 'code-expired' } });
      const user = userEvent.setup();
      const { onPaired } = renderForm();

      await fillRequired(user);
      await submit(user);

      const alert = await screen.findByRole('alert');
      expect(
        within(alert).getByText(`${FAILURE_KEY}.code_expired.title`),
      ).toBeInTheDocument();
      expect(within(alert).getByRole('listitem')).toHaveTextContent(
        `${FAILURE_KEY}.code_expired.step_reissue`,
      );
      expect(mocks.toastError).not.toHaveBeenCalled();
      expect(mocks.toastSuccess).not.toHaveBeenCalled();
      expect(onPaired).not.toHaveBeenCalled();
    });

    it('never shows the detail the proxy returned', async () => {
      mocks.apiv3Post.mockResolvedValue({
        data: { status: 'already-paired', detail: 'proxy-detail-secret' },
      });
      const user = userEvent.setup();
      renderForm();

      await fillRequired(user);
      await submit(user);

      const alert = await screen.findByRole('alert');
      expect(alert).not.toHaveTextContent('proxy-detail-secret');
    });

    it('shows a generic try-again message in the same place when the request itself fails', async () => {
      mocks.apiv3Post.mockRejectedValue(new Error('network down'));
      const user = userEvent.setup();
      renderForm();

      await fillRequired(user);
      await submit(user);

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(`${KEY}.generic_failure`);
      expect(alert).not.toHaveTextContent('network down');
      expect(mocks.toastError).not.toHaveBeenCalled();
    });

    it('disables the submit button and shows the in-flight label while the request is pending, so a second click cannot submit again', async () => {
      let resolvePending: (value: unknown) => void = () => {};
      mocks.apiv3Post.mockReturnValueOnce(
        new Promise((resolve) => {
          resolvePending = resolve;
        }),
      );
      const user = userEvent.setup();
      renderForm();

      await fillRequired(user);
      await submit(user);

      const inFlight = screen.getByRole('button', {
        name: `${KEY}.submitting`,
      });
      expect(inFlight).toBeDisabled();
      expect(
        screen.queryByRole('button', { name: `${KEY}.submit` }),
      ).not.toBeInTheDocument();

      await user.click(inFlight);
      expect(mocks.apiv3Post).toHaveBeenCalledTimes(1);

      resolvePending({ data: { status: 'code-expired' } });
      await screen.findByRole('alert');
      expect(
        screen.getByRole('button', { name: `${KEY}.submit` }),
      ).toBeEnabled();
    });

    it('keeps the alert while the administrator edits inputs and clears it when the next submit starts', async () => {
      mocks.apiv3Post.mockResolvedValueOnce({
        data: { status: 'code-expired' },
      });
      const user = userEvent.setup();
      renderForm();

      await fillRequired(user);
      await submit(user);
      await screen.findByRole('alert');

      await user.type(field('registration_code'), '2');
      expect(screen.getByRole('alert')).toBeInTheDocument();

      let resolveSecond: (value: unknown) => void = () => {};
      mocks.apiv3Post.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSecond = resolve;
        }),
      );
      await submit(user);

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();

      resolveSecond({ data: { status: 'code-expired' } });
      expect(await screen.findByRole('alert')).toBeInTheDocument();
    });
  });
});
