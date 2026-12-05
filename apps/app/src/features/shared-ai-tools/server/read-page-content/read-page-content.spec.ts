import type { IUserHasId } from '@growi/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import {
  type ReadPageContentInput,
  readPageContent,
  readPageContentInputSchema,
} from './read-page-content';

vi.mock('~/utils/logger', () => ({
  default: () => ({
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
  }),
}));

const mocks = vi.hoisted(() => ({
  findByIdAndViewer: vi.fn(),
  findByPathAndViewer: vi.fn(),
  populateDataToShowRevision: vi.fn(),
}));

vi.mock('mongoose', () => ({
  default: {
    model: (name: string) => {
      if (name === 'Page') {
        return {
          findByIdAndViewer: mocks.findByIdAndViewer,
          findByPathAndViewer: mocks.findByPathAndViewer,
        };
      }
      throw new Error(`unexpected model requested in spec: ${name}`);
    },
  },
}));

vi.mock('~/server/models/obsolete-page', () => ({
  populateDataToShowRevision: mocks.populateDataToShowRevision,
}));

const user = mock<IUserHasId>({ _id: 'user1' });

type MockPage = {
  _id: string;
  path: string;
  updatedAt?: Date;
  revision: unknown;
};

const setupPageWithBody = (
  body: string,
  overrides: Partial<MockPage> = {},
): void => {
  const page: MockPage = {
    _id: 'page-1-id',
    path: '/p1',
    updatedAt: new Date('2026-01-15T10:00:00Z'),
    revision: 'revision-id-placeholder',
    ...overrides,
  };
  mocks.findByIdAndViewer.mockResolvedValue(page);
  mocks.findByPathAndViewer.mockResolvedValue(page);
  mocks.populateDataToShowRevision.mockImplementation((target: MockPage) => {
    target.revision = { body };
    return Promise.resolve(target);
  });
};

const parse = (input: Record<string, unknown>): ReadPageContentInput =>
  readPageContentInputSchema.parse(input);

describe('readPageContentInputSchema', () => {
  it('rejects input that has neither pageId nor pagePath', () => {
    expect(readPageContentInputSchema.safeParse({}).success).toBe(false);
  });

  it('rejects limit above 500', () => {
    expect(
      readPageContentInputSchema.safeParse({ pageId: 'abc', limit: 501 })
        .success,
    ).toBe(false);
  });

  it('defaults limit to 200', () => {
    expect(parse({ pageId: 'abc' }).limit).toBe(200);
  });
});

