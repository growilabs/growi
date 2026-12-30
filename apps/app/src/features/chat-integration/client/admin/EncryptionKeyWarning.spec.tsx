// Proves what the warning says for each way the encryption key can be
// unusable, and that it stays out of the way otherwise.

import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));

import { EncryptionKeyWarning } from './EncryptionKeyWarning';

const KEY = 'chat_integration.encryption_warning';
const KEY_ENV = 'CHAT_INTEGRATION_KEY_ENCRYPTION_KEY';
const GENERATION_ENV = 'CHAT_INTEGRATION_KEY_ENCRYPTION_KEY_GENERATION';
const withName = (key: string, name: string): string =>
  `${key} ${JSON.stringify({ name })}`;

describe('EncryptionKeyWarning', () => {
  it('says chat integration is not available when the key is unset, naming the variable and how to generate a key', () => {
    render(
      <EncryptionKeyWarning status={{ configured: false, reason: 'unset' }} />,
    );

    const warning = screen.getByRole('alert');
    expect(screen.getByRole('heading')).toHaveTextContent(`${KEY}.title`);
    expect(warning).toHaveTextContent(`${KEY}.description`);
    expect(warning).toHaveTextContent(withName(`${KEY}.reason_unset`, KEY_ENV));
    expect(warning).toHaveTextContent(`${KEY}.generate_hint`);
    expect(warning).toHaveTextContent('openssl rand -base64 32');
    expect(warning).toHaveTextContent(`${KEY}.restart`);
  });

  it('tells a malformed key apart from an unset one', () => {
    render(
      <EncryptionKeyWarning
        status={{ configured: false, reason: 'invalid-key' }}
      />,
    );

    const warning = screen.getByRole('alert');
    expect(warning).toHaveTextContent(
      withName(`${KEY}.reason_invalid_key`, KEY_ENV),
    );
    expect(warning).not.toHaveTextContent(`${KEY}.reason_unset`);
    expect(warning).toHaveTextContent('openssl rand -base64 32');
  });

  it('names the generation variable when only the generation is invalid, without a key-generation hint', () => {
    render(
      <EncryptionKeyWarning
        status={{ configured: false, reason: 'invalid-generation' }}
      />,
    );

    const warning = screen.getByRole('alert');
    expect(warning).toHaveTextContent(
      withName(`${KEY}.reason_invalid_generation`, GENERATION_ENV),
    );
    expect(warning).not.toHaveTextContent('openssl rand -base64 32');
  });

  it('treats an unusable key without a stated reason like an unset one', () => {
    render(<EncryptionKeyWarning status={{ configured: false }} />);

    expect(screen.getByRole('alert')).toHaveTextContent(
      withName(`${KEY}.reason_unset`, KEY_ENV),
    );
  });

  it('shows nothing while the key is usable', () => {
    render(<EncryptionKeyWarning status={{ configured: true }} />);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows nothing before the status has loaded, so a configured screen never flashes it', () => {
    render(<EncryptionKeyWarning status={undefined} />);

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
