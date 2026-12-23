import type { GetServerSidePropsContext, GetServerSidePropsResult } from 'next';
import type { IPage, IPageHasId } from '@growi/core';
import { isIPageNotFoundInfo } from '@growi/core/dist/interfaces';
import type { model } from 'mongoose';

import type { CrowiRequest } from '~/interfaces/crowi-request';
import type { PageModel } from '~/server/models/page';
import { findPageAndMetaDataByViewer } from '~/server/service/page/find-page-and-meta-data-by-viewer';
import { prisma } from '~/utils/prisma';

import type { ShareLinkPageStatesProps } from './types';

let mongooseModel: typeof model;
let Page: PageModel;

const createNotFoundProps = (
  isForbidden: boolean,
): GetServerSidePropsResult<ShareLinkPageStatesProps> => ({
  props: {
    isNotFound: true,
    pageWithMeta: {
      data: null,
      meta: {
        isNotFound: true,
        isForbidden,
      },
    },
    isExpired: undefined,
    shareLink: undefined,
  },
});

const notFoundProps = createNotFoundProps(false);
const forbiddenProps = createNotFoundProps(true);

export const getPageDataForInitial = async (
  context: GetServerSidePropsContext,
): Promise<GetServerSidePropsResult<ShareLinkPageStatesProps>> => {
  const req = context.req as CrowiRequest;
  const { crowi } = req;
  const { pageService, pageGrantService, configManager } = crowi;

  if (mongooseModel == null) {
    mongooseModel = (await import('mongoose')).model;
  }
  if (Page == null) {
    Page = mongooseModel<IPage, PageModel>('Page');
  }

  // Read the link id from the Next.js route params, not Express' req.params:
  // /_next/data requests on client-side navigation skip the /share/:linkId route.
  const pathSegments = context.params?.path;
  const linkId =
    Array.isArray(pathSegments) && pathSegments.length === 1
      ? pathSegments[0]
      : undefined;
  if (linkId == null) {
    return notFoundProps;
  }

  const shareLink = await prisma.sharelinks.findUnique({
    where: { id: linkId },
  });

  // not found
  if (shareLink == null) {
    return notFoundProps;
  }

  const pageId = shareLink.relatedPageId;
  const pageWithMeta = await findPageAndMetaDataByViewer(
    pageService,
    pageGrantService,
    { pageId, path: null, isSharedPage: true },
  );

  // not found, or forbidden (a user page hidden by security:disableUserPages)
  if (pageWithMeta.data == null) {
    return isIPageNotFoundInfo(pageWithMeta.meta) &&
      pageWithMeta.meta.isForbidden
      ? forbiddenProps
      : notFoundProps;
  }

  // matches the shape previously produced by Mongoose's
  // `.populate('relatedPage')` + `.toObject()`
  const shareLinkForProps = {
    _id: shareLink.id,
    relatedPage: pageWithMeta.data.toObject() as IPageHasId,
    createdAt: shareLink.createdAt,
    expiredAt: shareLink.expiredAt ?? undefined,
    description: shareLink.description ?? '',
  };

  // expired
  if (shareLink.isExpired()) {
    const populatedPage =
      await pageWithMeta.data.populateDataToShowRevision(true); //shouldExcludeBody = false,
    return {
      props: {
        isNotFound: false,
        pageWithMeta: {
          data: populatedPage,
          meta: pageWithMeta.meta,
        },
        isExpired: true,
        shareLink: shareLinkForProps,
      },
    };
  }

  // Handle existing page
  const ssrMaxRevisionBodyLength = configManager.getConfig(
    'app:ssrMaxRevisionBodyLength',
  );

  // Check if SSR should be skipped
  const latestRevisionBodyLength =
    await pageWithMeta.data.getLatestRevisionBodyLength();
  const skipSSR =
    latestRevisionBodyLength != null &&
    ssrMaxRevisionBodyLength < latestRevisionBodyLength;

  // Populate page data for display
  const populatedPage =
    await pageWithMeta.data.populateDataToShowRevision(skipSSR);

  return {
    props: {
      isNotFound: false,
      pageWithMeta: {
        data: populatedPage,
        meta: pageWithMeta.meta,
      },
      skipSSR,
      isExpired: false,
      shareLink: shareLinkForProps,
    },
  };
};
