import type { pagelinkbackfilljobs } from '~/generated/prisma/client';
import { prisma } from '~/utils/prisma';

import type { IBacklinksIndexState } from '../../../interfaces/backlink';
import { toBackfillCoverage } from './range';

export type BacklinksIndexJobRow = Pick<
  pagelinkbackfilljobs,
  'coverage' | 'coveredSince'
>;

/** The panel's summary of the job; a missing document reads as not built (design.md). */
export const toBacklinksIndexState = (
  job: BacklinksIndexJobRow | null,
): IBacklinksIndexState => {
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

/**
 * One read of the job document for the backlinks panel. Unlike the admin state it counts no
 * pages and does not recreate a missing document, since every page view pays for it.
 */
export const readBacklinksIndexState =
  async (): Promise<IBacklinksIndexState> => {
    const job = await prisma.pagelinkbackfilljobs.findFirst({
      select: { coverage: true, coveredSince: true },
    });
    return toBacklinksIndexState(job);
  };
