import type { IAttachmentHit } from '../../interfaces/attachment-search';
import type { AttachmentMatch } from '../interfaces';
import {
  foldAttachmentHits,
  summarizeAttachmentHits,
} from './summarize-attachment-hits';

const hit = (
  attachmentId: string,
  label: string | null = null,
  pageId = 'page-1',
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

const matchOf = (h: IAttachmentHit): AttachmentMatch => ({
  attachmentId: h.attachmentId,
  pageId: h.pageId,
  best: h,
});

describe('foldAttachmentHits', () => {
  it('folds three locations of one attachment into one match represented by the first hit', () => {
    const first = hit('a', 'p1');

    const matches = foldAttachmentHits([first, hit('a', 'p2'), hit('a', 'p3')]);

    expect(matches).toEqual([matchOf(first)]);
  });

  it('keeps attachments in the order their first hit appeared', () => {
    const matches = foldAttachmentHits([
      hit('b'),
      hit('a'),
      hit('b'),
      hit('c'),
    ]);

    expect(matches.map((m) => m.attachmentId)).toEqual(['b', 'a', 'c']);
  });
});

describe('summarizeAttachmentHits', () => {
  const options = { perPageLimit: 5 };

  it('is a lower bound when the hits reach the per-page limit exactly', () => {
    const hits = ['a', 'b', 'c', 'd', 'e'].map((id) => hit(id));

    const summary = summarizeAttachmentHits(hits, options);

    expect(summary.count).toBe(5);
    expect(summary.isLowerBound).toBe(true);
  });

  it('is not a lower bound with 4 hits', () => {
    const hits = ['a', 'b', 'c', 'd'].map((id) => hit(id));

    const summary = summarizeAttachmentHits(hits, options);

    expect(summary.count).toBe(4);
    expect(summary.isLowerBound).toBe(false);
  });

  it('counts 1 and is a lower bound when 5 locations belong to one attachment', () => {
    const hits = [1, 2, 3, 4, 5].map((n) => hit('a', `l${n}`));

    const summary = summarizeAttachmentHits(hits, options);

    expect(summary.count).toBe(1);
    expect(summary.isLowerBound).toBe(true);
  });

  it('moves the pinned attachment to the front', () => {
    const hits = [hit('a'), hit('b'), hit('c', 'fetched')];

    const summary = summarizeAttachmentHits(hits, {
      ...options,
      pinned: matchOf(hit('c', 'stored')),
    });

    expect(summary.matches.map((m) => m.attachmentId)).toEqual(['c', 'a', 'b']);
    expect(summary.matches[0].best).toBe(hits[2]);
    expect(summary.count).toBe(3);
  });

  it('adds the pinned attachment at the front and counts it when it is missing from the hits', () => {
    const pinned = matchOf(hit('z'));

    const summary = summarizeAttachmentHits([hit('a'), hit('b')], {
      ...options,
      pinned,
    });

    expect(summary.matches.map((m) => m.attachmentId)).toEqual(['z', 'a', 'b']);
    expect(summary.count).toBe(3);
  });

  it('keeps the pinned attachment visible with no hits', () => {
    const pinned = matchOf(hit('z'));

    const summary = summarizeAttachmentHits([], { ...options, pinned });

    expect(summary.matches).toEqual([pinned]);
    expect(summary.count).toBe(1);
    expect(summary.isLowerBound).toBe(false);
  });

  it('adds nothing when pinned is null', () => {
    const summary = summarizeAttachmentHits([hit('a')], {
      ...options,
      pinned: null,
    });

    expect(summary.count).toBe(1);
  });
});
