import type { RequestContext } from '@mastra/core/request-context';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

import type { ProposeChangesToolOutput } from '~/features/change-proposal-ai/interfaces';
import type { RawOperation } from '~/features/change-proposal-ai/server';
import { proposeChanges } from '~/features/change-proposal-ai/server';
import loggerFactory from '~/utils/logger';

import type { MastraRequestContextShape } from '../types/request-context';

const logger = loggerFactory('growi:tools:propose-changes-tool');

type TypedRequestContext = RequestContext<MastraRequestContextShape>;

export const MAX_OPERATIONS_PER_CALL = 20;
const MAX_EDITS_PER_OPERATION = 20;
const MAX_SUMMARY_LENGTH = 500;

// pageId and path flow into Mongo queries, so the schema must guarantee plain strings.
const pageTargetShape = {
  pageId: z
    .string()
    .optional()
    .describe('MongoDB ObjectId of the page. Give this or pagePath.'),
  pagePath: z
    .string()
    .optional()
    .describe('Page path starting with "/". Give this or pageId.'),
};

const hasPageTarget = (op: { pageId?: string; pagePath?: string }) =>
  op.pageId != null || op.pagePath != null;
const pageTargetMessage = { message: 'Either pageId or pagePath is required' };

const editSchema = z.object({
  oldString: z
    .string()
    .describe(
      'Exact text to replace, copied verbatim from the page body you read. Must be unique in the page unless replaceAll is true.',
    ),
  newString: z.string().describe('Replacement text.'),
  replaceAll: z
    .boolean()
    .optional()
    .describe('Replace every occurrence of oldString.'),
});

const operationSchema = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('edit'),
      ...pageTargetShape,
      edits: z
        .array(editSchema)
        .min(1)
        .max(MAX_EDITS_PER_OPERATION)
        .describe(
          'Ordered replacement instructions applied to the current body. Never send the whole body.',
        ),
    })
    .refine(hasPageTarget, pageTargetMessage),
  z.object({
    type: z.literal('create'),
    path: z.string().describe('Path of the new page, starting with "/".'),
    body: z.string().describe('Markdown body of the new page.'),
  }),
  z
    .object({
      type: z.literal('move'),
      ...pageTargetShape,
      toPath: z.string().describe('New path of the page, starting with "/".'),
    })
    .refine(hasPageTarget, pageTargetMessage),
]);

const inputSchema = z.object({
  summary: z
    .string()
    .min(1)
    .max(MAX_SUMMARY_LENGTH)
    .describe('What changes and why, shown to the person who requested it.'),
  operations: z
    .array(operationSchema)
    .min(1)
    .max(MAX_OPERATIONS_PER_CALL)
    .describe(
      `Changes to propose as one change proposal (1 to ${MAX_OPERATIONS_PER_CALL}).`,
    ),
});

type ParsedOperation = z.infer<typeof operationSchema>;

// The schema guarantees at least one of pageId / pagePath; pageId wins when both are given.
const toPageRef = (op: { pageId?: string; pagePath?: string }) =>
  op.pageId != null ? { pageId: op.pageId } : { path: op.pagePath as string };

const toRawOperation = (op: ParsedOperation): RawOperation => {
  switch (op.type) {
    case 'edit':
      return { type: 'edit', target: toPageRef(op), edits: op.edits };
    case 'create':
      return { type: 'create', path: op.path, body: op.body };
    case 'move':
      return { type: 'move', target: toPageRef(op), toPath: op.toPath };
  }
};

export const proposeChangesTool = createTool({
  id: 'propose-changes-tool',
  description:
    'Propose changes to wiki pages as a change proposal that the requesting user reviews and approves. ' +
    'Supports editing existing pages (by replacement instructions only), creating pages, and moving a page. ' +
    'Never changes a page directly. Returns whether the proposal was created, held for the requester to confirm, or rejected with a reason you can fix and retry.',
  inputSchema,

  execute: async (inputData, context): Promise<ProposeChangesToolOutput> => {
    const ctx = context.requestContext as TypedRequestContext | undefined;
    const user = ctx?.get('user');
    const changeProposal = ctx?.get('changeProposal');

    if (user == null || changeProposal == null) {
      logger.warn('propose-changes-tool: missing context in requestContext');
      return {
        result: 'context_error',
        reason: 'change proposal context missing in requestContext',
      };
    }

    try {
      return await proposeChanges(
        {
          summary: inputData.summary,
          operations: inputData.operations.map(toRawOperation),
        },
        {
          requester: user,
          threadId: changeProposal.threadId,
          runId: changeProposal.runId,
          userText: changeProposal.userText,
          enabledOperationTypes: changeProposal.enabledOperationTypes,
          isReadRecordCompleteInRun:
            ctx?.get('readRecording')?.isComplete ?? false,
          modelLabel: changeProposal.modelLabel,
          request: changeProposal.request,
          ...(changeProposal.basedOn == null
            ? {}
            : { basedOn: changeProposal.basedOn }),
          coreService: changeProposal.coreService,
        },
      );
    } catch (err) {
      logger.error('propose-changes-tool: unexpected error', err);
      return {
        result: 'rejected',
        code: 'core-unexpected-error',
        detail: 'An unexpected error occurred while creating the proposal.',
      };
    }
  },
});
