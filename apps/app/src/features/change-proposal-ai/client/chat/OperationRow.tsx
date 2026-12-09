import { type JSX, useState } from 'react';
import dynamic from 'next/dynamic';
import { useTranslation } from 'next-i18next';

import {
  OPERATION_REASON_LABEL_KEYS,
  OPERATION_STATUS_LABEL_KEYS,
  OPERATION_TYPE_LABEL_KEYS,
} from '~/features/change-proposal/client/shared';
import type {
  OperationReason,
  OperationStatus,
  OperationType,
} from '~/features/change-proposal/interfaces';

import type { OperationDiffOperation } from './OperationDiff';

// Loaded on first open so the diff library and its CSS stay out of the chat's initial bundle.
const OperationDiff = dynamic<{ operation: OperationDiffOperation }>(
  () => import('./OperationDiff').then((mod) => mod.OperationDiff),
  { ssr: false },
);

// Fits both a live operation (OperationView) and a held draft's operation, which has no status yet.
export type OperationRowOperation = OperationDiffOperation & {
  readonly type: OperationType;
  readonly status?: OperationStatus;
  readonly reason?: OperationReason;
  readonly fromPath?: string;
  readonly toPath?: string;
};

type Props = { readonly operation: OperationRowOperation };

const PathText = ({ value }: { readonly value: string }): JSX.Element => (
  <code className="text-break">{value}</code>
);

export const OperationRow = ({ operation }: Props): JSX.Element => {
  const { t } = useTranslation();
  const [isOpen, setIsOpen] = useState(false);
  const { type, status, reason, fromPath, toPath } = operation;

  const renderPaths = (): JSX.Element => {
    const sourcePath = fromPath ?? operation.page?.path;
    if (type === 'move' && (sourcePath != null || toPath != null)) {
      return (
        <span className="d-inline-flex flex-wrap align-items-center gap-1">
          {sourcePath != null && <PathText value={sourcePath} />}
          <span aria-hidden="true">→</span>
          {toPath != null && <PathText value={toPath} />}
        </span>
      );
    }
    const path = operation.page?.path ?? operation.path;
    if (path == null) {
      return <span>{t('change_proposal_viewer.operation.page_gone')}</span>;
    }
    return <PathText value={path} />;
  };

  const hasDetail = type === 'edit' || type === 'create';

  return (
    <div className="d-flex flex-column gap-1">
      <div className="d-flex flex-wrap align-items-center gap-2">
        <span className="badge bg-secondary">
          {t(OPERATION_TYPE_LABEL_KEYS[type])}
        </span>
        {renderPaths()}
        {status != null && (
          <span className="badge bg-light text-body border">
            {t(OPERATION_STATUS_LABEL_KEYS[status])}
          </span>
        )}
      </div>
      {reason != null && (
        <div className="small text-muted">
          {t(OPERATION_REASON_LABEL_KEYS[reason])}
        </div>
      )}
      {hasDetail && (
        <div>
          <button
            type="button"
            className="btn btn-sm btn-outline-neutral-secondary text-body"
            aria-expanded={isOpen}
            onClick={() => setIsOpen((prev) => !prev)}
          >
            {t(
              type === 'create'
                ? isOpen
                  ? 'change_proposal_chat.operation.hide_body'
                  : 'change_proposal_chat.operation.show_body'
                : isOpen
                  ? 'change_proposal_viewer.operation.hide_diff'
                  : 'change_proposal_viewer.operation.show_diff',
            )}
          </button>
          {isOpen && <OperationDiff operation={operation} />}
        </div>
      )}
    </div>
  );
};
