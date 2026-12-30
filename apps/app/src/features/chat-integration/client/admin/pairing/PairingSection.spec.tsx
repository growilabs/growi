// Proves the pairing entry point: a button opens the pairing form in a
// modal, a successful pairing closes it and tells the screen to re-read its
// list, and a failed one leaves the modal open with its alert; closing the
// modal drops the alert.

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  apiv3Post: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
}));

vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Post: mocks.apiv3Post,
}));

vi.mock('~/client/util/toastr', () => ({
  toastError: mocks.toastError,
  toastSuccess: mocks.toastSuccess,
}));

vi.mock('~/states/global', () => ({
  useSiteUrl: () => 'https://growi.example.test',
  useAppTitle: () => 'Team Wiki',
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { PairingSection } from './PairingSection';

const KEY = 'chat_integration.pairing';

const openButton = () =>
  screen.getByRole('button', { name: `${KEY}.add_button` });
const codeInput = () =>
  screen.queryByLabelText(`${KEY}.registration_code.label`);

const renderSection = ({
  encryptionConfigured = true,
}: {
  encryptionConfigured?: boolean;
} = {}) => {
  const onPaired = vi.fn();
  render(
    <PairingSection
      encryptionConfigured={encryptionConfigured}
      onPaired={onPaired}
    />,
  );
  return { onPaired };
};

const fillRequired = async (
  user: ReturnType<typeof userEvent.setup>,
): Promise<void> => {
  await user.type(
    await screen.findByLabelText(`${KEY}.registration_code.label`),
    'the-code',
  );
  await user.type(
    screen.getByLabelText(`${KEY}.proxy_uri.label`),
    'https://proxy.example.test',
  );
};

const submit = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: `${KEY}.submit` }));
};

describe('PairingSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps the pairing form out of the page until the add-connection button is pressed', async () => {
    const user = userEvent.setup();
    renderSection();

    expect(codeInput()).not.toBeInTheDocument();

    await user.click(openButton());

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(codeInput()).toBeInTheDocument();
  });

  it('disables the add-connection button while the encryption key is unusable', () => {
    renderSection({ encryptionConfigured: false });

    expect(openButton()).toBeDisabled();
    expect(codeInput()).not.toBeInTheDocument();
  });

  it('closes the modal, reports the pairing and tells the administrator in plain words when paired', async () => {
    mocks.apiv3Post.mockResolvedValue({
      data: { status: 'paired', relationId: 'relation-new' },
    });
    const user = userEvent.setup();
    const { onPaired } = renderSection();

    await user.click(openButton());
    await fillRequired(user);
    await submit(user);

    await waitFor(() => {
      expect(mocks.toastSuccess).toHaveBeenCalledWith(`${KEY}.success`);
    });
    expect(onPaired).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('shows the failure in an alert inside the modal and keeps the modal open and the typed values for a non-paired outcome', async () => {
    mocks.apiv3Post.mockResolvedValue({ data: { status: 'code-expired' } });
    const user = userEvent.setup();
    const { onPaired } = renderSection();

    await user.click(openButton());
    await fillRequired(user);
    await submit(user);

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(mocks.toastSuccess).not.toHaveBeenCalled();
    expect(onPaired).not.toHaveBeenCalled();
    expect(codeInput()).toHaveValue('the-code');
  });

  it('shows the generic try-again message inside the modal when the request itself fails', async () => {
    mocks.apiv3Post.mockRejectedValue(new Error('network down'));
    const user = userEvent.setup();
    renderSection();

    await user.click(openButton());
    await fillRequired(user);
    await submit(user);

    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      `${KEY}.generic_failure`,
    );
  });

  it('drops the failure alert when the modal is closed and opened again', async () => {
    mocks.apiv3Post.mockResolvedValue({ data: { status: 'code-expired' } });
    const user = userEvent.setup();
    renderSection();

    await user.click(openButton());
    await fillRequired(user);
    await submit(user);
    await screen.findByRole('alert');

    await user.click(screen.getByRole('button', { name: `${KEY}.cancel` }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    await user.click(openButton());

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('closes the modal without calling the pairing endpoint when cancelled', async () => {
    const user = userEvent.setup();
    renderSection();

    await user.click(openButton());
    await user.click(
      await screen.findByRole('button', { name: `${KEY}.cancel` }),
    );

    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(mocks.apiv3Post).not.toHaveBeenCalled();
  });
});
