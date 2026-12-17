import { useEffect, useRef } from 'react';
import { ImageIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import {
  PromptInputAttachment,
  usePromptInputAttachments,
} from '~/components/ai-elements/prompt-input';
import { Button } from '~/components/ui/button';

export const BedrockImageInput = ({
  modelKey,
  disabled,
}: {
  modelKey?: string;
  disabled: boolean;
}) => {
  const { t } = useTranslation();
  const { files, clear, openFileDialog } = usePromptInputAttachments();
  const previous = useRef(modelKey);

  useEffect(() => {
    if (previous.current === modelKey) return;
    previous.current = modelKey;
    if (files.length) clear();
  }, [modelKey, clear, files.length]);

  if (modelKey == null) return null;
  const label = t('ai_sidebar.bedrock_add_image');
  return files.length > 0 ? (
    <PromptInputAttachment className="tw:shrink-0" data={files[0]} />
  ) : (
    <Button
      type="button"
      aria-label={label}
      title={label}
      variant="ghost"
      size="icon-sm"
      disabled={disabled}
      onClick={openFileDialog}
    >
      <ImageIcon className="tw:size-4" />
    </Button>
  );
};
