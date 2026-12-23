import { describe, expect, it } from 'vitest';

import { ATTACHMENT_HITS_PER_PAGE } from '../../interfaces/attachment-search';
import { buildAttachmentsByPageIdsQuery } from './build-attachments-by-page-ids-query';
import { EMPTY_ATTACHMENT_KEYWORD_TERMS } from './split-query-terms';

const kw = (...match: string[]) => ({
  ...EMPTY_ATTACHMENT_KEYWORD_TERMS,
  match,
});

describe('buildAttachmentsByPageIdsQuery', () => {
  const samplePageIds = ['page1', 'page2', 'page3'];

  it('returns a valid ES request body object', () => {
    const body = buildAttachmentsByPageIdsQuery(kw('hello'), samplePageIds);
    expect(body).toBeDefined();
    expect(typeof body).toBe('object');
  });

  it('includes a terms filter on pageId', () => {
    const body = buildAttachmentsByPageIdsQuery(
      kw('hello'),
      samplePageIds,
    ) as any;
    const bodyStr = JSON.stringify(body);
    expect(bodyStr).toContain('pageId');
    expect(bodyStr).toContain('page1');
    expect(bodyStr).toContain('page2');
    expect(bodyStr).toContain('page3');
  });

  it('uses terms (plural) for pageId filter', () => {
    const body = buildAttachmentsByPageIdsQuery(
      kw('hello'),
      samplePageIds,
    ) as any;
    const bodyStr = JSON.stringify(body);
    // Should use "terms" (not "term") for multi-value match
    expect(bodyStr).toContain('"terms"');
    expect(bodyStr).toContain('"pageId"');
  });

  it('includes content match query', () => {
    const body = buildAttachmentsByPageIdsQuery(
      kw('hello'),
      samplePageIds,
    ) as any;
    const bodyStr = JSON.stringify(body);
    expect(bodyStr).toContain('content');
    expect(bodyStr).toContain('hello');
  });

  it('matches content.ja and content.en fields', () => {
    const body = buildAttachmentsByPageIdsQuery(
      kw('test'),
      samplePageIds,
    ) as any;
    const bodyStr = JSON.stringify(body);
    expect(bodyStr).toContain('content.ja');
    expect(bodyStr).toContain('content.en');
  });

  it('returns at most ATTACHMENT_HITS_PER_PAGE (5) hits per page, the bound the UI also reads', () => {
    const body = buildAttachmentsByPageIdsQuery(kw('test'), samplePageIds);
    expect(ATTACHMENT_HITS_PER_PAGE).toBe(5);
    expect(body).toMatchObject({
      collapse: { inner_hits: { size: ATTACHMENT_HITS_PER_PAGE } },
    });
  });

  it('highlights the hits of each page', () => {
    const body = buildAttachmentsByPageIdsQuery(
      kw('test'),
      samplePageIds,
    ) as any;
    const highlightStr = JSON.stringify(body.collapse.inner_hits.highlight);
    expect(highlightStr).toContain('<em');
    expect(highlightStr).toContain('</em>');
  });

  it('throws when pageIds.length exceeds DEFAULT_PAGE_SIZE (20)', () => {
    const oversizedPageIds = Array.from({ length: 21 }, (_, i) => `page${i}`);
    expect(() =>
      buildAttachmentsByPageIdsQuery(kw('test'), oversizedPageIds),
    ).toThrow();
  });

  it('does NOT throw when pageIds.length equals DEFAULT_PAGE_SIZE (20)', () => {
    const exactSizePageIds = Array.from({ length: 20 }, (_, i) => `page${i}`);
    expect(() =>
      buildAttachmentsByPageIdsQuery(kw('test'), exactSizePageIds),
    ).not.toThrow();
  });

  it('does NOT throw with empty pageIds array', () => {
    expect(() => buildAttachmentsByPageIdsQuery(kw('test'), [])).not.toThrow();
  });

  it('never asks Elasticsearch for the hit count', () => {
    const body = buildAttachmentsByPageIdsQuery(kw('test'), samplePageIds);
    expect(body.track_total_hits).toBe(false);
  });

  it('leaves the extracted text out of the returned hits (only highlights are read)', () => {
    const body = buildAttachmentsByPageIdsQuery(
      kw('test'),
      samplePageIds,
    ) as any;
    expect(body._source).toBe(false);
    expect(body.collapse.inner_hits._source).toEqual({ excludes: ['content'] });
  });

  it('matches snapshot', () => {
    const body = buildAttachmentsByPageIdsQuery(
      kw('hello', 'world'),
      samplePageIds,
    );
    expect(body).toMatchSnapshot();
  });
});
