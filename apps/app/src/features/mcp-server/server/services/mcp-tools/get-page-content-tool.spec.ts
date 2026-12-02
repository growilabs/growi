import type { IUserHasId } from '@growi/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';
import { z } from 'zod';

import type {
  PageContent,
  ReadPageContentInput,
} from '~/features/mastra/server/services/mastra-modules/tools/shared';
import { SupportedAction } from '~/interfaces/activity';

import type { McpCallerContext } from '../caller-context';
import { getPageContentMcpTool } from './get-page-content-tool';
import type { McpToolDeps } from './types';

const mocks = vi.hoisted(() => ({
  readPageContent: vi.fn(),
  loggerError: vi.fn(),
}));

// The real barrel loads Mongoose models, so it is replaced wholesale.
vi.mock(
  '~/features/mastra/server/services/mastra-modules/tools/shared',
  () => ({
    readPageContent: mocks.readPageContent,
    readPageContentInputSchema: z.object({ pageId: z.string().optional() }),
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
const deps = mock<McpToolDeps>();

const input: ReadPageContentInput = { pageId: 'p1', limit: 200 };

const page: PageContent = {
  pageId: 'p1',
  path: '/a',
  updatedAt: '2026-01-01T00:00:00.000Z',
  totalLines: 3,
  content: '# t\nbody\n',
  offset: 1,
  limit: 200,
  hasMore: false,
  outline: [{ line: 1, level: 1, heading: 't' }],
};

const isValid = (output: unknown): boolean =>
  getPageContentMcpTool.outputSchema.safeParse(output).success;

describe('getPageContentMcpTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('declaration', () => {
    it('is the read-only get_page_content tool recorded as the page-content action', () => {
      expect(getPageContentMcpTool.name).toBe('get_page_content');
      expect(getPageContentMcpTool.title).toBe('Get GROWI page content');
      expect(getPageContentMcpTool.action).toBe(
        SupportedAction.ACTION_MCP_TOOL_GET_PAGE_CONTENT,
      );
      expect(getPageContentMcpTool.annotations.readOnlyHint).toBe(true);
      expect(getPageContentMcpTool.annotations.openWorldHint).toBe(false);
    });

    it('points the client at search_pages for finding a page', () => {
      expect(getPageContentMcpTool.description).toContain('search_pages');
    });

    it('validates its fallback output against its output schema', () => {
      expect(isValid(getPageContentMcpTool.fallbackOutput)).toBe(true);
      expect(getPageContentMcpTool.fallbackOutput.result).toBe(
        'not_found_or_forbidden',
      );
    });
  });

  describe('run', () => {
    it('forwards the caller user and the input', async () => {
      mocks.readPageContent.mockResolvedValue({ kind: 'ok', page });

      await getPageContentMcpTool.run(caller, input, deps);

      expect(mocks.readPageContent).toHaveBeenCalledWith({ user }, input);
    });

    it('returns the page when it is readable', async () => {
      mocks.readPageContent.mockResolvedValue({ kind: 'ok', page });

      const output = await getPageContentMcpTool.run(caller, input, deps);

      expect(output).toEqual({ result: 'ok', page });
      expect(isValid(output)).toBe(true);
    });

    it('returns an outline-mode page that has no content fields', async () => {
      const outlinePage: PageContent = {
        pageId: 'p1',
        path: '/a',
        totalLines: 900,
        outline: [{ line: 5, level: 2, heading: 'h' }],
      };
      mocks.readPageContent.mockResolvedValue({
        kind: 'ok',
        page: outlinePage,
      });

      const output = await getPageContentMcpTool.run(caller, input, deps);

      expect(output).toEqual({ result: 'ok', page: outlinePage });
      expect(isValid(output)).toBe(true);
    });

    it('returns a fixed not_found_or_forbidden message', async () => {
      mocks.readPageContent.mockResolvedValue({
        kind: 'not_found_or_forbidden',
      });

      const output = await getPageContentMcpTool.run(caller, input, deps);

      expect(output.result).toBe('not_found_or_forbidden');
      expect(output).toHaveProperty('message');
      expect(isValid(output)).toBe(true);
    });

    it('returns missing_input as a result, not as an exception', async () => {
      mocks.readPageContent.mockResolvedValue({ kind: 'missing_input' });

      const output = await getPageContentMcpTool.run(caller, input, deps);

      expect(output.result).toBe('missing_input');
      expect(output).toHaveProperty('message');
      expect(isValid(output)).toBe(true);
    });

    it('returns exactly the not_found_or_forbidden output for a failure, so an error cannot reveal page existence', async () => {
      mocks.readPageContent.mockResolvedValue({
        kind: 'not_found_or_forbidden',
      });
      const notFound = await getPageContentMcpTool.run(caller, input, deps);

      mocks.readPageContent.mockResolvedValue({
        kind: 'failed',
        cause: new Error('mongodb://secret-host:27017 exploded'),
      });
      const failed = await getPageContentMcpTool.run(caller, input, deps);

      expect(failed).toEqual(notFound);
      expect(failed).toEqual(getPageContentMcpTool.fallbackOutput);
      expect(isValid(failed)).toBe(true);
    });

    it('does not leak the exception text for a failure, and logs the cause', async () => {
      mocks.readPageContent.mockResolvedValue({
        kind: 'failed',
        cause: new Error('mongodb://secret-host:27017 exploded'),
      });

      const output = await getPageContentMcpTool.run(caller, input, deps);

      expect(JSON.stringify(output)).not.toContain('secret-host');
      expect(JSON.stringify(output)).not.toContain('exploded');
      expect(mocks.loggerError).toHaveBeenCalled();
    });
  });

  describe('outputSchema', () => {
    it('rejects an ok output without a page', () => {
      expect(isValid({ result: 'ok' })).toBe(false);
    });

    it('rejects an ok page without a total line count', () => {
      expect(
        isValid({ result: 'ok', page: { pageId: 'p1', path: '/a' } }),
      ).toBe(false);
    });

    it('rejects an unknown result', () => {
      expect(isValid({ result: 'nope', message: 'x' })).toBe(false);
    });
  });
});
