// The collapse body: one connection's channel permissions, its notification
// destinations, and the disconnect action, which only asks the card to open
// the confirmation (nothing is disconnected from here).

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../permissions/ChannelPermissionsSection', () => ({
  ChannelPermissionsSection: ({ relationId }: { relationId: string }) => (
    <div data-testid="permissions-section">{relationId}</div>
  ),
}));

vi.mock('../NotificationDestinationsSection', () => ({
  NotificationDestinationsSection: ({ relationId }: { relationId: string }) => (
    <div data-testid="destinations-section">{relationId}</div>
  ),
}));

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { ConnectionDetails } from './ConnectionDetails';

const DISCONNECT = 'chat_integration.disconnect.confirm';

describe('ConnectionDetails', () => {
  it('shows the permissions and destinations of this connection', () => {
    render(
      <ConnectionDetails relationId="rel1" onDisconnectRequested={vi.fn()} />,
    );

    expect(screen.getByTestId('permissions-section').textContent).toBe('rel1');
    expect(screen.getByTestId('destinations-section').textContent).toBe('rel1');
  });

  it('asks for the disconnect confirmation when the disconnect button is pressed', async () => {
    const onDisconnectRequested = vi.fn();
    render(
      <ConnectionDetails
        relationId="rel1"
        onDisconnectRequested={onDisconnectRequested}
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: DISCONNECT }));

    expect(onDisconnectRequested).toHaveBeenCalledTimes(1);
  });
});
