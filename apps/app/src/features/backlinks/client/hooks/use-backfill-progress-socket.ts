import { useEffect } from 'react';
import type { KeyedMutator } from 'swr';

import { useAdminSocket } from '~/features/admin/states/socket-io';
import { SocketEventName } from '~/interfaces/websocket';

import {
  BacklinksBackfillJobStatus,
  type BacklinksBackfillProgressData,
  type BacklinksBackfillState,
} from '../../interfaces/page-link-backfill';
import { foldBackfillProgress } from '../utils/fold-backfill-progress';

/**
 * Folds each progress event into the cached job state at once. The event that ends a run is
 * followed by a read of the state, for the page counts the event does not carry; a checkpoint's
 * event reads nothing, so the walk is not made to share its I/O with a GET (and its not-included
 * count) at every checkpoint.
 */
export const useBackfillProgressSocket = (
  mutate: KeyedMutator<BacklinksBackfillState>,
): void => {
  const socket = useAdminSocket();

  useEffect(() => {
    if (socket == null) return;

    const onProgress = (data: BacklinksBackfillProgressData) => {
      void mutate(
        (current) =>
          current == null ? current : foldBackfillProgress(current, data),
        { revalidate: data.status !== BacklinksBackfillJobStatus.RUNNING },
      );
    };

    socket.on(SocketEventName.BacklinksBackfillProgress, onProgress);
    return () => {
      socket.off(SocketEventName.BacklinksBackfillProgress, onProgress);
    };
  }, [socket, mutate]);
};
