// The screen skeleton only: it wires the encryption status and the relation
// list to the warning, the add-connection entry point and the connection list.
// What each piece shows is proven in its own spec.

import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AdminRelationListItem, EncryptionStatus } from './types';

const mocks = vi.hoisted(() => ({
  fetchEncryptionStatus: vi.fn(),
  fetchRelations: vi.fn(),
  fetchCapabilities: vi.fn(),
  fetchConnectionStatus: vi.fn(),
  unpairRelation: vi.fn(),
  apiv3Get: vi.fn(),
  apiv3Post: vi.fn(),
}));

const pending = (): Promise<never> => new Promise(() => {});

vi.mock('./api', () => ({
  fetchEncryptionStatus: mocks.fetchEncryptionStatus,
  fetchRelations: mocks.fetchRelations,
  fetchCapabilitiesFor: () => mocks.fetchCapabilities,
  fetchConnectionStatusFor: () => mocks.fetchConnectionStatus,
  fetchSettingsFor: () => pending,
  fetchChannelList: () => pending,
  saveSettingsFor: vi.fn(),
  deleteNotificationDestination: vi.fn(),
  unpairRelationFor: mocks.unpairRelation,
}));

// PairingForm posts and NotificationDestinationsSection reads through apiv3 directly.
vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: mocks.apiv3Get,
  apiv3Post: mocks.apiv3Post,
  apiv3Delete: vi.fn(),
}));

