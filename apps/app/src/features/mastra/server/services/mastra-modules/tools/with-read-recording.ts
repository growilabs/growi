import type { RequestContext } from '@mastra/core/request-context';

import type { ReadEntry } from '~/features/change-proposal-ai/server';
import { recordReads } from '~/features/change-proposal-ai/server';
import loggerFactory from '~/utils/logger';

import type { MastraRequestContextShape } from '../types/request-context';
import type { FullTextSearchToolOutput } from './full-text-search-tool';
import type { GetPageContentToolOutput } from './get-page-content-tool';

const logger = loggerFactory('growi:tools:with-read-recording');

export type ReadExtractor<TOut> = (output: TOut) => readonly ReadEntry[];

export const extractSearchReads: ReadExtractor<FullTextSearchToolOutput> = (
  output,
) => {
  if (output.result !== 'ok') {
    return [];
  }
  return output.hits.map((hit) => ({
    pageId: hit.pageId,
    path: hit.pagePath,
    via: 'search' as const,
  }));
};

export const extractContentReads: ReadExtractor<GetPageContentToolOutput> = (
  output,
) => {
  if (output.result !== 'ok') {
    return [];
  }
  return [
    { pageId: output.page.pageId, path: output.page.path, via: 'content' },
  ];
};

type ReadToolExecute = (
  inputData: never,
  context: { requestContext?: unknown },
) => Promise<unknown>;

type GrowiReadTool = { execute?: ReadToolExecute };

const isOkOutput = (output: unknown): boolean =>
  typeof output === 'object' &&
  output != null &&
  (output as { result?: unknown }).result === 'ok';

/**
 * Returns a copy of the read tool whose execute also records the pages the
 * result exposed. The tool's id, description, schemas and output stay as they
 * were; recording never throws and never changes the returned value.
 */
export const withReadRecording = <TTool extends GrowiReadTool, TOut>(
  tool: TTool,
  extract: ReadExtractor<TOut>,
): TTool => {
  const original = tool.execute;
  if (original == null) {
    return tool;
  }

  const execute = async (
    inputData: never,
    context: { requestContext?: unknown },
  ): Promise<unknown> => {
    const output = await original.call(tool, inputData, context);

    const recording = (
      context.requestContext as
        | RequestContext<MastraRequestContextShape>
        | undefined
    )?.get('readRecording');
    if (recording == null || !isOkOutput(output)) {
      return output;
    }

    try {
      const entries = extract(output as TOut);
      if (entries.length > 0) {
        const { ok } = await recordReads(recording.threadId, entries);
        if (!ok) {
          recording.isComplete = false;
        }
      }
    } catch (err) {
      logger.error('failed to record the pages read by a tool', err);
      recording.isComplete = false;
    }
    return output;
  };

  // Object.assign keeps the tool's prototype and own properties (id, schemas, ...)
  return Object.assign(Object.create(Object.getPrototypeOf(tool)), tool, {
    execute,
  });
};
