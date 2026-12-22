import { render, screen } from '@testing-library/react';

import { RelayModeFixedNotice } from './RelayModeFixedNotice';

const RELAY_ENV_KEY = 'FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));

describe('RelayModeFixedNotice', () => {
  it('renders nothing when the relay mode is not fixed', () => {
    const { container } = render(
      <RelayModeFixedNotice show={false} isCloud={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('names the environment variable outside GROWI.cloud', () => {
    render(<RelayModeFixedNotice show isCloud={false} />);
    expect(screen.getByText(new RegExp(RELAY_ENV_KEY))).toBeInTheDocument();
  });

  it('points to the GROWI.cloud admin panel without naming the environment variable on GROWI.cloud', () => {
    const { container } = render(<RelayModeFixedNotice show isCloud />);
    expect(
      screen.getByText(
        'admin:app_setting.file_delivery_method_note_for_the_only_env_option_cloud',
      ),
    ).toBeInTheDocument();
    expect(container.textContent).not.toContain(RELAY_ENV_KEY);
  });
});