describe('readPageContent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.populateDataToShowRevision.mockImplementation(
      async (page: unknown) => page,
    );
  });

  describe('page lookup', () => {
    it('returns ok with the page, content unmodified, and outline when found by pageId', async () => {
      const body = '# H1\nbody text';
      setupPageWithBody(body);

      const result = await readPageContent({ user }, parse({ pageId: 'abc' }));

      expect(result).toEqual({
        kind: 'ok',
        page: {
          pageId: 'page-1-id',
          path: '/p1',
          updatedAt: '2026-01-15T10:00:00.000Z',
          totalLines: 2,
          content: body,
          offset: 1,
          limit: 200,
          hasMore: false,
          outline: [{ line: 1, level: 1, heading: 'H1' }],
        },
      });
      expect(mocks.findByPathAndViewer).not.toHaveBeenCalled();
    });

    it('returns ok when found by pagePath', async () => {
      setupPageWithBody('only line');

      const result = await readPageContent(
        { user },
        parse({ pagePath: '/p1' }),
      );

      expect(result).toMatchObject({
        kind: 'ok',
        page: { path: '/p1', content: 'only line' },
      });
      expect(mocks.findByIdAndViewer).not.toHaveBeenCalled();
    });

    it('looks the page up as the given viewer', async () => {
      setupPageWithBody('x');

      await readPageContent({ user }, parse({ pageId: 'abc' }));
      await readPageContent({ user }, parse({ pagePath: '/p1' }));

      expect(mocks.findByIdAndViewer).toHaveBeenCalledWith('abc', user);
      expect(mocks.findByPathAndViewer.mock.calls[0][1]).toBe(user);
    });

    it('omits updatedAt for legacy pages that have none', async () => {
      setupPageWithBody('x', { updatedAt: undefined });

      const result = await readPageContent({ user }, parse({ pageId: 'abc' }));

      expect(result.kind).toBe('ok');
      if (result.kind !== 'ok') return;
      expect('updatedAt' in result.page).toBe(false);
    });
  });

  describe('not found vs forbidden', () => {
    it('returns the same value for a missing page and a page the viewer may not see', async () => {
      // Both cases are indistinguishable at the model layer (null), which is
      // what keeps the existence of private pages from leaking.
      mocks.findByIdAndViewer.mockResolvedValue(null);
      const missing = await readPageContent(
        { user },
        parse({ pageId: 'missing' }),
      );
      mocks.findByIdAndViewer.mockResolvedValue(null);
      const forbidden = await readPageContent(
        { user },
        parse({ pageId: 'forbidden' }),
      );

      expect(missing).toEqual({ kind: 'not_found_or_forbidden' });
      expect(forbidden).toEqual(missing);
    });

    it('returns not_found_or_forbidden when no page matches the path', async () => {
      mocks.findByPathAndViewer.mockResolvedValue(null);

      const result = await readPageContent(
        { user },
        parse({ pagePath: '/nope' }),
      );

      expect(result).toEqual({ kind: 'not_found_or_forbidden' });
    });
  });

  describe('missing input', () => {
    it('returns missing_input without touching the database when pageId and pagePath are both absent', async () => {
      // Bypasses the schema refine on purpose: callers other than the
      // validated tool path must still get a value, not an exception.
      const result = await readPageContent({ user }, {
        limit: 200,
      } as ReadPageContentInput);

      expect(result).toEqual({ kind: 'missing_input' });
      expect(mocks.findByIdAndViewer).not.toHaveBeenCalled();
      expect(mocks.findByPathAndViewer).not.toHaveBeenCalled();
    });
  });

  describe('failure', () => {
    it('returns failed with the cause instead of throwing', async () => {
      const cause = new Error('boom');
      mocks.findByIdAndViewer.mockRejectedValue(cause);

      const result = await readPageContent({ user }, parse({ pageId: 'abc' }));

      expect(result).toEqual({ kind: 'failed', cause });
    });
  });

  describe('outline / content mode selection', () => {
    const longBody = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`)
      .map((l, i) => (i === 0 ? '# Title' : l))
      .join('\n');

    it('outline mode: omitting offset on a long page returns the outline without content', async () => {
      setupPageWithBody(longBody);

      const result = await readPageContent(
        { user },
        parse({ pageId: 'abc', limit: 5 }),
      );

      expect(result.kind).toBe('ok');
      if (result.kind !== 'ok') return;
      expect(result.page.totalLines).toBe(10);
      expect(result.page.outline).toEqual([
        { line: 1, level: 1, heading: 'Title' },
      ]);
      expect('content' in result.page).toBe(false);
    });

    it('content mode: an explicit offset returns the requested line range without outline', async () => {
      setupPageWithBody(longBody);

      const result = await readPageContent(
        { user },
        parse({ pageId: 'abc', offset: 3, limit: 2 }),
      );

      expect(result.kind).toBe('ok');
      if (result.kind !== 'ok') return;
      expect(result.page).toMatchObject({
        content: 'line 3\nline 4',
        offset: 3,
        limit: 2,
        hasMore: true,
      });
      expect('outline' in result.page).toBe(false);
    });

    it('returns empty content and hasMore=false when offset is past the end', async () => {
      setupPageWithBody('a\nb');

      const result = await readPageContent(
        { user },
        parse({ pageId: 'abc', offset: 99 }),
      );

      expect(result).toMatchObject({
        kind: 'ok',
        page: { content: '', hasMore: false },
      });
    });

    it('normalises CRLF line endings inside the returned range', async () => {
      setupPageWithBody('a\r\nb\r\nc');

      const result = await readPageContent(
        { user },
        parse({ pageId: 'abc', offset: 1, limit: 2 }),
      );

      expect(result).toMatchObject({
        kind: 'ok',
        page: { content: 'a\nb', hasMore: true },
      });
    });
  });
});
