import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { IUser } from '@growi/core';
import { GlobalCodeMirrorEditorKey } from '@growi/editor';
import { CodeMirrorEditorDiff } from '@growi/editor/dist/client/components/diff/CodeMirrorEditorDiff';
import { MergeViewer } from '@growi/editor/dist/client/components/diff/MergeViewer';
import { useCodeMirrorEditorIsolated } from '@growi/editor/dist/client/stores/codemirror-editor';
import { LoadingSpinner, UserPicture } from '@growi/ui/dist/components';
import { format } from 'date-fns/format';
import { useTranslation } from 'next-i18next';
import { Modal, ModalBody, ModalFooter, ModalHeader } from 'reactstrap';

import { useCurrentUser } from '~/states/global';
import {
  useCurrentPageData,
  useRemoteRevisionId,
  useRemoteRevisionLastUpdatedAt,
  useRemoteRevisionLastUpdateUser,
} from '~/states/page';
import { useIsEditorWaitingForFirstSync } from '~/states/ui/editor';
import {
  useConflictDiffModalActions,
  useConflictDiffModalStatus,
} from '~/states/ui/modal/conflict-diff';
import { useSWRxPageRevision } from '~/stores/page';

import styles from './ConflictDiffModal.module.scss';

type IRevisionOnConflict = {
  revisionBody: string;
  createdAt: Date;
  user: IUser;
};

type ILatestRevisionOnConflict = Omit<IRevisionOnConflict, 'user'> & {
  revisionId: string;
  // a revision can lack its author
  user?: IUser;
};

type FetchFailureNoticeProps = {
  isRetrying: boolean;
  onRetry: () => void;
};

const FetchFailureNotice = ({
  isRetrying,
  onRetry,
}: FetchFailureNoticeProps): React.JSX.Element => {
  const { t } = useTranslation();

  return (
    <div
      className="alert alert-warning d-flex align-items-center justify-content-between w-100"
      role="alert"
    >
      <span>
        {t('toaster.fetch_failed', {
          target: t('modal_resolve_conflict.latest_version'),
          ns: 'commons',
        })}
      </span>
      <button
        type="button"
        className="btn btn-sm btn-outline-secondary ms-3"
        onClick={onRetry}
        disabled={isRetrying}
      >
        {t('Retry')}
      </button>
    </div>
  );
};

/**
 * ConflictDiffModalSubstance - Presentation component (heavy logic, rendered only when isOpen)
 */
type ConflictDiffModalSubstanceProps = {
  request: IRevisionOnConflict;
  latest: ILatestRevisionOnConflict;
  // true while a newer version than `latest` exists but is not on screen yet
  isLatestOutdated: boolean;
  fetchFailureNotice: React.ReactNode;
  isModalExpanded: boolean;
  setIsModalExpanded: React.Dispatch<React.SetStateAction<boolean>>;
};

const formatedDate = (date: Date): string => {
  return format(date, 'yyyy/MM/dd HH:mm:ss');
};

