import type { IPageHasId } from '@growi/core';
import { mock } from 'vitest-mock-extended';

import type { IPageWithSearchMeta } from '~/interfaces/search';

import type { IAttachmentHit } from '../../interfaces/attachment-search';
import { toAttachmentRows } from './to-attachment-rows';

const hit = (
  attachmentId: string,
  pageId: string,
  label: string | null = null,
): IAttachmentHit => ({
  attachmentId,
  pageId,
  fileName: `${attachmentId}.pdf`,
  originalName: `${attachmentId}.pdf`,
  fileFormat: 'pdf',
  fileSize: 100,
  snippets: [],
  pageNumber: null,
  label,
});

const pageItem = (
  id: string,
  attachmentHits?: IAttachmentHit[],
): IPageWithSearchMeta =>
  mock<IPageWithSearchMeta>({
    data: mock<IPageHasId>({ _id: id }),
    meta: { attachmentHits },
  });

describe('toAttachmentRows', () => {
  it('makes one row per attachment, in page order and then first-hit order, each with its parent page item', () => {
    const firstA = hit('a', 'p1', 'first');
    const p1 = pageItem('p1', [
      firstA,
      hit('b', 'p1'),
      hit('a', 'p1', 'third'),
    ]);
    const p2 = pageItem('p2', [hit('c', 'p2')]);

    const rows = toAttachmentRows([p1, p2]);

    expect(rows.map((r) => [r.attachmentId, r.pageId])).toEqual([
      ['a', 'p1'],
      ['b', 'p1'],
      ['c', 'p2'],
    ]);
    expect(rows.map((r) => r.page)).toEqual([p1, p1, p2]);
    expect(rows[0].best.label).toBe('first');
  });

  it('makes no row for an item without attachment hits', () => {
    const rows = toAttachmentRows([
      pageItem('p1'),
      pageItem('p2', []),
      pageItem('p3', [hit('a', 'p3')]),
    ]);

    expect(rows.map((r) => r.attachmentId)).toEqual(['a']);
  });
});
