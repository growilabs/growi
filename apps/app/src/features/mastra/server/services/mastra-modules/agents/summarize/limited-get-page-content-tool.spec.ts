import { RequestContext } from '@mastra/core/request-context';
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from 'vitest';

import { getPageContentTool } from '../../tools/get-page-content-tool';
import { limitedGetPageContentTool } from './limited-get-page-content-tool';
import { isPartialCoverage } from './page-read-budget';
import type {
  PageReadBudget,
  SummarizeRequestContextShape,
} from './request-context';

// Suppress logger noise from the tool under test, mirroring
// limited-search-tool.spec.ts.
vi.mock('~/utils/logger', () => ({
  default: () => ({
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
  }),
}));

// get-page-content-tool's module loads Mongoose models at the top level via
// `mongoose.model('Page')`. The delegate's own execute is replaced with a
// spy below, so the model is never actually queried, but the module still
// needs to load safely in the unit environment.
vi.mock('~/server/models/obsolete-page', () => ({
  populateDataToShowRevision: vi.fn(),
}));

const buildRequestContext =
  (): RequestContext<SummarizeRequestContextShape> => {
    const requestContext = new RequestContext<SummarizeRequestContextShape>();
    requestContext.set('targetPageId', 'p1');
    return requestContext;
  };

const buildBudget = (limit: number, used = 0): PageReadBudget => ({
  limit,
  used,
});

type GetPageContentToolResult =
  | {
      result: 'ok';
      page: {
        pageId: string;
        path: string;
        totalLines: number;
        content?: string;
        offset?: number;
        limit?: number;
        hasMore?: boolean;
        outline?: Array<{ line: number; level: number; heading: string }>;
      };
    }
  | {
      result:
        | 'not_found_or_forbidden'
        | 'missing_input'
        | 'context_error'
        | 'limit_exceeded';
      reason: string;
    };

const invokeExecute = async (
  inputData: {
    pageId?: string;
    pagePath?: string;
    offset?: number;
    limit?: number;
  },
  requestContext: RequestContext<SummarizeRequestContextShape>,
): Promise<GetPageContentToolResult> => {
  // biome-ignore lint/style/noNonNullAssertion: createTool always wires execute
  const result = await limitedGetPageContentTool.execute!(
    inputData as never,
    { requestContext } as never,
  );
  return result as GetPageContentToolResult;
};

const okWithContent = (content: string, hasMore = false) => ({
  result: 'ok' as const,
  page: {
    pageId: 'p1',
    path: '/page1',
    totalLines: 100,
    content,
    offset: 1,
    limit: 200,
    hasMore,
  },
});

const okOutlineOnly = () => ({
  result: 'ok' as const,
  page: {
    pageId: 'p1',
    path: '/page1',
    totalLines: 2000,
    outline: [{ line: 1, level: 1, heading: 'Intro' }],
    // content / offset / hasMore intentionally omitted (outline mode)
  },
});

