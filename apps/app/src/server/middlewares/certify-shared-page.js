import { configManager } from '~/server/service/config-manager';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import { isShareLinkToDisabledUserPage } from './is-share-link-to-disabled-user-page';

const logger = loggerFactory('growi:middleware:certify-shared-page');

/** @param {import('~/server/crowi').default} crowi Crowi instance */
export const setup = (crowi) => {
  // Named function so the route-middleware snapshot tool can identify this
  // handler in the apiv3 auth chain.
  return async function certifySharedPage(req, res, next) {
    // Link sharing was globally turned off: an existing, unexpired ShareLink
    // document must not keep certifying requests (see
    // reject-link-sharing-disabled.ts for the same guard on the page-render path).
    if (configManager.getConfig('security:disableLinkSharing')) {
      return next();
    }

    // Accept both `pageId` (camelCase, used by /revisions, /page/info) and
    // `page_id` (snake_case, used by /comments.get) so this single shared
    // middleware can certify either route.
    const camelPageId = req.query.pageId || req.body.pageId || null;
    const snakePageId = req.query.page_id || null;

    // CRITICAL: reject ambiguous requests where BOTH id params are present but
    // disagree. The middleware verifies one id while the downstream handler may
    // fetch by the other; if they differ, that verify/fetch split is an IDOR
    // (e.g. a valid share link for page A + `page_id=B` would bypass access to
    // B). Legitimate callers send only one of the two, so refusing to certify
    // the ambiguous case is safe and closes the split on every route.
    if (
      camelPageId != null &&
      snakePageId != null &&
      String(camelPageId) !== String(snakePageId)
    ) {
      return next();
    }

    const pageId = camelPageId ?? snakePageId;
    const shareLinkId = req.query.shareLinkId || req.body.shareLinkId || null;
    if (pageId == null || shareLinkId == null) {
      return next();
    }

    const sharelink = await prisma.sharelinks.findFirst({
      // coerce to string: shareLinkId/pageId come straight from
      // req.query/req.body, and Express's default qs parser can turn a
      // bracketed query key into an object (e.g. `?shareLinkId[$ne]=1`),
      // which Prisma would otherwise accept as a filter operator
      where: {
        id: String(shareLinkId),
        relatedPageId: String(pageId),
      },
    });

    // check sharelink enabled
    if (sharelink == null || sharelink.isExpired()) {
      return next();
    }

    if (await isShareLinkToDisabledUserPage(sharelink.relatedPageId)) {
      return next();
    }

    logger.debug('shareLink id is', sharelink._id);

    req.isSharedPage = true;

    logger.debug('Confirmed target page id is a share page');

    next();
  };
};
