import type { IAttachmentHit } from '../../interfaces/attachment-search';
import type { AttachmentMatch } from '../interfaces';

export type AttachmentMatchSummary = {
  readonly matches: readonly AttachmentMatch[];
  readonly count: number;
  readonly isLowerBound: boolean;
};

export const foldAttachmentHits = (
  hits: readonly IAttachmentHit[],
): AttachmentMatch[] => {
  const byAttachment = new Map<string, AttachmentMatch>();
  for (const hit of hits) {
    if (!byAttachment.has(hit.attachmentId)) {
      byAttachment.set(hit.attachmentId, {
        attachmentId: hit.attachmentId,
        pageId: hit.pageId,
        best: hit,
      });
    }
  }
  return [...byAttachment.values()];
};

export const summarizeAttachmentHits = (
  hits: readonly IAttachmentHit[],
  options: {
    readonly perPageLimit: number;
    readonly pinned?: AttachmentMatch | null;
  },
): AttachmentMatchSummary => {
  const folded = foldAttachmentHits(hits);
  const { pinned } = options;

  const matches = pinned
    ? [
        folded.find((m) => m.attachmentId === pinned.attachmentId) ?? pinned,
        ...folded.filter((m) => m.attachmentId !== pinned.attachmentId),
      ]
    : folded;

  return {
    matches,
    count: matches.length,
    isLowerBound: hits.length >= options.perPageLimit,
  };
};
