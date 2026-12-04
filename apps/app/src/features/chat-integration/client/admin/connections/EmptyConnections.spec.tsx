import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { EmptyConnections } from './EmptyConnections';

describe('EmptyConnections', () => {
  it('invites the admin to add a connection when the key is configured', () => {
    render(<EmptyConnections encryptionConfigured />);

    expect(
      screen.getByText('chat_integration.connections.empty'),
    ).toBeInTheDocument();
  });

  it('only names the missing key as the reason when the key is not configured', () => {
    render(<EmptyConnections encryptionConfigured={false} />);

    expect(
      screen.getByText(
        'chat_integration.pairing_failure.key_encryption_unconfigured.title',
      ),
    ).toBeInTheDocument();
    expect(
      screen.queryByText('chat_integration.connections.empty'),
    ).not.toBeInTheDocument();
  });
});
