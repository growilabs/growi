import type { IUserHasId } from '@growi/core';
import { RequestContext } from '@mastra/core/request-context';
import { mock } from 'vitest-mock-extended';

import type { ChangeProposalService } from '~/features/change-proposal/server';
import type { ProposeChangesToolOutput } from '~/features/change-proposal-ai/interfaces';

import type {
  ChangeProposalRunContext,
  MastraRequestContextShape,
} from '../types/request-context';
import {
  MAX_OPERATIONS_PER_CALL,
  proposeChangesTool,
} from './propose-changes-tool';

vi.mock('~/utils/logger', () => ({
  default: () => ({
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
  }),
}));

const mocks = vi.hoisted(() => ({ proposeChanges: vi.fn() }));
vi.mock('~/features/change-proposal-ai/server', () => ({
  proposeChanges: mocks.proposeChanges,
}));

type ValidationFailure = { error: true; validationErrors: unknown };

const user = mock<IUserHasId>();
const runContext = mock<ChangeProposalRunContext>({
  threadId: 'thread-1',
  runId: 'run-1',
  modelLabel: 'model-x',
  coreService: mock<ChangeProposalService>(),
});

const buildRequestContext = (opts: { withProposal?: boolean } = {}) => {
  const requestContext = new RequestContext<MastraRequestContextShape>();
  requestContext.set('user', user);
  if (opts.withProposal ?? true) {
    requestContext.set('changeProposal', runContext);
  }
  return requestContext;
};

// The runtime's `execute` signature is loose, so the casts are confined here.
const invoke = async (
  inputData: unknown,
  requestContext: RequestContext<MastraRequestContextShape>,
): Promise<ProposeChangesToolOutput | ValidationFailure> => {
  // biome-ignore lint/style/noNonNullAssertion: createTool always wires execute
  const result = await proposeChangesTool.execute!(
    inputData as never,
    { requestContext } as never,
  );
  return result as ProposeChangesToolOutput | ValidationFailure;
};

const isValidationFailure = (
  r: ProposeChangesToolOutput | ValidationFailure,
): r is ValidationFailure => 'error' in r && r.error === true;

const editOp = {
  type: 'edit',
  pagePath: '/a',
  edits: [{ oldString: 'x', newString: 'y' }],
};
const validInput = { summary: 'fix typo', operations: [editOp] };

