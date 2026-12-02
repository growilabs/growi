import type { IUserHasId } from '@growi/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import type { SearchPagesInput } from '~/features/mastra/server/services/mastra-modules/tools/shared';
import { SupportedAction } from '~/interfaces/activity';
import { SORT_AXIS, SORT_ORDER } from '~/interfaces/search';
import type SearchService from '~/server/service/search';

import type { McpCallerContext } from '../caller-context';
import { searchPagesMcpTool } from './search-pages-tool';
import type { McpToolDeps } from './types';

const mocks = vi.hoisted(() => ({
  searchPages: vi.fn(),
  loggerError: vi.fn(),
}));

// The real barrel loads Mongoose models, so it is replaced wholesale.
vi.mock(
  '~/features/mastra/server/services/mastra-modules/tools/shared',
  () => ({
    searchPages: mocks.searchPages,
    searchPagesInputSchema: z.object({ query: z.string().min(1) }),
  }),
);

vi.mock('~/utils/logger', () => ({
  default: () => ({
    warn: vi.fn(),
    error: mocks.loggerError,
    debug: vi.fn(),
    info: vi.fn(),
  }),
}));

const user = mock<IUserHasId>({ _id: 'user1' });
const caller: McpCallerContext = {
  user,
  ip: '127.0.0.1',
  endpoint: '/_api/v3/mcp',
};
const searchService = mock<SearchService>();
const deps = mock<McpToolDeps>({ searchService });

const input: SearchPagesInput = {
  query: 'hello',
  limit: 10,
  sort: SORT_AXIS.RELATION_SCORE,
  order: SORT_ORDER.DESC,
};

describe('searchPagesMcpTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('declaration', () => {
    it('is the read-only search_pages tool recorded as the search action', () => {
      expect(searchPagesMcpTool.name).toBe('search_pages');
      expect(searchPagesMcpTool.title).toBe('Search GROWI pages');
      expect(searchPagesMcpTool.action).toBe(
        SupportedAction.ACTION_MCP_TOOL_SEARCH_PAGES,
      );
      expect(searchPagesMcpTool.annotations.readOnlyHint).toBe(true);
      expect(searchPagesMcpTool.annotations.openWorldHint).toBe(false);
    });

    it('points the client at get_page_content for reading a body', () => {
      expect(searchPagesMcpTool.description).toContain('get_page_content');
    });

    it('validates its fallback output against its output schema', () => {
      expect(
        searchPagesMcpTool.outputSchema.safeParse(
          searchPagesMcpTool.fallbackOutput,
        ).success,
      ).toBe(true);
      expect(searchPagesMcpTool.fallbackOutput.result).toBe('search_failed');
    });
  });

  describe('run', () => {
    it('forwards the caller user, the search service and the input', async () => {
      mocks.searchPages.mockResolvedValue({
        kind: 'ok',
        hits: [],
        totalCount: 0,
      });

      await searchPagesMcpTool.run(caller, input, deps);

      expect(mocks.searchPages).toHaveBeenCalledWith(
        { user, searchService },
        input,
      );
    });

    it('returns each page id, path and snippet with the total count', async () => {
      mocks.searchPages.mockResolvedValue({
        kind: 'ok',
        hits: [
          { pageId: 'p1', pagePath: '/a', snippet: 'about <b>hello</b>' },
          { pageId: 'p2', pagePath: '/b' },
        ],
        totalCount: 42,
      });

      const output = await searchPagesMcpTool.run(caller, input, deps);

      expect(output).toEqual({
        result: 'ok',
        hits: [
          { pageId: 'p1', pagePath: '/a', snippet: 'about <b>hello</b>' },
          { pageId: 'p2', pagePath: '/b' },
        ],
        totalCount: 42,
      });
      expect(searchPagesMcpTool.outputSchema.safeParse(output).success).toBe(
        true,
      );
    });

    it('treats zero hits as a successful result with an empty list', async () => {
      mocks.searchPages.mockResolvedValue({
        kind: 'ok',
        hits: [],
        totalCount: 0,
      });

      const output = await searchPagesMcpTool.run(caller, input, deps);

      expect(output).toEqual({ result: 'ok', hits: [], totalCount: 0 });
      expect(searchPagesMcpTool.outputSchema.safeParse(output).success).toBe(
        true,
      );
    });

    it('returns a fixed search_unavailable message when search is not configured', async () => {
      mocks.searchPages.mockResolvedValue({ kind: 'search_unavailable' });

      const output = await searchPagesMcpTool.run(caller, input, deps);

      expect(output.result).toBe('search_unavailable');
      expect(output).toHaveProperty('message');
      expect(searchPagesMcpTool.outputSchema.safeParse(output).success).toBe(
        true,
      );
    });

    it('returns search_failed without leaking the exception text, and logs the cause', async () => {
      const cause = new Error('mongodb://secret-host:27017 exploded');
      mocks.searchPages.mockResolvedValue({ kind: 'failed', cause });

      const output = await searchPagesMcpTool.run(caller, input, deps);

      expect(output).toEqual(searchPagesMcpTool.fallbackOutput);
      expect(output.result).toBe('search_failed');
      expect(JSON.stringify(output)).not.toContain('secret-host');
      expect(JSON.stringify(output)).not.toContain('exploded');
      expect(searchPagesMcpTool.outputSchema.safeParse(output).success).toBe(
        true,
      );
      expect(mocks.loggerError).toHaveBeenCalled();
    });
  });

  describe('outputSchema', () => {
    it('rejects an ok output without a total count', () => {
      expect(
        searchPagesMcpTool.outputSchema.safeParse({ result: 'ok', hits: [] })
          .success,
      ).toBe(false);
    });

    it('rejects an unknown result', () => {
      expect(
        searchPagesMcpTool.outputSchema.safeParse({
          result: 'nope',
          message: 'x',
        }).success,
      ).toBe(false);
    });
  });
});