vi.mock('~/client/util/toastr', () => ({
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('~/states/global', () => ({
  useSiteUrl: () => 'https://growi.example.test',
  useAppTitle: () => 'Team Wiki',
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { AdminChatIntegration } from './AdminChatIntegration';

const ADD_BUTTON = 'chat_integration.pairing.add_button';
const HEADING = 'chat_integration.pairing.heading';
const EMPTY = 'chat_integration.connections.empty';
const EMPTY_KEY_MISSING =
  'chat_integration.pairing_failure.key_encryption_unconfigured.title';
const TOGGLE = 'chat_integration.card.settings_toggle';
const DISCONNECT = 'chat_integration.disconnect.confirm';
const WARNING = 'grw-chat-integration-encryption-warning';
const CARD = 'grw-chat-integration-relation-row';

const CONFIGURED: EncryptionStatus = { configured: true };
const UNCONFIGURED: EncryptionStatus = { configured: false, reason: 'unset' };

const ACTIVE: AdminRelationListItem = {
  relationId: 'rel1',
  platform: 'slack',
  workspaceId: 'T001',
  workspaceName: 'Acme Workspace',
  label: null,
  state: 'active',
  createdAt: '2026-01-01T00:00:00.000Z',
  unpairedAt: null,
};

const stub = ({
  encryption,
  relations,
}: {
  encryption: () => Promise<EncryptionStatus>;
  relations: () => Promise<AdminRelationListItem[]>;
}) => {
  mocks.fetchEncryptionStatus.mockImplementation(encryption);
  mocks.fetchRelations.mockImplementation(relations);
};

const renderScreen = () =>
  render(
    <SWRConfig
      value={{
        provider: () => new Map(),
        dedupingInterval: 0,
        shouldRetryOnError: false,
      }}
    >
      <AdminChatIntegration />
    </SWRConfig>,
  );

const relationListReads = (): number => mocks.fetchRelations.mock.calls.length;

describe('AdminChatIntegration', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.fetchCapabilities.mockImplementation(pending);
    mocks.fetchConnectionStatus.mockImplementation(pending);
    mocks.apiv3Get.mockImplementation(pending);
  });

  describe('when the encryption key is not usable', () => {
    it('shows the warning above the connections heading, disables adding, and keeps listing existing connections', async () => {
      stub({
        encryption: async () => UNCONFIGURED,
        relations: async () => [ACTIVE],
      });

      renderScreen();

      const warning = await screen.findByTestId(WARNING);
      const heading = screen.getByRole('heading', { name: HEADING });
      expect(
        warning.compareDocumentPosition(heading) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: ADD_BUTTON })).toBeDisabled();
      expect(await screen.findByTestId(CARD)).toHaveTextContent(
        'Acme Workspace',
      );
    });

    it('passes the reason from the status endpoint to the warning', async () => {
      stub({
        encryption: async () => ({ configured: false, reason: 'invalid-key' }),
        relations: async () => [],
      });

      renderScreen();

      expect(await screen.findByTestId(WARNING)).toHaveTextContent(
        'chat_integration.encryption_warning.reason_invalid_key',
      );
    });

    it('says only that the key is missing when there are no connections', async () => {
      stub({
        encryption: async () => UNCONFIGURED,
        relations: async () => [],
      });

      renderScreen();

      expect(await screen.findByText(EMPTY_KEY_MISSING)).toBeInTheDocument();
      expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();
    });
  });

  it('shows no warning and enables adding while the key is usable', async () => {
    stub({ encryption: async () => CONFIGURED, relations: async () => [] });

    renderScreen();

    await waitFor(() => {
      expect(screen.getByRole('button', { name: ADD_BUTTON })).toBeEnabled();
    });
    expect(screen.getByTestId('grw-chat-integration-admin')).toBeTruthy();
    expect(screen.queryByTestId(WARNING)).not.toBeInTheDocument();
  });

  it('invites adding a connection when the key is usable and there are none', async () => {
    stub({ encryption: async () => CONFIGURED, relations: async () => [] });

    renderScreen();

    expect(await screen.findByText(EMPTY)).toBeInTheDocument();
  });

  describe('while loading', () => {
    it('shows no empty state and no card while the relation list is loading', async () => {
      stub({ encryption: async () => CONFIGURED, relations: pending });

      renderScreen();

      await waitFor(() => {
        expect(screen.getByRole('button', { name: ADD_BUTTON })).toBeEnabled();
      });
      expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();
      expect(screen.queryByText(EMPTY_KEY_MISSING)).not.toBeInTheDocument();
      expect(screen.queryByTestId(CARD)).not.toBeInTheDocument();
    });

    it('shows no empty state while the encryption status is still loading', async () => {
      stub({ encryption: pending, relations: async () => [] });

      renderScreen();

      await waitFor(() => expect(relationListReads()).toBe(1));
      // Let the resolved relation list render before asserting its absence.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(screen.queryByText(EMPTY)).not.toBeInTheDocument();
      expect(screen.queryByText(EMPTY_KEY_MISSING)).not.toBeInTheDocument();
    });
  });

  it('re-reads the relation list after a successful pairing', async () => {
    stub({ encryption: async () => CONFIGURED, relations: async () => [] });
    mocks.apiv3Post.mockResolvedValue({
      data: { status: 'paired', relationId: 'rel-new' },
    });
    const user = userEvent.setup();

    renderScreen();

    const addButton = screen.getByRole('button', { name: ADD_BUTTON });
    await waitFor(() => expect(addButton).toBeEnabled());
    await user.click(addButton);
    await user.type(
      await screen.findByLabelText(
        'chat_integration.pairing.registration_code.label',
      ),
      'the-code',
    );
    await user.type(
      screen.getByLabelText('chat_integration.pairing.proxy_uri.label'),
      'https://proxy.example.test',
    );
    const readsBefore = relationListReads();
    await user.click(
      screen.getByRole('button', { name: 'chat_integration.pairing.submit' }),
    );

    await waitFor(() => {
      expect(relationListReads()).toBeGreaterThan(readsBefore);
    });
  });

  it('re-reads the relation list after a confirmed disconnect', async () => {
    stub({
      encryption: async () => CONFIGURED,
      relations: async () => [ACTIVE],
    });
    mocks.unpairRelation.mockResolvedValue(undefined);
    const user = userEvent.setup();

    renderScreen();

    const card = await screen.findByTestId(CARD);
    await user.click(within(card).getByRole('button', { name: TOGGLE }));
    await user.click(within(card).getByRole('button', { name: DISCONNECT }));
    const readsBefore = relationListReads();
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: DISCONNECT }));

    await waitFor(() => {
      expect(mocks.unpairRelation).toHaveBeenCalledWith('rel1');
      expect(relationListReads()).toBeGreaterThan(readsBefore);
    });
  });
});
