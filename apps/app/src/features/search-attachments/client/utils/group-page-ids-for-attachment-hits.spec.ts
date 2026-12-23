import type { IPageHasId } from '@growi/core';
import { mock } from 'vitest-mock-extended';

import type { IPageWithSearchMeta } from '~/interfaces/search';

import {
  ATTACHMENT_HITS_GROUP_SIZE,
  groupPageIdsForAttachmentHits,
} from './group-page-ids-for-attachment-hits';

const pagesOf = (ids: string[]): IPageWithSearchMeta[] =>
  ids.map((id) =>
    mock<IPageWithSearchMeta>({ data: mock<IPageHasId>({ _id: id }) }),
  );

const idsFrom = (start: number, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `page-${start + i}`);

describe('groupPageIdsForAttachmentHits', () => {
  it('counts a page repeated within one chunk only at its first position', () => {
    const groupOf = groupPageIdsForAttachmentHits(
      [pagesOf(['a', 'b', 'a', 'c'])],
      2,
    );

    expect(groupOf.get('a')).toEqual(['a', 'b']);
    expect(groupOf.get('c')).toEqual(['c']);
  });

  it('splits a chunk of 50 pages into groups of 20, 20 and 10', () => {
    const ids = idsFrom(0, 50);

    const groupOf = groupPageIdsForAttachmentHits([pagesOf(ids)]);

    expect(groupOf.get('page-0')).toEqual(ids.slice(0, 20));
    expect(groupOf.get('page-19')).toEqual(ids.slice(0, 20));
    expect(groupOf.get('page-20')).toEqual(ids.slice(20, 40));
    expect(groupOf.get('page-39')).toEqual(ids.slice(20, 40));
    expect(groupOf.get('page-40')).toEqual(ids.slice(40, 50));
    expect(groupOf.get('page-49')).toEqual(ids.slice(40, 50));
    expect(groupOf.size).toBe(50);
  });

  it('keeps the groups of earlier chunks when a later chunk is appended', () => {
    const first = pagesOf(idsFrom(0, 50));
    const second = pagesOf(idsFrom(50, 50));

    const before = groupPageIdsForAttachmentHits([first]);
    const after = groupPageIdsForAttachmentHits([first, second]);

    for (const page of first) {
      expect(after.get(page.data._id)).toEqual(before.get(page.data._id));
    }
    expect(after.get('page-50')).toEqual(idsFrom(50, 20));
    expect(after.get('page-99')).toEqual(idsFrom(90, 10));
  });

  it('does not count a page again in a later chunk when an earlier chunk had it', () => {
    const first = pagesOf(idsFrom(0, 5));
    const second = pagesOf(['page-2', 'page-100', 'page-3', 'page-101']);

    const groupOf = groupPageIdsForAttachmentHits([first, second]);

    expect(groupOf.get('page-2')).toEqual(idsFrom(0, 5));
    expect(groupOf.get('page-3')).toEqual(idsFrom(0, 5));
    expect(groupOf.get('page-100')).toEqual(['page-100', 'page-101']);
    expect(groupOf.get('page-101')).toEqual(['page-100', 'page-101']);
  });

  it('cuts groups per chunk instead of across chunks', () => {
    const groupOf = groupPageIdsForAttachmentHits([
      pagesOf(idsFrom(0, 5)),
      pagesOf(idsFrom(5, 5)),
    ]);

    expect(groupOf.get('page-0')).toEqual(idsFrom(0, 5));
    expect(groupOf.get('page-5')).toEqual(idsFrom(5, 5));
  });

  it('honors a custom group size', () => {
    const groupOf = groupPageIdsForAttachmentHits([pagesOf(idsFrom(0, 5))], 2);

    expect(groupOf.get('page-1')).toEqual(['page-0', 'page-1']);
    expect(groupOf.get('page-4')).toEqual(['page-4']);
  });

  it('returns an empty map for no chunks and exposes the default size', () => {
    expect(groupPageIdsForAttachmentHits([]).size).toBe(0);
    expect(ATTACHMENT_HITS_GROUP_SIZE).toBe(20);
  });
});
