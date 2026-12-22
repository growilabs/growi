import { fireEvent, render, screen } from '@testing-library/react';
import { useForm } from 'react-hook-form';

import { AwsSettingMolecule } from './AwsSetting';
import { AzureSettingMolecule } from './AzureSetting';
import type { FileUploadFormValues } from './FileUploadSetting.types';
import { GcsSettingMolecule } from './GcsSetting';

const RELAY_ENV_KEY = 'FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE';
const CLOUD_NOTICE =
  'admin:app_setting.file_delivery_method_note_for_the_only_env_option_cloud';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));

type HarnessProps = {
  provider: 'aws' | 'gcs' | 'azure';
  storageLocked?: boolean;
  relayLocked?: boolean;
  isCloud?: boolean;
  relayMode?: boolean;
  onChange?: (value: boolean) => void;
};

const Harness = ({
  provider,
  storageLocked = false,
  relayLocked = false,
  isCloud = false,
  relayMode = false,
  onChange = () => {},
}: HarnessProps) => {
  const { register } = useForm<FileUploadFormValues>();
  if (provider === 'aws') {
    return (
      <AwsSettingMolecule
        register={register}
        awsUseOnlyEnvVars={storageLocked}
        relayModeUseOnlyEnvVars={relayLocked}
        s3ReferenceFileWithRelayMode={relayMode}
        onChangeS3ReferenceFileWithRelayMode={onChange}
        isCloud={isCloud}
      />
    );
  }
  if (provider === 'gcs') {
    return (
      <GcsSettingMolecule
        register={register}
        gcsUseOnlyEnvVars={storageLocked}
        relayModeUseOnlyEnvVars={relayLocked}
        gcsReferenceFileWithRelayMode={relayMode}
        onChangeGcsReferenceFileWithRelayMode={onChange}
        isCloud={isCloud}
      />
    );
  }
  return (
    <AzureSettingMolecule
      register={register}
      azureUseOnlyEnvVars={storageLocked}
      relayModeUseOnlyEnvVars={relayLocked}
      azureReferenceFileWithRelayMode={relayMode}
      onChangeAzureReferenceFileWithRelayMode={onChange}
      isCloud={isCloud}
    />
  );
};

const getConnectionInputs = (container: HTMLElement) =>
  container.querySelectorAll('input[name]:not([tabindex="-1"])');

const getDeliveryButtons = (container: HTMLElement) =>
  container.querySelectorAll<HTMLButtonElement>('.dropdown button');

describe.each([
  'aws',
  'gcs',
  'azure',
] as const)('%s storage settings', (provider) => {
  it('locks the delivery mode but keeps connection fields editable when only the relay mode is fixed', () => {
    const onChange = vi.fn();
    const { container } = render(
      <Harness provider={provider} relayLocked relayMode onChange={onChange} />,
    );

    const buttons = getDeliveryButtons(container);
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(onChange).not.toHaveBeenCalled();
    // the effective mode is still shown as the selected value
    expect(buttons[0]).toHaveTextContent(
      'admin:app_setting.file_delivery_method_relay',
    );

    const inputs = getConnectionInputs(container);
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) {
      expect(input).not.toHaveAttribute('readonly');
    }
  });

  it('keeps the delivery mode selectable but makes connection fields read-only when only the storage is fixed', () => {
    const onChange = vi.fn();
    const { container } = render(
      <Harness provider={provider} storageLocked onChange={onChange} />,
    );

    const buttons = getDeliveryButtons(container);
    expect(buttons).toHaveLength(3);
    for (const button of buttons) expect(button).toBeEnabled();
    const relay = container.querySelector<HTMLButtonElement>('.dropdown-item');
    expect(relay).not.toBeNull();
    if (relay) fireEvent.click(relay);
    expect(onChange).toHaveBeenCalledWith(true);

    const inputs = getConnectionInputs(container);
    expect(inputs.length).toBeGreaterThan(0);
    for (const input of inputs) {
      expect(input).toHaveAttribute('readonly');
    }
    expect(container.textContent).not.toContain(RELAY_ENV_KEY);
  });

  it('puts the storage note below the delivery mode, which it does not fix', () => {
    const { container } = render(<Harness provider={provider} storageLocked />);

    const note = screen.getByText(
      new RegExp(
        `${provider.toUpperCase()}_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS`,
      ),
    );
    const deliveryMode = getDeliveryButtons(container)[0];
    expect(
      deliveryMode.compareDocumentPosition(note) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('keeps everything editable when nothing is fixed', () => {
    const onChange = vi.fn();
    const { container } = render(
      <Harness provider={provider} onChange={onChange} />,
    );
    for (const button of getDeliveryButtons(container)) {
      expect(button).toBeEnabled();
    }
    for (const input of getConnectionInputs(container)) {
      expect(input).not.toHaveAttribute('readonly');
    }
    expect(container.textContent).not.toContain(RELAY_ENV_KEY);
    expect(screen.queryByText(CLOUD_NOTICE)).not.toBeInTheDocument();
  });

  it('names the relay environment variable outside GROWI.cloud when the relay mode is fixed', () => {
    const { container } = render(<Harness provider={provider} relayLocked />);
    expect(container.textContent).toContain(RELAY_ENV_KEY);
    expect(screen.queryByText(CLOUD_NOTICE)).not.toBeInTheDocument();
  });

  it('points to the GROWI.cloud admin panel without the environment variable name on GROWI.cloud', () => {
    const { container } = render(
      <Harness provider={provider} relayLocked isCloud />,
    );
    expect(screen.getByText(CLOUD_NOTICE)).toBeInTheDocument();
    expect(container.textContent).not.toContain(RELAY_ENV_KEY);
  });
});
