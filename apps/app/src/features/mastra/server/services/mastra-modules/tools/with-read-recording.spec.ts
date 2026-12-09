import { RequestContext } from '@mastra/core/request-context';
import { createTool } from '@mastra/core/tools';
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { z } from 'zod';

import type { MastraRequestContextShape } from '../types/request-context';
import {
  extractContentReads,
  extractSearchReads,
  type ReadExtractor,
  withReadRecording,
} from './with-read-recording';

vi.mock('~/utils/logger', () => ({
  default: () => ({
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
  }),
}));

const mocks = vi.hoisted(() => ({ recordReads: vi.fn() }));
vi.mock('~/features/change-proposal-ai/server', () => ({
  recordReads: mocks.recordReads,
}));

const outputSchema = z.object({ result: z.string() });

const makeTool = (output: { result: string }) =>
  createTool({
    id: 'dummy-read-tool',
    description: 'dummy',
    inputSchema: z.object({}),
    outputSchema,
    execute: async () => output,
  });

const makeContext = (recording?: { threadId: string; isComplete: boolean }) => {
  const requestContext = new RequestContext<MastraRequestContextShape>();
  if (recording != null) {
    requestContext.set('readRecording', recording);
  }
  return { requestContext };
};

const entries = (pageId: string) => [
  { pageId, path: `/${pageId}`, via: 'search' as const },
];

describe('withReadRecording', () => {
  beforeEach(() => {
    mocks.recordReads.mockReset();
    mocks.recordReads.mockResolvedValue({ ok: true });
  });

  it('returns the same output as the unwrapped tool and keeps the tool definition', async () => {
    const tool = makeTool({ result: 'ok' });
    const wrapped = withReadRecording(tool, () => entries('p1'));
    const ctx = makeContext({ threadId: 't1', isComplete: true });

    // biome-ignore lint/suspicious/noExplicitAny: calling Mastra's execute with a minimal context
    const run = (t: typeof tool) => (t.execute as any)({}, ctx);
    expect(await run(wrapped)).toEqual(await run(tool));
    expect(wrapped.id).toBe(tool.id);
    expect(wrapped.description).toBe(tool.description);
    expect(wrapped.inputSchema).toBe(tool.inputSchema);
    expect(wrapped.outputSchema).toBe(tool.outputSchema);
  });

  it('records the extracted pages for a successful result when readRecording is set', async () => {
    const wrapped = withReadRecording(makeTool({ result: 'ok' }), () =>
      entries('p1'),
    );
    const recording = { threadId: 't1', isComplete: true };

    // biome-ignore lint/suspicious/noExplicitAny: calling Mastra's execute with a minimal context
    await (wrapped.execute as any)({}, makeContext(recording));

    expect(mocks.recordReads).toHaveBeenCalledWith('t1', entries('p1'));
    expect(recording.isComplete).toBe(true);
  });

  it('marks the run incomplete without changing the output when recording reports failure', async () => {
    mocks.recordReads.mockResolvedValue({ ok: false });
    const tool = makeTool({ result: 'ok' });
    const wrapped = withReadRecording(tool, () => entries('p1'));
    const recording = { threadId: 't1', isComplete: true };

    // biome-ignore lint/suspicious/noExplicitAny: calling Mastra's execute with a minimal context
    const output = await (wrapped.execute as any)({}, makeContext(recording));

    expect(output).toEqual({ result: 'ok' });
    expect(recording.isComplete).toBe(false);
  });

  it('marks the run incomplete without throwing when recording throws', async () => {
    mocks.recordReads.mockRejectedValue(new Error('db down'));
    const wrapped = withReadRecording(makeTool({ result: 'ok' }), () =>
      entries('p1'),
    );
    const recording = { threadId: 't1', isComplete: true };

    // biome-ignore lint/suspicious/noExplicitAny: calling Mastra's execute with a minimal context
    const output = await (wrapped.execute as any)({}, makeContext(recording));

    expect(output).toEqual({ result: 'ok' });
    expect(recording.isComplete).toBe(false);
  });

  it('does not record when the run has no readRecording', async () => {
    const wrapped = withReadRecording(makeTool({ result: 'ok' }), () =>
      entries('p1'),
    );

    // biome-ignore lint/suspicious/noExplicitAny: calling Mastra's execute with a minimal context
    const output = await (wrapped.execute as any)({}, makeContext());

    expect(output).toEqual({ result: 'ok' });
    expect(mocks.recordReads).not.toHaveBeenCalled();
  });

  it('does not record when the tool result is not a success', async () => {
    const wrapped = withReadRecording(makeTool({ result: 'error' }), () =>
      entries('p1'),
    );
    const recording = { threadId: 't1', isComplete: true };

    // biome-ignore lint/suspicious/noExplicitAny: calling Mastra's execute with a minimal context
    await (wrapped.execute as any)({}, makeContext(recording));

    expect(mocks.recordReads).not.toHaveBeenCalled();
    expect(recording.isComplete).toBe(true);
  });
});

describe('extractSearchReads', () => {
  it('returns every hit as a search read', () => {
    expect(
      extractSearchReads({
        result: 'ok',
        hits: [
          { pageId: 'a', pagePath: '/a', snippet: 'x' },
          { pageId: 'b', pagePath: '/b' },
        ],
        totalCount: 2,
      }),
    ).toEqual([
      { pageId: 'a', path: '/a', via: 'search' },
      { pageId: 'b', path: '/b', via: 'search' },
    ]);
  });

  it('returns nothing for a failed result', () => {
    expect(extractSearchReads({ result: 'error', reason: 'x' })).toEqual([]);
  });
});

describe('withReadRecording extractor type', () => {
  // Compile-time only: the type check fails if the extractor is not tied to
  // the wrapped tool's output.
  it('takes an extractor of the wrapped tool output', () => {
    expectTypeOf(withReadRecording<ReturnType<typeof makeTool>>)
      .parameter(1)
      .toEqualTypeOf<ReadExtractor<{ result: string }>>();
  });
});

describe('extractContentReads', () => {
  it('returns the read page as a content read', () => {
    expect(
      extractContentReads({
        result: 'ok',
        page: { pageId: 'a', path: '/a', totalLines: 3 },
      }),
    ).toEqual([{ pageId: 'a', path: '/a', via: 'content' }]);
  });

  it('returns nothing for a failed result', () => {
    expect(
      extractContentReads({ result: 'not_found_or_forbidden', reason: 'x' }),
    ).toEqual([]);
  });
});
