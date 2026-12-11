import type { pagelinkbackfilljobs } from '~/generated/prisma/client';
import loggerFactory from '~/utils/logger';
import { prisma } from '~/utils/prisma';

import type { IBacklinksIndexState } from '../../../interfaces/backlink';
import { toBackfillCoverage } from './range';
import { hasSkippedEntryNotDone } from './walkable-page-revisions';

const logger = loggerFactory('growi:features:backlinks:backfill:panel-state');

export type BacklinksIndexJobRow = Pick<
  pagelinkbackfilljobs,
  'coverage' | 'coveredSince'
>;

export type BacklinksIndexCoverage = Pick<
  IBacklinksIndexState,
  'coverage' | 'coveredSince'
>;

/** The panel's coverage summary of the job; a missing document reads as not built (design.md). */
export const toBacklinksIndexCoverage = (
  job: BacklinksIndexJobRow | null,
): BacklinksIndexCoverage => {
  if (job == null) {
    return { coverage: 'none', coveredSince: null };
  }
  const coverage = toBackfillCoverage(job.coverage, job.coveredSince);
  return {
    coverage: coverage.coverage,
    coveredSince:
      coverage.coverage === 'partial'
        ? coverage.coveredSince.toISOString()
        : null,
  };
};

// A failed page read reads as true, the safe direction (design.md, the panel's `indexState`).
const readHasSkippedPages = async (
  entries: pagelinkbackfilljobs['skippedPageEntries'],
): Promise<boolean> => {
  try {
    return await hasSkippedEntryNotDone(entries);
  } catch (err) {
    logger.error({ err }, 'Failed to read the pages of the skipped entries');
    return true;
  }
};

/**
 * One read of the job document for the backlinks panel, plus one page query while skipped page
 * entries are recorded. Unlike the admin state it counts no pages and does not recreate a
 * missing document, since every page view pays for it.
 */
export const readBacklinksIndexState =
  async (): Promise<IBacklinksIndexState> => {
    const job = await prisma.pagelinkbackfilljobs.findFirst({
      select: { coverage: true, coveredSince: true, skippedPageEntries: true },
    });
    return {
      ...toBacklinksIndexCoverage(job),
      hasSkippedPages: await readHasSkippedPages(job?.skippedPageEntries ?? []),
    };
  };
