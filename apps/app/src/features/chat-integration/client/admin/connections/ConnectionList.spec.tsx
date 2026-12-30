// Proves the list's contract: disconnected connections come last with the
// original order kept inside each state, the empty state waits until both the
// list and the encryption-key status are known and then depends on the key,
// and the disconnect-reload callback reaches the cards.

import type { JSX } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { AdminRelationListItem } from '../types';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

// ConnectionCard has its own spec; here it only exposes what the list hands it.
vi.mock('./ConnectionCard', () => ({
  ConnectionCard: ({
    relation,
    onDisconnected,
  }: {
    relation: AdminRelationListItem;
    onDisconnected: () => void;
  }): JSX.Element => (
    <div data-testid="connection-card">
      <span>{relation.relationId}</span>
      <button type="button" onClick={onDisconnected}>
        {`disconnect-${relation.relationId}`}
      </button>
    </div>
  ),
}));

import { ConnectionList } from './ConnectionList';

const EMPTY_WITH_KEY = 'chat_integration.connections.empty';
const EMPTY_WITHOUT_KEY =
  'chat_integration.pairing_failure.key_encryption_unconfigured.title';

const relation = (
  relationId: string,
  state: AdminRelationListItem['state'],
): AdminRelationListItem => ({
  relationId,
  platform: 'slack',
  workspaceId: `T-${relationId}`,
  workspaceName: `Workspace ${relationId}`,
  label: null,
  state,
  createdAt: '2026-01-01T00:00:00.000Z',
  unpairedAt: state === 'unpaired' ? '2026-02-01T00:00:00.000Z' : null,
});

const renderedIds = (): string[] =>
  screen
    .getAllByTestId('connection-card')
    .map((card) => card.querySelector('span')?.textContent ?? '');

const emptyTexts = (): HTMLElement[] =>
  [EMPTY_WITH_KEY, EMPTY_WITHOUT_KEY].flatMap((key) =>
    screen.queryAllByText(key),
  );

describe('ConnectionList', () => {
  describe('ordering and layout', () => {
    it('renders disconnected connections last and keeps the order within each state', () => {
      render(
        <ConnectionList
          relations={[
            relation('u1', 'unpaired'),
            relation('a1', 'active'),
            relation('u2', 'unpaired'),
            relation('a2', 'active'),
          ]}
          encryptionConfigured
          onDisconnected={vi.fn()}
        />,
      );

      expect(renderedIds()).toEqual(['a1', 'a2', 'u1', 'u2']);
    });

    it('places two cards per row from the xl breakpoint and does not stretch a card to its neighbour height', () => {
      render(
        <ConnectionList
          relations={[relation('a1', 'active'), relation('a2', 'active')]}
          encryptionConfigured
          onDisconnected={vi.fn()}
        />,
      );

      const cards = screen.getAllByTestId('connection-card');
      const column = cards[0].parentElement;
      const row = column?.parentElement;
      expect(column).toHaveClass('col-12', 'col-xl-6');
      expect(row).toHaveClass('row', 'align-items-start');
    });

    it('does not show the empty state when connections exist', () => {
      render(
        <ConnectionList
          relations={[relation('a1', 'active')]}
          encryptionConfigured
          onDisconnected={vi.fn()}
        />,
      );

      expect(emptyTexts()).toHaveLength(0);
    });

    it('passes the disconnect-reload callback through to each card', async () => {
      const onDisconnected = vi.fn();
      render(
        <ConnectionList
          relations={[relation('a1', 'active'), relation('u1', 'unpaired')]}
          encryptionConfigured
          onDisconnected={onDisconnected}
        />,
      );

      await userEvent.click(
        screen.getByRole('button', { name: 'disconnect-a1' }),
      );
      await userEvent.click(
        screen.getByRole('button', { name: 'disconnect-u1' }),
      );

      expect(onDisconnected).toHaveBeenCalledTimes(2);
    });
  });

  describe('empty state', () => {
    it('invites the admin to add a connection when the key is configured and there are no connections', () => {
      render(
        <ConnectionList
          relations={[]}
          encryptionConfigured
          onDisconnected={vi.fn()}
        />,
      );

      expect(screen.getByText(EMPTY_WITH_KEY)).toBeInTheDocument();
      expect(screen.queryByText(EMPTY_WITHOUT_KEY)).not.toBeInTheDocument();
    });

    it('only says adding is impossible when the key is not configured, without steering towards adding', () => {
      render(
        <ConnectionList
          relations={[]}
          encryptionConfigured={false}
          onDisconnected={vi.fn()}
        />,
      );

      expect(screen.getByText(EMPTY_WITHOUT_KEY)).toBeInTheDocument();
      expect(screen.queryByText(EMPTY_WITH_KEY)).not.toBeInTheDocument();
    });

    it('shows no empty state while the list is still loading', () => {
      render(
        <ConnectionList
          relations={undefined}
          encryptionConfigured
          onDisconnected={vi.fn()}
        />,
      );

      expect(emptyTexts()).toHaveLength(0);
    });

    it('shows no empty state while the encryption-key status is unknown', () => {
      render(
        <ConnectionList
          relations={[]}
          encryptionConfigured={undefined}
          onDisconnected={vi.fn()}
        />,
      );

      expect(emptyTexts()).toHaveLength(0);
    });
  });
});