describe('limitedGetPageContentTool', () => {
  let delegateSpy: MockInstance;

  beforeEach(() => {
    vi.clearAllMocks();
    delegateSpy = vi.spyOn(getPageContentTool, 'execute');
    delegateSpy.mockResolvedValue(okWithContent('line1\nline2\nline3'));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('context guard', () => {
    it('returns context_error without delegating when pageReadBudget is missing', async () => {
      const requestContext = buildRequestContext();
      // Intentionally do NOT set 'pageReadBudget'.

      const result = await invokeExecute({ pageId: 'p1' }, requestContext);

      expect(result.result).toBe('context_error');
      expect(delegateSpy).not.toHaveBeenCalled();
    });

    it('returns context_error without delegating when targetPageId is missing', async () => {
      const requestContext = new RequestContext<SummarizeRequestContextShape>();
      requestContext.set('pageReadBudget', buildBudget(60_000));

      const result = await invokeExecute({ pageId: 'p1' }, requestContext);

      expect(result.result).toBe('context_error');
      expect(delegateSpy).not.toHaveBeenCalled();
    });
  });

  describe('reads only the target page', () => {
    it.each([
      { pageId: 'other-page' },
      { pagePath: '/other-page' },
      { pageId: 'other-page', pagePath: '/other-page' },
    ])('reads the target page when the model asks for %o', async (input) => {
      const requestContext = buildRequestContext();
      requestContext.set('pageReadBudget', buildBudget(60_000));

      await invokeExecute(input, requestContext);

      expect(delegateSpy.mock.calls[0][0]).toMatchObject({ pageId: 'p1' });
    });
  });

  describe('budget boundary', () => {
    it('returns limit_exceeded without delegating when used already equals limit', async () => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(60_000, 60_000);
      requestContext.set('pageReadBudget', budget);

      const result = await invokeExecute({ pageId: 'p1' }, requestContext);

      expect(result.result).toBe('limit_exceeded');
      expect(delegateSpy).not.toHaveBeenCalled();
      expect(budget.used).toBe(60_000);
    });
  });

  describe('charging the budget in characters', () => {
    it('charges the characters of the returned content', async () => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(60_000);
      requestContext.set('pageReadBudget', budget);
      delegateSpy.mockResolvedValue(okWithContent('line1\nline2\nline3', true));

      const result = await invokeExecute(
        { pageId: 'p1', offset: 1 },
        requestContext,
      );

      expect(result).toEqual(okWithContent('line1\nline2\nline3', true));
      expect(budget.used).toBe('line1\nline2\nline3'.length);
    });

    it('charges a single very long line by its length, not as one line', async () => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(60_000);
      requestContext.set('pageReadBudget', budget);
      delegateSpy.mockResolvedValue(okWithContent('x'.repeat(10_000)));

      await invokeExecute({ pageId: 'p1', offset: 1 }, requestContext);

      expect(budget.used).toBe(10_000);
    });

    it('accumulates used across multiple calls', async () => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(60_000);
      requestContext.set('pageReadBudget', budget);
      delegateSpy.mockResolvedValueOnce(okWithContent('abc', true));
      delegateSpy.mockResolvedValueOnce(okWithContent('de', false));

      await invokeExecute({ pageId: 'p1', offset: 1 }, requestContext);
      await invokeExecute({ pageId: 'p1', offset: 4 }, requestContext);

      expect(budget.used).toBe(5);
    });

    it('charges an outline-only response by the outline as sent to the LLM', async () => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(60_000);
      requestContext.set('pageReadBudget', budget);
      delegateSpy.mockResolvedValue(okOutlineOnly());

      const result = await invokeExecute({ pageId: 'p1' }, requestContext);

      expect(result).toEqual(okOutlineOnly());
      expect(budget.used).toBe(
        JSON.stringify(okOutlineOnly().page.outline).length,
      );
    });

    it('stops repeated outline-only calls once the outline has used up the budget', async () => {
      const requestContext = buildRequestContext();
      const outlineChars = JSON.stringify(okOutlineOnly().page.outline).length;
      requestContext.set('pageReadBudget', buildBudget(outlineChars * 2));
      delegateSpy.mockResolvedValue(okOutlineOnly());

      await invokeExecute({ pageId: 'p1' }, requestContext);
      await invokeExecute({ pageId: 'p1' }, requestContext);
      const third = await invokeExecute({ pageId: 'p1' }, requestContext);

      expect(third.result).toBe('limit_exceeded');
      expect(delegateSpy).toHaveBeenCalledTimes(2);
    });

    it('does not charge a failure response', async () => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(60_000);
      requestContext.set('pageReadBudget', budget);
      delegateSpy.mockResolvedValue({
        result: 'not_found_or_forbidden' as const,
        reason: 'page not found or viewer is not permitted',
      });

      const result = await invokeExecute({ pageId: 'p1' }, requestContext);

      expect(result.result).toBe('not_found_or_forbidden');
      expect(budget.used).toBe(0);
    });
  });

  describe('the last read before the limit', () => {
    it('returns only the remaining room, marks more content, and fills the budget exactly', async () => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(100, 90);
      requestContext.set('pageReadBudget', budget);
      delegateSpy.mockResolvedValue(okWithContent('y'.repeat(500), false));

      const result = await invokeExecute(
        { pageId: 'p1', offset: 1 },
        requestContext,
      );

      expect(result).toMatchObject({
        result: 'ok',
        page: { content: 'y'.repeat(10), hasMore: true },
      });
      expect(budget.used).toBe(100);
      const next = await invokeExecute(
        { pageId: 'p1', offset: 2 },
        requestContext,
      );
      expect(next.result).toBe('limit_exceeded');
    });

    it('charges the outline first and cuts the body to what is left after it', async () => {
      const requestContext = buildRequestContext();
      const outline = [{ line: 1, level: 1, heading: 'Intro' }];
      const outlineChars = JSON.stringify(outline).length;
      const budget = buildBudget(outlineChars + 4);
      requestContext.set('pageReadBudget', budget);
      delegateSpy.mockResolvedValue({
        result: 'ok' as const,
        page: { ...okWithContent('abcdefgh').page, outline },
      });

      const result = await invokeExecute({ pageId: 'p1' }, requestContext);

      expect(result).toMatchObject({
        page: { content: 'abcd', hasMore: true, outline },
      });
      expect(budget.used).toBe(outlineChars + 4);
    });

    it('drops trailing outline entries that do not fit, never exceeding the limit', async () => {
      const requestContext = buildRequestContext();
      const outline = [1, 2, 3].map((line) => ({
        line,
        level: 2,
        heading: `Section ${line}`,
      }));
      const twoEntriesChars = JSON.stringify(outline.slice(0, 2)).length;
      const budget = buildBudget(twoEntriesChars + 5);
      requestContext.set('pageReadBudget', budget);
      delegateSpy.mockResolvedValue({
        result: 'ok' as const,
        page: { ...okOutlineOnly().page, outline },
      });

      const result = await invokeExecute({ pageId: 'p1' }, requestContext);

      expect(result).toMatchObject({
        page: { outline: outline.slice(0, 2) },
      });
      expect(budget.used).toBe(twoEntriesChars);
    });

    it('omits the outline when not even an empty one fits', async () => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(100, 99);
      requestContext.set('pageReadBudget', budget);
      delegateSpy.mockResolvedValue(okOutlineOnly());

      const result = await invokeExecute({ pageId: 'p1' }, requestContext);

      expect(result).toMatchObject({
        result: 'ok',
        page: { outline: undefined },
      });
      expect(budget.used).toBe(99);
    });

    it('does not split a surrogate pair when cutting the body', async () => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(3);
      requestContext.set('pageReadBudget', budget);
      delegateSpy.mockResolvedValue(okWithContent('ab😀cd'));

      const result = await invokeExecute(
        { pageId: 'p1', offset: 1 },
        requestContext,
      );

      expect(result).toMatchObject({
        page: { content: 'ab', hasMore: true },
      });
      expect(budget.used).toBe(2);
    });
  });

  describe('tracking whether the whole page reached the LLM', () => {
    const TOTAL_LINES = 1200;

    // What getPageContentTool returns for lines [offset, offset + 499].
    const okLines = (offset: number) => {
      const lastLine = Math.min(offset + 499, TOTAL_LINES);
      return {
        result: 'ok' as const,
        page: {
          pageId: 'p1',
          path: '/page1',
          totalLines: TOTAL_LINES,
          content: Array.from(
            { length: lastLine - offset + 1 },
            (_, i) => `l${offset + i}`,
          ).join('\n'),
          offset,
          limit: 500,
          hasMore: lastLine < TOTAL_LINES,
        },
      };
    };

    const readAll = async (
      offsets: readonly number[],
      requestContext: RequestContext<SummarizeRequestContextShape>,
    ): Promise<void> => {
      for (const offset of offsets) {
        delegateSpy.mockResolvedValueOnce(okLines(offset));
        // biome-ignore lint/performance/noAwaitInLoops: reads are sequential, as the agent makes them
        await invokeExecute({ pageId: 'p1', offset }, requestContext);
      }
    };

    it('reports full coverage once every line has been read', async () => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(60_000);
      requestContext.set('pageReadBudget', budget);

      await readAll([1, 501, 1001], requestContext);

      expect(isPartialCoverage(budget)).toBe(false);
    });

    it('reports partial coverage when the reads skipped part of the page before reaching its end', async () => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(60_000);
      requestContext.set('pageReadBudget', budget);

      await readAll([1, 701], requestContext);

      expect(isPartialCoverage(budget)).toBe(true);
    });

    it('reports partial coverage when the budget cut the last body', async () => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(100, 90);
      requestContext.set('pageReadBudget', budget);
      delegateSpy.mockResolvedValue(okWithContent('y'.repeat(500), false));

      await invokeExecute({ pageId: 'p1', offset: 1 }, requestContext);

      expect(isPartialCoverage(budget)).toBe(true);
    });

    it.each([
      [
        'a failure response',
        { result: 'not_found_or_forbidden' as const, reason: 'gone' },
      ],
      [
        'an outline-only response',
        {
          ...okOutlineOnly(),
          page: { ...okOutlineOnly().page, totalLines: TOTAL_LINES },
        },
      ],
    ])('keeps full coverage after %s', async (_label, response) => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(60_000);
      requestContext.set('pageReadBudget', budget);
      await readAll([1, 501, 1001], requestContext);
      delegateSpy.mockResolvedValueOnce(response);

      await invokeExecute({ pageId: 'p1' }, requestContext);

      expect(isPartialCoverage(budget)).toBe(false);
    });

    it('keeps full coverage after it answers limit_exceeded', async () => {
      const requestContext = buildRequestContext();
      const budget = buildBudget(60_000);
      requestContext.set('pageReadBudget', budget);
      await readAll([1, 501, 1001], requestContext);
      budget.used = budget.limit;

      const result = await invokeExecute(
        { pageId: 'p1', offset: 1 },
        requestContext,
      );

      expect(result.result).toBe('limit_exceeded');
      expect(isPartialCoverage(budget)).toBe(false);
    });
  });

  describe('never modifies getPageContentTool', () => {
    it('forwards the input with a 500-line limit and the same requestContext to the delegate', async () => {
      const requestContext = buildRequestContext();
      requestContext.set('pageReadBudget', buildBudget(1500));

      await invokeExecute({ pageId: 'p1', offset: 5 }, requestContext);

      expect(delegateSpy.mock.calls[0][0]).toEqual({
        pageId: 'p1',
        offset: 5,
        limit: 500,
      });
      expect(delegateSpy.mock.calls[0][1].requestContext).toBe(requestContext);
    });

    it('reads 500 lines even when the model asks for fewer', async () => {
      const requestContext = buildRequestContext();
      requestContext.set('pageReadBudget', buildBudget(1500));

      await invokeExecute(
        { pageId: 'p1', offset: 5, limit: 100 },
        requestContext,
      );

      expect(delegateSpy.mock.calls[0][0]).toMatchObject({ limit: 500 });
    });

    it('shares the exact same input schema instance as the wrapped tool', () => {
      expect(limitedGetPageContentTool.inputSchema).toBe(
        getPageContentTool.inputSchema,
      );
    });
  });
});
