import { type JSX, useId, useRef } from 'react';
import { useTranslation } from 'next-i18next';
import { Modal, ModalBody, ModalFooter, ModalHeader } from 'reactstrap';

import { BusyButton } from '../BusyButton';

import styles from './ConfirmOperationsModal.module.scss';

type ConfirmTarget = {
  readonly key: string;
  // Absent when the page no longer exists.
  readonly path?: string;
};

type ConfirmOperationsModalProps = {
  readonly isOpen: boolean;
  readonly title: string;
  readonly description: string;
  readonly targets: readonly ConfirmTarget[];
  readonly confirmLabel: string;
  readonly confirmKind: 'danger' | 'primary';
  readonly isSending: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
};

export const ConfirmOperationsModal = ({
  isOpen,
  title,
  description,
  targets,
  confirmLabel,
  confirmKind,
  isSending,
  onCancel,
  onConfirm,
}: ConfirmOperationsModalProps): JSX.Element => {
  const { t } = useTranslation();
  const titleId = useId();
  const cancelButtonRef = useRef<HTMLButtonElement>(null);

  // Header x, backdrop and Esc all go through reactstrap's toggle.
  const cancel = (): void => {
    if (!isSending) {
      onCancel();
    }
  };

  // The button can still be pressed while the dialog fades out.
  const confirm = (): void => {
    if (isOpen) {
      onConfirm();
    }
  };

  return (
    <Modal
      labelledBy={titleId}
      isOpen={isOpen}
      toggle={cancel}
      autoFocus={false}
      onOpened={() => cancelButtonRef.current?.focus()}
    >
      <ModalHeader toggle={cancel}>
        <span id={titleId}>{title}</span>
      </ModalHeader>
      <ModalBody>
        <p>{description}</p>
        <ul className={styles['confirm-list']}>
          {targets.map((target) => (
            <li key={target.key}>
              {target.path != null ? (
                <code className={styles['confirm-path']}>{target.path}</code>
              ) : (
                <span className="text-body-secondary fst-italic">
                  {t('change_proposal_viewer.operation.page_gone')}
                </span>
              )}
            </li>
          ))}
        </ul>
      </ModalBody>
      <ModalFooter>
        {/* Focus starts on the safe choice of this confirmation. */}
        <BusyButton
          ref={cancelButtonRef}
          className="btn-outline-secondary"
          isBusy={isSending}
          onClick={cancel}
        >
          {t('Cancel')}
        </BusyButton>
        <BusyButton
          className={`btn-${confirmKind}`}
          isBusy={isSending}
          onClick={confirm}
        >
          {isSending && (
            <span
              className="spinner-border spinner-border-sm me-2"
              aria-hidden="true"
            />
          )}
          {confirmLabel}
        </BusyButton>
      </ModalFooter>
    </Modal>
  );
};
