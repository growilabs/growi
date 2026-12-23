import { fireEvent, render, screen } from '@testing-library/react';

import { FileDeliveryMethodField } from './FileDeliveryMethodField';

const RELAY = 'admin:app_setting.file_delivery_method_relay';
const REDIRECT = 'admin:app_setting.file_delivery_method_redirect';
const LOCK_ENV_KEY = 'FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE';
const CLOUD_NOTICE =
  'admin:app_setting.file_delivery_method_note_for_the_only_env_option_cloud';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));

const setup = (
  props: Partial<Parameters<typeof FileDeliveryMethodField>[0]> = {},
) => {
  const onChange = vi.fn();
  const { container } = render(
    <FileDeliveryMethodField
      isRelayMode={false}
      onChange={onChange}
      isFixedByEnvVar={false}
      isCloud={false}
      {...props}
    />,
  );
  const [toggle, relay, redirect] = screen.getAllByRole('button');
  return { container, onChange, toggle, relay, redirect };
};

describe('FileDeliveryMethodField', () => {
  it.each([
    [true, RELAY],
    [false, REDIRECT],
  ])('shows the current method (relay: %s)', (isRelayMode, label) => {
    expect(setup({ isRelayMode }).toggle).toHaveTextContent(label);
  });

  it('reports the chosen method', () => {
    const { onChange, relay, redirect } = setup();

    fireEvent.click(relay);
    fireEvent.click(redirect);

    expect(onChange.mock.calls).toEqual([[true], [false]]);
  });

  it('cannot be changed while fixed, and still shows the current method', () => {
    const { onChange, toggle, relay, redirect } = setup({
      isRelayMode: true,
      isFixedByEnvVar: true,
    });

    for (const button of [toggle, relay, redirect]) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(onChange).not.toHaveBeenCalled();
    expect(toggle).toHaveTextContent(RELAY);
  });

  it('names the environment variable that fixes it outside GROWI.cloud', () => {
    const { container } = setup({ isFixedByEnvVar: true });

    expect(container).toHaveTextContent(LOCK_ENV_KEY);
    expect(container).not.toHaveTextContent(CLOUD_NOTICE);
  });

  it('points to the GROWI.cloud admin panel instead on GROWI.cloud', () => {
    const { container } = setup({ isFixedByEnvVar: true, isCloud: true });

    expect(container).toHaveTextContent(CLOUD_NOTICE);
    expect(container).not.toHaveTextContent(LOCK_ENV_KEY);
  });

  it.each([
    true,
    false,
  ])('shows no notice while not fixed (GROWI.cloud: %s)', (isCloud) => {
    const { container } = setup({ isCloud });

    expect(container).not.toHaveTextContent(LOCK_ENV_KEY);
    expect(container).not.toHaveTextContent(CLOUD_NOTICE);
  });
});
