import assert from 'node:assert';
import type { IPage, IUser } from '@growi/core/dist/interfaces';
import { isPopulated } from '@growi/core/dist/interfaces';
import {
  type IUserSerializedSecurely,
  serializeUserSecurely,
} from '@growi/core/dist/models/serializers';

import { serializePageSecurely } from '../serializers/page-serializer';

/**
 * Server-to-client message VO
 */
export class S2cMessagePageUpdated {
  pageId: string;

  revisionId: string;

  revisionUpdateAt: Date;

  revisionOrigin: string | undefined;

  remoteLastUpdateUser?: IUserSerializedSecurely<IUser>;

  lastUpdateUsername?: string;

  // NOTE: the revision body is deliberately NOT carried here. It is private page
  // content and this VO is broadcast over socket.io / relayed between nodes;
  // clients fetch the body on demand through the ACL-gated GET /revisions/:id.
  constructor(page: IPage, user?: IUser) {
    const serializedPage = serializePageSecurely(page);

    const { _id, revision, updatedAt } = serializedPage;

    assert(page.revision != null && isPopulated(page.revision));

    this.pageId = _id;
    this.revisionId = revision;
    this.revisionUpdateAt = updatedAt;
    this.revisionOrigin = page.revision.origin;

    if (user != null) {
      this.remoteLastUpdateUser = serializeUserSecurely(user);
      // TODO remove lastUpdateUsername and refactor parts that lastUpdateUsername is used
      this.lastUpdateUsername = user.name;
    }
  }
}
