import { useCallback } from 'react';
import type { IUserHasId } from '@growi/core/dist/interfaces';
import { useSetAtom } from 'jotai/react';

import {
  remoteRevisionIdAtom,
  remoteRevisionLastUpdatedAtAtom,
  remoteRevisionLastUpdateUserAtom,
} from './internal-atoms';

export type RemoteRevisionData = {
  remoteRevisionId: string;
  remoteRevisionLastUpdateUser?: IUserHasId;
  remoteRevisionLastUpdatedAt: Date;
};

type SetRemoteLatestPageData = (pageData: RemoteRevisionData) => void;

/**
 * Set remote data all at once. The body is not stored; the conflict modal fetches
 * it by id (see s2c-message.ts for why the body stays off the broadcast).
 */
export const useSetRemoteLatestPageData = (): SetRemoteLatestPageData => {
  const setRemoteRevisionId = useSetAtom(remoteRevisionIdAtom);
  const setRemoteRevisionLastUpdateUser = useSetAtom(
    remoteRevisionLastUpdateUserAtom,
  );
  const setRemoteRevisionLastUpdatedAt = useSetAtom(
    remoteRevisionLastUpdatedAtAtom,
  );

  return useCallback(
    (remoteRevisionData: RemoteRevisionData) => {
      setRemoteRevisionId(remoteRevisionData.remoteRevisionId);
      setRemoteRevisionLastUpdateUser(
        remoteRevisionData.remoteRevisionLastUpdateUser,
      );
      setRemoteRevisionLastUpdatedAt(
        remoteRevisionData.remoteRevisionLastUpdatedAt,
      );
    },
    [
      setRemoteRevisionId,
      setRemoteRevisionLastUpdateUser,
      setRemoteRevisionLastUpdatedAt,
    ],
  );
};
