import type { IPageWithSearchMeta } from '~/interfaces/search';

export const ATTACHMENT_HITS_GROUP_SIZE = 20;

// Groups are cut per loaded chunk, not across the whole list (see research.md, section 4.1).
export const groupPageIdsForAttachmentHits = (
  chunks: readonly (readonly IPageWithSearchMeta[])[],
  groupSize: number = ATTACHMENT_HITS_GROUP_SIZE,
): ReadonlyMap<string, readonly string[]> => {
  const groupOf = new Map<string, readonly string[]>();

  for (const chunk of chunks) {
    const unseen = new Set<string>();
    for (const page of chunk) {
      if (!groupOf.has(page.data._id)) {
        unseen.add(page.data._id);
      }
    }
    const ids = [...unseen];

    for (let start = 0; start < ids.length; start += groupSize) {
      const group = ids.slice(start, start + groupSize);
      for (const id of group) {
        groupOf.set(id, group);
      }
    }
  }

  return groupOf;
};