const ConflictDiffModalSubstance = (
  props: ConflictDiffModalSubstanceProps,
): React.JSX.Element => {
  const {
    request,
    latest,
    isLatestOutdated,
    fetchFailureNotice,
    isModalExpanded,
    setIsModalExpanded,
  } = props;

  const [resolvedRevision, setResolvedRevision] = useState<string>('');
  const [isRevisionselected, setIsRevisionSelected] = useState<boolean>(false);
  const [revisionSelectedToggler, setRevisionSelectedToggler] =
    useState<boolean>(false);

  // The latest version the user has been looking at while merging. A change
  // while the modal is open has to be acknowledged before saving.
  const [confirmedRevisionId, setConfirmedRevisionId] = useState(
    latest.revisionId,
  );
  const isLatestUnconfirmed = confirmedRevisionId !== latest.revisionId;

  // The editor would refuse the resolved body
  const isEditorWaitingForFirstSync = useIsEditorWaitingForFirstSync();

  const { t } = useTranslation();
  const conflictDiffModalStatus = useConflictDiffModalStatus();
  const { close: closeConflictDiffModal } = useConflictDiffModalActions();
  const { data: codeMirrorEditor } = useCodeMirrorEditorIsolated(
    GlobalCodeMirrorEditorKey.DIFF,
  );

  // Memoize formatted dates
  const requestFormattedDate = useMemo(
    () => formatedDate(request.createdAt),
    [request.createdAt],
  );
  const latestFormattedDate = useMemo(
    () => formatedDate(latest.createdAt),
    [latest.createdAt],
  );

  const selectRevisionHandler = useCallback(
    (selectedRevision: string) => {
      setResolvedRevision(selectedRevision);
      setRevisionSelectedToggler((prev) => !prev);

      if (!isRevisionselected) {
        setIsRevisionSelected(true);
      }
    },
    [isRevisionselected],
  );

  const resolveConflictHandler = useCallback(async () => {
    const newBody = codeMirrorEditor?.getDocString();
    if (newBody == null) {
      return;
    }

    await conflictDiffModalStatus?.onResolve?.(newBody);
  }, [codeMirrorEditor, conflictDiffModalStatus]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: ignore
  useEffect(() => {
    codeMirrorEditor?.initDoc(resolvedRevision);
    // Enable selecting the same revision after editing by including revisionSelectedToggler in the dependency array of useEffect
  }, [codeMirrorEditor, resolvedRevision, revisionSelectedToggler]);

  const headerButtons = useMemo(
    () => (
      <div className="d-flex align-items-center ms-auto">
        <button
          type="button"
          className="btn"
          onClick={() => setIsModalExpanded((prev) => !prev)}
        >
          <span className="material-symbols-outlined">
            {isModalExpanded ? 'close_fullscreen' : 'open_in_full'}
          </span>
        </button>
        <button
          type="button"
          className="btn"
          onClick={closeConflictDiffModal}
          aria-label="Close"
        >
          <span className="material-symbols-outlined">close</span>
        </button>
      </div>
    ),
    [closeConflictDiffModal, isModalExpanded, setIsModalExpanded],
  );

  return (
    <>
      <ModalHeader
        tag="h4"
        className="d-flex align-items-center"
        close={headerButtons}
      >
        <span className="material-symbols-outlined me-1">error</span>
        {t('modal_resolve_conflict.resolve_conflict')}
      </ModalHeader>

      <ModalBody className="mx-4 my-1">
        <div className="row">
          <div className="col-12 text-center mt-2 mb-4">
            <h3 className="fw-bold text-muted">
              {t('modal_resolve_conflict.resolve_conflict_message')}
            </h3>
          </div>

          <div className="col-6">
            <h4 className="fw-bold my-2 text-muted">
              {t('modal_resolve_conflict.requested_revision')}
            </h4>
            <div className="d-flex align-items-center my-3">
              <div>
                <UserPicture user={request.user} size="lg" noLink noTooltip />
              </div>
              <div className="ms-3 text-muted">
                <p className="my-0">updated by {request.user.username}</p>
                <p className="my-0">{requestFormattedDate}</p>
              </div>
            </div>
          </div>

          <div className="col-6">
            <h4 className="fw-bold my-2 text-muted">
              {t('modal_resolve_conflict.latest_revision')}
            </h4>
            <div className="d-flex align-items-center my-3">
              <div>
                <UserPicture user={latest.user} size="lg" noLink noTooltip />
              </div>
              <div className="ms-3 text-muted">
                {latest.user != null && (
                  <p className="my-0">updated by {latest.user.username}</p>
                )}
                <p className="my-0">{latestFormattedDate}</p>
              </div>
            </div>
          </div>

          <MergeViewer
            leftBody={request.revisionBody}
            rightBody={latest.revisionBody}
          />

          <div className="col-6">
            <div className="text-center my-4">
              <button
                type="button"
                className="btn btn-outline-primary"
                onClick={() => {
                  selectRevisionHandler(request.revisionBody);
                }}
              >
                <span className="material-symbols-outlined me-1">
                  arrow_circle_down
                </span>
                {t('modal_resolve_conflict.select_revision', {
                  revision: 'mine',
                })}
              </button>
            </div>
          </div>

          <div className="col-6">
            <div className="text-center my-4">
              <button
                type="button"
                className="btn btn-outline-primary"
                onClick={() => {
                  selectRevisionHandler(latest.revisionBody);
                }}
              >
                <span className="material-symbols-outlined me-1">
                  arrow_circle_down
                </span>
                {t('modal_resolve_conflict.select_revision', {
                  revision: 'theirs',
                })}
              </button>
            </div>
          </div>

          <div className="col-12">
            <div className="border border-dark">
              <h4 className="fw-bold my-2 mx-2 text-muted">
                {t('modal_resolve_conflict.selected_editable_revision')}
              </h4>
              <CodeMirrorEditorDiff />
            </div>
          </div>
        </div>
      </ModalBody>

      <ModalFooter>
        {isLatestUnconfirmed && (
          <div
            className="alert alert-warning d-flex align-items-center justify-content-between w-100"
            role="alert"
          >
            <span>{t('modal_resolve_conflict.latest_version_updated')}</span>
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary ms-3"
              onClick={() => setConfirmedRevisionId(latest.revisionId)}
            >
              {t('modal_resolve_conflict.latest_version_checked')}
            </button>
          </div>
        )}
        {fetchFailureNotice}
        <button
          type="button"
          className="btn btn-outline-secondary"
          onClick={closeConflictDiffModal}
        >
          {t('Cancel')}
        </button>
        <button
          type="button"
          className="btn btn-primary ms-3"
          onClick={resolveConflictHandler}
          disabled={
            !isRevisionselected ||
            isLatestOutdated ||
            isLatestUnconfirmed ||
            isEditorWaitingForFirstSync
          }
        >
          {t('modal_resolve_conflict.resolve_and_save')}
        </button>
      </ModalFooter>
    </>
  );
};

/**
 * ConflictDiffModal - Container component (lightweight, always rendered)
 */
export const ConflictDiffModal = (): React.JSX.Element => {
  const { t } = useTranslation();
  const currentUser = useCurrentUser();
  const currentPage = useCurrentPageData();
  const conflictDiffModalStatus = useConflictDiffModalStatus();
  const { close: closeConflictDiffModal } = useConflictDiffModalActions();

  const isOpened = conflictDiffModalStatus?.isOpened ?? false;

  // Metadata arrives over the socket; the body is fetched by id here (see
  // s2c-message.ts for why the body is not broadcast).
  const remoteRevisionId = useRemoteRevisionId();
  const remoteRevisionLastUpdateUser = useRemoteRevisionLastUpdateUser();
  const remoteRevisionLastUpdatedAt = useRemoteRevisionLastUpdatedAt();

  const {
    data: remoteRevision,
    error: remoteRevisionError,
    isValidating: isFetchingRemoteRevision,
    mutate: mutateRemoteRevision,
  } = useSWRxPageRevision(
    isOpened ? currentPage?._id : null,
    isOpened ? remoteRevisionId : null,
  );
  const remoteRevisionBody = remoteRevision?.body;

  const pageId = currentPage?._id;
  const fetchedLatest = useMemo(
    () =>
      pageId != null && remoteRevisionId != null && remoteRevisionBody != null
        ? {
            pageId,
            revision: {
              revisionId: remoteRevisionId,
              revisionBody: remoteRevisionBody,
              createdAt: new Date(remoteRevisionLastUpdatedAt ?? Date.now()),
              user: remoteRevisionLastUpdateUser,
            },
          }
        : null,
    [
      pageId,
      remoteRevisionId,
      remoteRevisionBody,
      remoteRevisionLastUpdateUser,
      remoteRevisionLastUpdatedAt,
    ],
  );

  // A further update changes the revision id while the modal is open. Keep the
  // previous version on screen until the new one arrives: unmounting the
  // substance would discard the user's merge.
  const [lastShown, setLastShown] = useState<typeof fetchedLatest>(null);
  useEffect(() => {
    if (!isOpened) {
      setLastShown(null);
    } else if (fetchedLatest != null) {
      setLastShown(fetchedLatest);
    }
  }, [isOpened, fetchedLatest]);

  const candidate = fetchedLatest ?? lastShown;
  const latest: ILatestRevisionOnConflict | null =
    isOpened && candidate != null && candidate.pageId === pageId
      ? candidate.revision
      : null;

  const [isModalExpanded, setIsModalExpanded] = useState(false);

  // Check if all required data is available
  const isDataReady =
    isOpened && currentUser != null && currentPage != null && latest != null;

  // While the first fetch is in flight (nothing to show, no error yet), spin.
  const isLoading = isOpened && remoteRevisionError == null && !isDataReady;

  // A failed fetch (e.g. access revoked mid-edit, or a network error) keeps the
  // modal open: the user's edit exists only here when it was made from the view
  // screen.
  const fetchFailureNotice =
    remoteRevisionError != null ? (
      <FetchFailureNotice
        isRetrying={isFetchingRemoteRevision}
        onRetry={() => mutateRemoteRevision()}
      />
    ) : null;

  // Prepare data for Substance
  const currentTime: Date = new Date();
  const request: IRevisionOnConflict | null = isDataReady
    ? {
        revisionBody: conflictDiffModalStatus.requestRevisionBody ?? '',
        createdAt: currentTime,
        user: currentUser,
      }
    : null;

  return (
    <Modal
      isOpen={isOpened}
      className={`${styles['conflict-diff-modal']} ${isModalExpanded ? ' grw-modal-expanded' : ''}`}
      size="xl"
    >
      {isDataReady && request != null && latest != null && (
        <ConflictDiffModalSubstance
          request={request}
          latest={latest}
          isLatestOutdated={latest.revisionId !== remoteRevisionId}
          fetchFailureNotice={fetchFailureNotice}
          isModalExpanded={isModalExpanded}
          setIsModalExpanded={setIsModalExpanded}
        />
      )}
      {isOpened && !isDataReady && (
        <>
          <ModalBody className="text-center py-5">
            {isLoading ? (
              <LoadingSpinner className="mx-auto text-muted fs-2" />
            ) : (
              fetchFailureNotice
            )}
          </ModalBody>
          <ModalFooter>
            {/* Keep the modal dismissable even if the body fetch stalls. */}
            <button
              type="button"
              className="btn btn-outline-secondary"
              onClick={closeConflictDiffModal}
            >
              {t('Cancel')}
            </button>
          </ModalFooter>
        </>
      )}
    </Modal>
  );
};
