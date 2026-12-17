import { type JSX, useId } from 'react';
import { useTranslation } from 'next-i18next';
import { useFormContext } from 'react-hook-form';
import { FormGroup, Input, Label } from 'reactstrap';

import type { AiSettingsFormValues } from './ai-settings-form-values';
import { registerToInputProps } from './register-to-input-props';

export const BEDROCK_MODEL_EXAMPLES = [
  'runtime/invoke/us.anthropic.claude-haiku-4-5-20251001-v1:0',
  'runtime/converse/us.amazon.nova-lite-v1:0',
  'runtime/chat/openai.gpt-oss-20b-1:0',
  'runtime/responses/us.openai.gpt-5.4',
  'runtime/messages/us.anthropic.claude-haiku-4-5-20251001-v1:0',
  'mantle/chat/openai.gpt-oss-20b',
  'mantle/responses/openai.gpt-oss-20b',
  'mantle/messages/anthropic.claude-haiku-4-5',
];

export const BedrockConnection = ({
  disabled,
}: {
  disabled: boolean;
}): JSX.Element => {
  const { t } = useTranslation('admin');
  const { register } = useFormContext<AiSettingsFormValues>();
  const region = useId();
  const iam = useId();
  return (
    <>
      <FormGroup className="mb-3">
        <Label for={region} className="fw-bold mb-1">
          {t('ai_settings.bedrock_region')}
        </Label>
        <Input
          id={region}
          disabled={disabled}
          placeholder="us-east-1"
          autoComplete="off"
          {...registerToInputProps(
            register('providers.bedrock.bedrockSettings.region'),
          )}
        />
      </FormGroup>
      <FormGroup switch className="mb-3">
        <Input
          type="switch"
          role="switch"
          id={iam}
          disabled={disabled}
          {...registerToInputProps(
            register('providers.bedrock.bedrockSettings.useIam'),
          )}
        />
        <Label htmlFor={iam} className="ms-2">
          {t('ai_settings.bedrock_use_iam')}
        </Label>
        <p className="form-text text-muted">
          {t('ai_settings.bedrock_iam_help')}
        </p>
      </FormGroup>
      <p className="form-text text-muted">
        {t('ai_settings.bedrock_models_help')}{' '}
        <code>{BEDROCK_MODEL_EXAMPLES[1]}</code>
      </p>
    </>
  );
};