describe('proposeChangesTool', () => {
  beforeEach(() => {
    mocks.proposeChanges.mockReset();
  });

  describe('input validation', () => {
    it.each([
      ['an empty summary', { ...validInput, summary: '' }],
      [
        'a summary over 500 characters',
        { ...validInput, summary: 'a'.repeat(501) },
      ],
      ['no operations', { ...validInput, operations: [] }],
      [
        `more than ${MAX_OPERATIONS_PER_CALL} operations`,
        {
          ...validInput,
          operations: Array.from(
            { length: MAX_OPERATIONS_PER_CALL + 1 },
            () => editOp,
          ),
        },
      ],
      [
        'an edit without any edits',
        { ...validInput, operations: [{ ...editOp, edits: [] }] },
      ],
      [
        'an edit that sends a whole body and no edits (unknown body is stripped, edits is missing)',
        {
          ...validInput,
          operations: [{ type: 'edit', pagePath: '/a', body: 'whole' }],
        },
      ],
      [
        'an edit with neither pageId nor pagePath',
        { ...validInput, operations: [{ ...editOp, pagePath: undefined }] },
      ],
      [
        'a move with neither pageId nor pagePath',
        { ...validInput, operations: [{ type: 'move', toPath: '/b' }] },
      ],
      [
        'an object pageId',
        {
          ...validInput,
          operations: [
            { ...editOp, pagePath: undefined, pageId: { $ne: null } },
          ],
        },
      ],
      [
        'an object pagePath',
        {
          ...validInput,
          operations: [{ ...editOp, pagePath: { $regex: '.*' } }],
        },
      ],
      [
        'an object create path',
        {
          ...validInput,
          operations: [{ type: 'create', path: { $ne: null }, body: 'b' }],
        },
      ],
    ])('rejects %s before running', async (_label, input) => {
      const result = await invoke(input, buildRequestContext());

      expect(isValidationFailure(result)).toBe(true);
      expect(mocks.proposeChanges).not.toHaveBeenCalled();
    });

    it('accepts exactly the maximum number of operations', async () => {
      mocks.proposeChanges.mockResolvedValue({
        result: 'proposed',
        proposalId: 'p',
        operations: [],
      });
      const operations = Array.from(
        { length: MAX_OPERATIONS_PER_CALL },
        () => editOp,
      );

      const result = await invoke(
        { ...validInput, operations },
        buildRequestContext(),
      );

      expect(isValidationFailure(result)).toBe(false);
      expect(mocks.proposeChanges).toHaveBeenCalledTimes(1);
    });
  });

  describe('context guard', () => {
    it('returns context_error without calling proposeChanges when the user is missing', async () => {
      const requestContext = new RequestContext<MastraRequestContextShape>();
      requestContext.set('changeProposal', runContext);

      const result = await invoke(validInput, requestContext);

      expect(result).toMatchObject({ result: 'context_error' });
      expect(mocks.proposeChanges).not.toHaveBeenCalled();
    });

    it('returns context_error without calling proposeChanges when the run context is missing', async () => {
      const result = await invoke(
        validInput,
        buildRequestContext({ withProposal: false }),
      );

      expect(result).toMatchObject({ result: 'context_error' });
      expect(mocks.proposeChanges).not.toHaveBeenCalled();
    });
  });

  describe('delegation', () => {
    it('passes the run context and the mapped operations to proposeChanges and returns its result unchanged', async () => {
      const output: ProposeChangesToolOutput = {
        result: 'rejected',
        code: 'edit-failed',
        operationIndex: 1,
        detail: 'not found',
      };
      mocks.proposeChanges.mockResolvedValue(output);

      const result = await invoke(
        {
          summary: 'do things',
          operations: [
            editOp,
            {
              type: 'edit',
              pageId: 'id1',
              edits: [{ oldString: 'a', newString: 'b', replaceAll: true }],
            },
            { type: 'create', path: '/new', body: 'hello' },
            { type: 'move', pagePath: '/a', toPath: '/b' },
          ],
        },
        buildRequestContext(),
      );

      expect(result).toBe(output);
      const [input, ctx] = mocks.proposeChanges.mock.calls[0];
      expect(input).toEqual({
        summary: 'do things',
        operations: [
          { type: 'edit', target: { path: '/a' }, edits: editOp.edits },
          {
            type: 'edit',
            target: { pageId: 'id1' },
            edits: [{ oldString: 'a', newString: 'b', replaceAll: true }],
          },
          { type: 'create', path: '/new', body: 'hello' },
          { type: 'move', target: { path: '/a' }, toPath: '/b' },
        ],
      });
      expect(ctx).toMatchObject({
        requester: user,
        threadId: 'thread-1',
        runId: 'run-1',
        modelLabel: 'model-x',
        coreService: runContext.coreService,
      });
    });

    it('uses pageId when both pageId and pagePath are given', async () => {
      mocks.proposeChanges.mockResolvedValue({
        result: 'proposed',
        proposalId: 'p',
        operations: [],
      });

      await invoke(
        {
          ...validInput,
          operations: [{ ...editOp, pageId: 'id1', pagePath: '/a' }],
        },
        buildRequestContext(),
      );

      expect(mocks.proposeChanges.mock.calls[0][0].operations[0]).toMatchObject(
        { target: { pageId: 'id1' } },
      );
    });

    it('treats the read record as incomplete when the run has no read recording', async () => {
      mocks.proposeChanges.mockResolvedValue({
        result: 'proposed',
        proposalId: 'p',
        operations: [],
      });

      await invoke(validInput, buildRequestContext());

      expect(mocks.proposeChanges.mock.calls[0][1]).toMatchObject({
        isReadRecordCompleteInRun: false,
      });
    });

    it('reports the read record as complete when the run recording is complete', async () => {
      mocks.proposeChanges.mockResolvedValue({
        result: 'proposed',
        proposalId: 'p',
        operations: [],
      });
      const requestContext = buildRequestContext();
      requestContext.set('readRecording', {
        threadId: 'thread-1',
        isComplete: true,
      });

      await invoke(validInput, requestContext);

      expect(mocks.proposeChanges.mock.calls[0][1]).toMatchObject({
        isReadRecordCompleteInRun: true,
      });
    });

    it('returns a rejected result value instead of throwing when proposeChanges throws', async () => {
      mocks.proposeChanges.mockRejectedValue(new Error('db down'));

      const result = await invoke(validInput, buildRequestContext());

      expect(result).toMatchObject({
        result: 'rejected',
        code: 'core-unexpected-error',
      });
      expect(JSON.stringify(result)).not.toContain('db down');
    });
  });
});
