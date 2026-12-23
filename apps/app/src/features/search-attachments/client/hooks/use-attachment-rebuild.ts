import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'next-i18next';

import { apiv3Put } from '~/client/util/apiv3-client';
import { toastError, toastSuccess, toastWarning } from '~/client/util/toastr';
import { useAdminSocket } from '~/features/admin/states/socket-io';
import { SocketEventName } from '~/interfaces/websocket';

import {
  type AttachmentRebuildEvent,
  type AttachmentRebuildState,
  attachmentRebuildReducer,
  isAttachmentRebuildRunning,
} from '../utils/attachment-rebuild-state';

type ProgressPayload = { readonly count: number; readonly totalCount: number };
type FailedPayload = { readonly error: string };

/** @param rejection what apiv3Put rejects with: the `errors` array of the response body */
const isRebuildInProgress = (rejection: unknown): boolean =>
  Array.isArray(rejection) &&
  rejection.some(
    (error) =>
      typeof error === 'object' &&
      error != null &&
      'code' in error &&
      error.code === 'rebuild_in_progress',
  );

export const useAttachmentRebuild = (): {
  readonly state: AttachmentRebuildState;
  readonly isRunning: boolean;
  readonly start: (requestedMessage: string) => Promise<void>;
} => {
  const { t } = useTranslation('admin');
  const socket = useAdminSocket();

  const [state, setState] = useState<AttachmentRebuildState>({
    phase: 'idle',
  });
  // Socket events can arrive back to back before a re-render, so transitions
  // read the latest state from here rather than from the render closure.
  const stateRef = useRef(state);

  const dispatch = useCallback(
    (event: AttachmentRebuildEvent): AttachmentRebuildState => {
      const next = attachmentRebuildReducer(stateRef.current, event);
      stateRef.current = next;
      setState(next);
      return next;
    },
    [],
  );

  useEffect(() => {
    if (socket == null) return;

    const onPageFailed = () => {
      dispatch({ type: 'pageFailed' });
    };
    const onPageFinished = () => {
      dispatch({ type: 'pageFinished' });
    };
    const onAttachmentProgress = ({ count, totalCount }: ProgressPayload) => {
      dispatch({ type: 'attachmentProgress', count, totalCount });
    };
    const onAttachmentFinished = ({ count, totalCount }: ProgressPayload) => {
      dispatch({ type: 'attachmentFinished', count, totalCount });
    };
    const onAttachmentFailed = ({ error }: FailedPayload) => {
      const prev = stateRef.current;
      const next = dispatch({ type: 'attachmentFailed' });
      if (next !== prev && next.phase === 'failed' && next.notify) {
        toastError(
          t('admin:attachment_full_text_search.rebuild.failed_with_reason', {
            reason: error,
          }),
        );
      }
    };

    socket.on(SocketEventName.RebuildingFailed, onPageFailed);
    socket.on(SocketEventName.FinishAddPage, onPageFinished);
    socket.on(SocketEventName.AddAttachmentProgress, onAttachmentProgress);
    socket.on(SocketEventName.FinishAddAttachment, onAttachmentFinished);
    socket.on(SocketEventName.AttachmentRebuildingFailed, onAttachmentFailed);

    return () => {
      socket.off(SocketEventName.RebuildingFailed, onPageFailed);
      socket.off(SocketEventName.FinishAddPage, onPageFinished);
      socket.off(SocketEventName.AddAttachmentProgress, onAttachmentProgress);
      socket.off(SocketEventName.FinishAddAttachment, onAttachmentFinished);
      socket.off(
        SocketEventName.AttachmentRebuildingFailed,
        onAttachmentFailed,
      );
    };
  }, [socket, dispatch, t]);

  const start = useCallback(
    async (requestedMessage: string): Promise<void> => {
      const prev = stateRef.current;
      if (dispatch({ type: 'start' }) === prev) return;

      try {
        await apiv3Put('/search/indices', {
          operation: 'rebuild',
          includeAttachments: true,
        });
        dispatch({ type: 'accepted' });
        toastSuccess(requestedMessage);
      } catch (rejection) {
        if (isRebuildInProgress(rejection)) {
          dispatch({ type: 'conflict' });
          toastWarning(
            t('admin:attachment_full_text_search.rebuild.in_progress'),
          );
          return;
        }
        dispatch({ type: 'requestFailed' });
        toastError(
          t('admin:attachment_full_text_search.rebuild.request_failed'),
        );
      }
    },
    [dispatch, t],
  );

  return { state, isRunning: isAttachmentRebuildRunning(state), start };
};
