import { type JSX, useMemo, useState } from 'react';
import { useTranslation } from 'next-i18next';

import { useIsGuestUser, useIsReadOnlyUser } from '~/states/context';

import type { ChangeProposalView, OperationView } from '../../../../interfaces';
import { selectRevertibleOperations } from '../../domain';
import type { RevertAll, RevertTarget } from '../../stores/use-revert-all';
import { StatePanel } from '../StatePanel';
import { SymbolIcon } from '../SymbolIcon';
import { ConfirmOperationsModal } from './ConfirmOperationsModal';

import styles from './RevertActions.module.scss';

type RevertAllButtonProps = {
  readonly proposal: ChangeProposalView;
  readonly revertAll: RevertAll;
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
  revertAll,
}: RevertAllButtonProps): JSX.Element | null => {
  const { t } = useTranslation();
  const isGuestUser = useIsGuestUser();
  const isReadOnlyUser = useIsReadOnlyUser();
  const revertibleOperations = useMemo(
    () => selectRevertibleOperations(proposal.operations),
    [proposal.operations],
  );

  const { isSending, failure, revert, clearFailure } = revertAll;
  // The operations shown when the button was pressed. They stay while the
  // dialog fades out, so whether it is open is kept apart.
  const [targets, setTargets] = useState<readonly RevertTarget[]>([]);
  const [isConfirming, setIsConfirming] = useState(false);

  if (isGuestUser || isReadOnlyUser || revertibleOperations.length === 0) {
    return null;
  }

  const open = (): void => {
    clearFailure();
    setTargets(revertibleOperations.map(toRevertTarget));
    setIsConfirming(true);
  };

  const close = (): void => {
    setIsConfirming(false);
  };

  const confirm = async (): Promise<void> => {
    // The button can still be pressed while the dialog fades out.
    if (!isConfirming) {
      return;
    }
    await revert(targets);
    close();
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
      {failure != null && (
        <StatePanel icon="error" variant="error">
          {t(
            failure === 'no-response'
              ? 'change_proposal_viewer.revert_all.no_response'
              : 'change_proposal_viewer.revert_all.error',
          )}
        </StatePanel>
      )}
      <ConfirmOperationsModal
        isOpen={isConfirming}
        title={t('change_proposal_viewer.revert_all.confirm_title')}
        description={t('change_proposal_viewer.revert_all.confirm_description')}
        targets={targets}
        confirmLabel={t('change_proposal_viewer.revert_all.confirm_submit')}
        confirmKind="danger"
        isSending={isSending}
        onCancel={close}
        onConfirm={confirm}
      />
    </>
  );
};
