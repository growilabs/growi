import { type JSX, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'next-i18next';

import { useIsGuestUser, useIsReadOnlyUser } from '~/states/context';

import type { ChangeProposalView, OperationView } from '../../../../interfaces';
import { selectRevertibleOperations } from '../../domain';
import { revertOperations } from '../../stores/proposal-actions';
import { StatePanel } from '../StatePanel';
import { SymbolIcon } from '../SymbolIcon';
import { ConfirmOperationsModal } from './ConfirmOperationsModal';
import type { RevertRun, RevertTarget } from './RevertResultList';

import styles from './RevertActions.module.scss';

type RevertAllButtonProps = {
  readonly proposal: ChangeProposalView;
  readonly onReverted: (run: RevertRun) => void;
};

// Same path rule as OperationItem; a move is reverted from where it moved to.
const toRevertTarget = (operation: OperationView): RevertTarget => ({
  key: operation.key,
  path:
    operation.type === 'move'
      ? operation.toPath
      : (operation.page?.path ?? operation.path),
});

export const RevertAllButton = ({
  proposal,
  onReverted,
}: RevertAllButtonProps): JSX.Element | null => {
  const { t } = useTranslation();
  const isGuestUser = useIsGuestUser();
  const isReadOnlyUser = useIsReadOnlyUser();
  const revertibleOperations = useMemo(
    () => selectRevertibleOperations(proposal.operations),
    [proposal.operations],
  );

  // Non-null while the confirmation is open: the operations shown when the button was pressed.
  const [confirmTargets, setConfirmTargets] = useState<
    readonly RevertTarget[] | null
  >(null);
  const [isSending, setIsSending] = useState(false);
  // A second click can arrive before the re-render that disables the button.
  const isSendingRef = useRef(false);
  const [hasFailed, setHasFailed] = useState(false);

  if (isGuestUser || isReadOnlyUser || revertibleOperations.length === 0) {
    return null;
  }

  const open = (): void => {
    setHasFailed(false);
    setConfirmTargets(revertibleOperations.map(toRevertTarget));
  };

  const close = (): void => {
    setConfirmTargets(null);
  };

  const confirm = async (): Promise<void> => {
    if (confirmTargets == null || isSendingRef.current) {
      return;
    }
    isSendingRef.current = true;
    setIsSending(true);
    const targets = confirmTargets;
    const sentKeys = targets.map((target) => target.key);
    try {
      const actionResult = await revertOperations(proposal.id, sentKeys);
      if (actionResult.type === 'done') {
        onReverted({ result: actionResult.result, targets, sentKeys });
      } else {
        setHasFailed(true);
      }
    } finally {
      isSendingRef.current = false;
      setIsSending(false);
      setConfirmTargets(null);
    }
  };

  // A fragment so the button and its error sit directly in the parent's action row.
  return (
    <>
      <button
        type="button"
        className={`btn btn-outline-danger ${styles['action-button']}`}
        disabled={isSending}
        onClick={open}
      >
        <SymbolIcon name="undo" className={styles['action-icon']} />
        {t('change_proposal_viewer.revert_all.button')}
      </button>
      {hasFailed && (
        <StatePanel icon="error" variant="error">
          {t('change_proposal_viewer.revert_all.error')}
        </StatePanel>
      )}
      <ConfirmOperationsModal
        isOpen={confirmTargets != null}
        title={t('change_proposal_viewer.revert_all.confirm_title')}
        description={t('change_proposal_viewer.revert_all.confirm_description')}
        targets={confirmTargets ?? []}
        confirmLabel={t('change_proposal_viewer.revert_all.confirm_submit')}
        confirmKind="danger"
        isSending={isSending}
        onCancel={close}
        onConfirm={confirm}
      />
    </>
  );
};
