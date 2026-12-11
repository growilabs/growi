import type { Types } from 'mongoose';

import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import { BackfillSkipReason } from '../../../interfaces/page-link-backfill';
import { extractInternalLinkPaths } from '../extract-internal-link-paths';
import { syncOutboundLinks } from '../page-link-sync';
import type { BackfillLinkResolver } from './link-resolver';
import { BACKFILL_PAGE_RETRY_BACKOFF_MS } from './pacing';

const logger = loggerFactory('growi:features:backlinks:backfill:page');

export interface BackfillPageRow {
  readonly _id: Types.ObjectId;
  readonly path: string;
  readonly revision?: Types.ObjectId | null;
}

export interface BackfillPageContext {
  readonly resolve: BackfillLinkResolver;
  readonly siteUrl: string | undefined;
  readonly maxBodyBytes: number;
  /** Attempts before the page is skipped as `failed`. */
  readonly maxAttempts: number;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

/** A skipped page is logged either way. */
export type BackfillPageOutcome =
  | { readonly outcome: 'indexed' }
  | { readonly outcome: 'skipped'; readonly reason: BackfillSkipReason };

export type BackfillPageResult = BackfillPageOutcome & {
  /** Time spent in attempts, excluding the backoffs between them: the pacing charge. */
  readonly workMs: number;
};

const INDEXED: BackfillPageOutcome = { outcome: 'indexed' };

const readBody = async (
  revisionId: Types.ObjectId | null | undefined,
): Promise<string> => {
  if (revisionId == null) return '';
  const revision = await prisma.revisions.findUnique({
    where: { id: revisionId.toString() },
    select: { body: true },
  });
  return revision?.body ?? '';
};

const indexPage = async (
  page: BackfillPageRow,
  ctx: BackfillPageContext,
): Promise<BackfillPageOutcome> => {
  const body = await readBody(page.revision);

  // Checked before parsing: a parse cannot be interrupted, so only this bounds the stall.
  const bodyBytes = Buffer.byteLength(body, 'utf8');
  if (bodyBytes > ctx.maxBodyBytes) {
    logger.warn(
      { pageId: page._id, bodyBytes, maxBodyBytes: ctx.maxBodyBytes },
      'backlinks backfill skipped a page whose body is over the size cap; its links are indexed on its next save',
    );
    return { outcome: 'skipped', reason: BackfillSkipReason.OVER_CAP };
  }

  const paths = await extractInternalLinkPaths(body, page.path, ctx.siteUrl);
  const rows = paths.map((toPath) => ({
    fromPage: page._id,
    toPath,
    toPage: ctx.resolve(toPath),
  }));
  await syncOutboundLinks(page._id, rows);
  return INDEXED;
};

/**
 * Index one page, retrying a failure in place up to `maxAttempts`, then skip it so a page that
 * keeps failing cannot stall the walk.
 */
export const backfillPage = async (
  page: BackfillPageRow,
  ctx: BackfillPageContext,
): Promise<BackfillPageResult> => {
  let workMs = 0;
  for (let attempt = 1; ; attempt++) {
    const startedAt = ctx.now();
    try {
      // biome-ignore lint/performance/noAwaitInLoops: attempts are sequential by definition
      const outcome = await indexPage(page, ctx);
      return { ...outcome, workMs: workMs + (ctx.now() - startedAt) };
    } catch (err) {
      workMs += ctx.now() - startedAt;
      logger.error(
        { err, pageId: page._id, attempt },
        'backlinks backfill failed on a page',
      );
      if (attempt >= ctx.maxAttempts) {
        logger.error(
          { pageId: page._id, attempts: attempt },
          'backlinks backfill giving up on this page; its links are indexed on its next save',
        );
        return {
          outcome: 'skipped',
          reason: BackfillSkipReason.FAILED,
          workMs,
        };
      }
      await ctx.sleep(BACKFILL_PAGE_RETRY_BACKOFF_MS);
    }
  }
};
