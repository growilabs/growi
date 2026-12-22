import { render } from '@testing-library/react';
import { useForm } from 'react-hook-form';

import { AwsSettingMolecule } from './AwsSetting';
import { AzureSettingMolecule } from './AzureSetting';
import type { FileUploadFormValues } from './FileUploadSetting.types';
import { GcsSettingMolecule } from './GcsSetting';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options == null ? key : `${key} ${JSON.stringify(options)}`,
  }),
}));

type HarnessProps = {
  provider: 'aws' | 'gcs' | 'azure';
  locked: boolean;
};

const Harness = ({ provider, locked }: HarnessProps) => {
  const { register } = useForm<FileUploadFormValues>();
  if (provider === 'aws') {
    return (
      <AwsSettingMolecule register={register} awsUseOnlyEnvVars={locked} />
    );
  }
  if (provider === 'gcs') {
    return (
      <GcsSettingMolecule
        register={register}
        gcsUseOnlyEnvVars={locked}
        isCloud={false}
      />
    );
  }
  return (
    <AzureSettingMolecule
      register={register}
      azureUseOnlyEnvVars={locked}
      isCloud={false}
    />
  );
};

describe.each([
  'aws',
  'gcs',
  'azure',
] as const)('%s connection settings', (provider) => {
  const setup = (locked: boolean) => {
    const { container } = render(
      <Harness provider={provider} locked={locked} />,
    );
    const inputs = container.querySelectorAll(
      'input[name]:not([tabindex="-1"])',
    );
    expect(inputs.length).toBeGreaterThan(0);
    return { container, inputs };
  };
  const envKey = `${provider.toUpperCase()}_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS`;

  it('are read-only and name the variable that fixes them when hosted', () => {
    const { container, inputs } = setup(true);

    for (const input of inputs) {
      expect(input).toHaveAttribute('readonly');
    }
    expect(container).toHaveTextContent(envKey);
  });

  it('are editable when owned', () => {
    const { container, inputs } = setup(false);

    for (const input of inputs) {
      expect(input).not.toHaveAttribute('readonly');
    }
    expect(container).not.toHaveTextContent(envKey);
  });
});
