import { type JSX, useCallback } from 'react';
import { useTranslation } from 'next-i18next';

import { toastError, toastSuccess } from '~/client/util/toastr';

import { useAttachmentReextract } from '../../hooks/use-attachment-reextract';
import type { ReextractResult } from '../../utils/reextract-result';

type ReextractButtonProps = { readonly attachmentId: string };

export const ReextractButton = (props: ReextractButtonProps): JSX.Element => {
  const { attachmentId } = props;
  const { t } = useTranslation();
  const { trigger, isMutating } = useAttachmentReextract();

  const notify = useCallback(
    (result: ReextractResult) => {
      if (!result.ok) {
        toastError(t(`attachment_reextract.error.${result.code}`));
      } else if (result.kind === 'success') {
        toastSuccess(t('attachment_reextract.success'));
      } else {
        // `success` is narrowed out so that no `outcome.success` key is looked up.
        toastError(t(`attachment_reextract.outcome.${result.kind}`));
      }
    },
    [t],
  );

  const onClick = useCallback(async () => {
    notify(await trigger(attachmentId));
  }, [attachmentId, notify, trigger]);

  return (
    <button
      type="button"
      className="btn btn-link p-0 d-inline-flex align-items-center"
      title={t('attachment_reextract.button_title')}
      disabled={isMutating}
      onClick={onClick}
    >
      {/* The icon keeps its box while hidden so the row's other buttons do not move. */}
      <span className="position-relative d-inline-flex align-items-center justify-content-center">
        <span
          className={`material-symbols-outlined ${isMutating ? 'invisible' : ''}`}
          aria-hidden="true"
        >
          refresh
        </span>
        {isMutating && (
          <span
            className="spinner-border spinner-border-sm position-absolute"
            aria-hidden="true"
          />
        )}
      </span>
      <span className="visually-hidden">
        {isMutating
          ? t('attachment_reextract.processing')
          : t('attachment_reextract.button')}
      </span>
    </button>
  );
};
