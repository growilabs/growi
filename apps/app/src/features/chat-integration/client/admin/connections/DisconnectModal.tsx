import { type JSX, useCallback, useState } from 'react';
import { isErrorV3 } from '@growi/core/dist/models';
import { useTranslation } from 'next-i18next';
import { Modal, ModalBody, ModalFooter, ModalHeader } from 'reactstrap';

import { toastSuccess } from '~/client/util/toastr';

import { UNPAIRED_RETENTION_DAYS } from '../../../unpaired-retention';
import { unpairRelationFor } from '../api';
import { InlineMarkupText } from '../InlineMarkupText';

const KEY = 'chat_integration.disconnect';

/** The code of the first `ErrorV3` an `apiv3` call threw, if any. */
const firstErrorCode = (errors: unknown): string | undefined => {
  const first: unknown = Array.isArray(errors) ? errors[0] : undefined;
  return isErrorV3(first) ? first.code : undefined;
};

export interface DisconnectModalProps {
  readonly isOpen: boolean;
  readonly relationId: string;
  /** The connection's display name, shown in the title. */
  readonly name: string;
  readonly onClose: () => void;
  /** Called after a successful disconnect, so the caller can reload the list. */
  readonly onDisconnected: () => void;
}

/** Confirmation for disconnecting a connection; nothing is sent until the confirm button is pressed. */
export const DisconnectModal = ({
  isOpen,
  relationId,
  name,
  onClose,
  onDisconnected,
}: DisconnectModalProps): JSX.Element => {
  const { t } = useTranslation('admin');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [failure, setFailure] = useState<{
    readonly code: string | undefined;
  } | null>(null);

  const handleClose = useCallback(() => {
    if (!isSubmitting) {
      onClose();
    }
  }, [isSubmitting, onClose]);

  const handleClosed = useCallback(() => setFailure(null), []);

  const handleConfirm = useCallback(async () => {
    setFailure(null);
    setIsSubmitting(true);
    try {
      await unpairRelationFor(relationId);
    } catch (err) {
      setFailure({ code: firstErrorCode(err) });
      setIsSubmitting(false);
      return;
    }
    setIsSubmitting(false);
    toastSuccess(t(`${KEY}.success`));
    onClose();
    onDisconnected();
  }, [onClose, onDisconnected, relationId, t]);

  return (
    <Modal
      isOpen={isOpen}
      toggle={handleClose}
      onClosed={handleClosed}
      backdrop={isSubmitting ? 'static' : true}
      keyboard={!isSubmitting}
    >
      <ModalHeader toggle={isSubmitting ? undefined : handleClose}>
        <span className="text-danger">{t(`${KEY}.title`, { name })}</span>
      </ModalHeader>
      <ModalBody>
        {failure != null && (
          <div className="alert alert-danger" role="alert">
            {failure.code === 'relation-not-found'
              ? t(`${KEY}.failure.relation_not_found`)
              : t(`${KEY}.failure.generic`)}
          </div>
        )}
        <h3 className="h6 fw-bold">{t(`${KEY}.deleted.heading`)}</h3>
        <p>{t(`${KEY}.deleted.body`)}</p>
        <h3 className="h6 fw-bold">{t(`${KEY}.remain.heading`)}</h3>
        <p>{t(`${KEY}.remain.body`, { days: UNPAIRED_RETENTION_DAYS })}</p>
        <div className="alert alert-danger mb-0">
          <div className="d-flex align-items-center mb-1">
            <span
              className="material-symbols-outlined fs-4 me-2"
              aria-hidden="true"
            >
              warning
            </span>
            <h3 className="h6 fw-bold mb-0">{t(`${KEY}.notes.heading`)}</h3>
          </div>
          <p className="mb-0">
            <InlineMarkupText text={t(`${KEY}.notes.body`)} />
          </p>
        </div>
      </ModalBody>
      <ModalFooter>
        <button
          type="button"
          className="btn btn-outline-secondary"
          onClick={handleClose}
          disabled={isSubmitting}
        >
          {t(`${KEY}.cancel`)}
        </button>
        <button
          type="button"
          className="btn btn-danger"
          onClick={handleConfirm}
          disabled={isSubmitting}
        >
          {t(`${KEY}.confirm`)}
        </button>
      </ModalFooter>
    </Modal>
  );
};
