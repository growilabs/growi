import type { IUserHasId } from '@growi/core';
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

// A well-formed ObjectId: the input schema rejects anything else.
const PAGE_ID = '507f1f77bcf86cd799439011';

const mocks = vi.hoisted(() => ({
  findByIdAndViewer: vi.fn(),
  findByPathAndViewer: vi.fn(),
  populateDataToShowRevision: vi.fn(),
  disableUserPages: false,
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

vi.mock('~/server/service/config-manager', () => ({
  configManager: {
    getConfig: (key: string) =>
      key === 'security:disableUserPages' ? mocks.disableUserPages : undefined,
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

  it.each([
    ['a non-hex string', 'not-an-object-id'],
    ['a page path', '/Sandbox'],
    ['a 12-character string', 'abcdefghijkl'],
  ])('rejects a pageId that is %s', (_label, pageId) => {
    expect(readPageContentInputSchema.safeParse({ pageId }).success).toBe(
      false,
    );
  });

  it('rejects a pagePath longer than 1,000 characters', () => {
    expect(
      readPageContentInputSchema.safeParse({ pagePath: `/${'a'.repeat(1000)}` })
        .success,
    ).toBe(false);
  });

  it('rejects limit above 500', () => {
    expect(
      readPageContentInputSchema.safeParse({ pageId: PAGE_ID, limit: 501 })
        .success,
    ).toBe(false);
  });

  it('defaults limit to 200', () => {
    expect(parse({ pageId: PAGE_ID }).limit).toBe(200);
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

      const result = await readPageContent(
        { user },
        parse({ pageId: PAGE_ID }),
      );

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

      await readPageContent({ user }, parse({ pageId: PAGE_ID }));
      await readPageContent({ user }, parse({ pagePath: '/p1' }));

      expect(mocks.findByIdAndViewer).toHaveBeenCalledWith(PAGE_ID, user);
      expect(mocks.findByPathAndViewer.mock.calls[0][1]).toBe(user);
    });

    it('omits updatedAt for legacy pages that have none', async () => {
      setupPageWithBody('x', { updatedAt: undefined });

      const result = await readPageContent(
        { user },
        parse({ pageId: PAGE_ID }),
      );

      expect(result.kind).toBe('ok');
      if (result.kind !== 'ok') return;
      expect('updatedAt' in result.page).toBe(false);
    });
  });

  describe('no page for the viewer', () => {
    // The viewer-filtered lookup answers null both for a missing page and for
    // one the viewer may not see, so one case covers both.
    it('returns not_found_or_forbidden when the lookup by id finds no page', async () => {
      mocks.findByIdAndViewer.mockResolvedValue(null);

      const result = await readPageContent(
        { user },
        parse({ pageId: PAGE_ID }),
      );

      expect(result).toEqual({ kind: 'not_found_or_forbidden' });
    });

    it('returns not_found_or_forbidden when the lookup by path finds no page', async () => {
      mocks.findByPathAndViewer.mockResolvedValue(null);

      const result = await readPageContent(
        { user },
        parse({ pagePath: '/nope' }),
      );

      expect(result).toEqual({ kind: 'not_found_or_forbidden' });
    });
  });

  describe('user pages', () => {
    afterEach(() => {
      mocks.disableUserPages = false;
    });

    it.each([
      ['a user page', '/user/alice'],
      ['a page under a user page', '/user/alice/memo'],
      ['the users top page', '/user'],
    ])('returns not_found_or_forbidden for %s while user pages are disabled', async (_label, path) => {
      mocks.disableUserPages = true;
      setupPageWithBody('secret body', { path });

      const byPath = await readPageContent({ user }, parse({ pagePath: path }));
      const byId = await readPageContent({ user }, parse({ pageId: PAGE_ID }));

      expect(byPath).toEqual({ kind: 'not_found_or_forbidden' });
      expect(byId).toEqual({ kind: 'not_found_or_forbidden' });
    });

    it('returns a user page while user pages are enabled', async () => {
      setupPageWithBody('body', { path: '/user/alice' });

      const result = await readPageContent(
        { user },
        parse({ pagePath: '/user/alice' }),
      );

      expect(result).toMatchObject({
        kind: 'ok',
        page: { path: '/user/alice' },
      });
    });

    it('returns other pages while user pages are disabled', async () => {
      mocks.disableUserPages = true;
      setupPageWithBody('body', { path: '/userguide' });

      const result = await readPageContent(
        { user },
        parse({ pagePath: '/userguide' }),
      );

      expect(result).toMatchObject({
        kind: 'ok',
        page: { path: '/userguide' },
      });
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

      const result = await readPageContent(
        { user },
        parse({ pageId: PAGE_ID }),
      );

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
        parse({ pageId: PAGE_ID, limit: 5 }),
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
        parse({ pageId: PAGE_ID, offset: 3, limit: 2 }),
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
        parse({ pageId: PAGE_ID, offset: 99 }),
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
        parse({ pageId: PAGE_ID, offset: 1, limit: 2 }),
      );

      expect(result).toMatchObject({
        kind: 'ok',
        page: { content: 'a\nb', hasMore: true },
      });
    });
  });

  describe('outline size cap (500 entries, 200 characters per heading)', () => {
    it('cuts a heading longer than the cap', async () => {
      setupPageWithBody(`# ${'h'.repeat(1000)}\nbody`);

      const result = await readPageContent(
        { user },
        parse({ pageId: PAGE_ID }),
      );

      if (result.kind !== 'ok') {
        expect.unreachable('expected an ok result');
      }
      expect(result.page.outline).toEqual([
        { line: 1, level: 1, heading: 'h'.repeat(200) },
      ]);
      expect(result.page.outlineTruncated).toBeUndefined();
    });

    it('keeps the first 500 headings and marks the outline truncated', async () => {
      setupPageWithBody(
        Array.from({ length: 501 }, (_, i) => `# heading ${i + 1}`).join('\n'),
      );

      const result = await readPageContent(
        { user },
        parse({ pageId: PAGE_ID }),
      );

      if (result.kind !== 'ok') {
        expect.unreachable('expected an ok result');
      }
      expect(result.page.outline).toHaveLength(500);
      expect(result.page.outline?.at(-1)).toEqual({
        line: 500,
        level: 1,
        heading: 'heading 500',
      });
      expect(result.page.outlineTruncated).toBe(true);
    });

    it('does not mark an outline of exactly 500 headings', async () => {
      setupPageWithBody(
        Array.from({ length: 500 }, (_, i) => `# heading ${i + 1}`).join('\n'),
      );

      const result = await readPageContent(
        { user },
        parse({ pageId: PAGE_ID }),
      );

      if (result.kind !== 'ok') {
        expect.unreachable('expected an ok result');
      }
      expect(result.page.outline).toHaveLength(500);
      expect(result.page.outlineTruncated).toBeUndefined();
    });
  });

  describe('content size cap (50,000 characters)', () => {
    // 100 lines of 1,000 characters: 500 lines by count, far over the cap.
    const line = 'x'.repeat(1000);
    const longBody = Array.from({ length: 100 }, () => line).join('\n');

    it('cuts at a line boundary, reports the lines returned as limit, and sets hasMore', async () => {
      setupPageWithBody(longBody);

      const result = await readPageContent(
        { user },
        parse({ pageId: PAGE_ID, offset: 1, limit: 100 }),
      );

      if (result.kind !== 'ok') {
        expect.unreachable('expected an ok result');
      }
      const { content, limit, hasMore, truncated } = result.page;
      // 49 lines of 1,000 characters plus 48 newlines is 49,048 characters; a
      // 50th line would pass the cap.
      expect(content?.length).toBe(49_048);
      expect(content?.split('\n')).toHaveLength(49);
      expect(limit).toBe(49);
      expect(hasMore).toBe(true);
      expect(truncated).toBeUndefined();
    });

    it('lets the caller read on from offset + limit without skipping a line', async () => {
      const numbered = Array.from(
        { length: 100 },
        (_, i) => `${String(i + 1).padStart(3, '0')}${'x'.repeat(997)}`,
      ).join('\n');
      setupPageWithBody(numbered);

      const first = await readPageContent(
        { user },
        parse({ pageId: PAGE_ID, offset: 1, limit: 100 }),
      );
      if (first.kind !== 'ok') {
        expect.unreachable('expected an ok result');
      }
      const next = await readPageContent(
        { user },
        parse({
          pageId: PAGE_ID,
          offset: (first.page.offset ?? 0) + (first.page.limit ?? 0),
          limit: 100,
        }),
      );

      if (next.kind !== 'ok') {
        expect.unreachable('expected an ok result');
      }
      expect(next.page.content?.startsWith('050')).toBe(true);
    });

    it('cuts a single line longer than the cap and marks it truncated', async () => {
      setupPageWithBody(`${'y'.repeat(60_000)}\nsecond`);

      const result = await readPageContent(
        { user },
        parse({ pageId: PAGE_ID, offset: 1, limit: 10 }),
      );

      expect(result).toMatchObject({
        kind: 'ok',
        page: { limit: 1, hasMore: true, truncated: true },
      });
      if (result.kind === 'ok') {
        expect(result.page.content?.length).toBe(50_000);
      }
    });

    it('leaves a range within the cap unchanged', async () => {
      setupPageWithBody('a\nb\nc');

      const result = await readPageContent(
        { user },
        parse({ pageId: PAGE_ID, offset: 1, limit: 2 }),
      );

      expect(result).toMatchObject({
        kind: 'ok',
        page: { content: 'a\nb', limit: 2, hasMore: true },
      });
      if (result.kind === 'ok') {
        expect(result.page.truncated).toBeUndefined();
      }
    });
  });
});
