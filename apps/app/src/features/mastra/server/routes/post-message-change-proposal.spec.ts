import type { IUserHasId } from '@growi/core';
import { mock } from 'vitest-mock-extended';

import type { ChangeProposalService } from '~/features/change-proposal/server';

const {
  startLedger,
  markIncompleteIfExists,
  readChangeProposalSettings,
  extractAccessToken,
  findUserByApiToken,
  findUserIdByToken,
} = vi.hoisted(() => ({
  startLedger: vi.fn(),
  markIncompleteIfExists: vi.fn(),
  readChangeProposalSettings: vi.fn(),
  extractAccessToken: vi.fn<() => string | null>(),
  findUserByApiToken: vi.fn(),
  findUserIdByToken: vi.fn(),
}));

// The real barrel loads Prisma models; the decision itself stays real.
vi.mock('~/features/change-proposal-ai/server', async () => {
  const { decideWriteCapability } = await import(
    '~/features/change-proposal-ai/server/services/write-capability'
  );
  return { decideWriteCapability, startLedger, markIncompleteIfExists };
});
vi.mock('~/features/change-proposal/server', () => ({
  MODEL_LABEL_MAX_CODE_POINTS: 100,
  readChangeProposalSettings,
}));
vi.mock(
  '~/server/middlewares/access-token-parser/extract-access-token',
  () => ({ extractAccessToken }),
);
vi.mock('~/server/models/access-token', () => ({
  AccessToken: { findUserIdByToken },
}));
vi.mock('mongoose', () => ({
  default: { model: () => ({ findUserByApiToken }) },
}));
vi.mock('../services/ai-sdk-modules/resolve-model-display-name', () => ({
  buildModelDisplayNameResolver: () =>
    Promise.resolve((_provider: string, modelId: string) => modelId),
}));
vi.mock('~/utils/logger', () => ({
  default: () => ({
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  }),
}));

import { prepareChangeProposalRun } from './post-message-change-proposal';

const user = mock<IUserHasId>({ readOnly: false });
user._id = mock<IUserHasId['_id']>();
user._id.toString = () => 'user-1';

const prepare = () =>
  prepareChangeProposalRun({
    req: mock<Parameters<typeof prepareChangeProposalRun>[0]['req']>({
      user,
    }),
    thread: { id: 'thread-1', createdAt: new Date() },
    runStartedAt: new Date(),
    messages: [{ role: 'user', parts: [{ type: 'text', text: 'edit /a' }] }],
    proposalBase: undefined,
    effectiveModelKey: 'openai/gpt-4o',
    getCoreService: () => mock<ChangeProposalService>(),
  });

const settingsWith = (isEnabled: boolean) => ({
  isEnabled,
  enabledOperationTypes: new Set(['edit']),
});

beforeEach(() => {
  vi.clearAllMocks();
  startLedger.mockResolvedValue(undefined);
  markIncompleteIfExists.mockResolvedValue(undefined);
  // A session request: no token
  extractAccessToken.mockReturnValue(null);
});

describe('prepareChangeProposalRun — ledger failures do not stop the chat', () => {
  it('still offers the write tool, with the run marked as not completely recorded, when starting the ledger fails', async () => {
    readChangeProposalSettings.mockReturnValue(settingsWith(true));
    startLedger.mockRejectedValue(new Error('db down'));

    const setup = await prepare();

    expect(setup.readRecording).toEqual({
      threadId: 'thread-1',
      isComplete: false,
    });
    expect(setup.changeProposal).toBeDefined();
    expect(setup.maxSteps).toBe(20);
  });

  it('records the run as complete when the ledger starts', async () => {
    readChangeProposalSettings.mockReturnValue(settingsWith(true));

    const setup = await prepare();

    expect(setup.readRecording).toEqual({
      threadId: 'thread-1',
      isComplete: true,
    });
  });

  it('runs without read recording when marking an existing ledger incomplete fails while the feature is disabled', async () => {
    readChangeProposalSettings.mockReturnValue(settingsWith(false));
    markIncompleteIfExists.mockRejectedValue(new Error('db down'));

    const setup = await prepare();

    expect(setup.readRecording).toBeUndefined();
    expect(setup.changeProposal).toBeUndefined();
    expect(setup.maxSteps).toBe(10);
  });
});

describe('prepareChangeProposalRun — access token kind', () => {
  it('does not offer the write tool for a token that is neither a legacy API token nor a token with the page write scope', async () => {
    readChangeProposalSettings.mockReturnValue(settingsWith(true));
    extractAccessToken.mockReturnValue('unknown-or-expired-token');
    findUserByApiToken.mockResolvedValue(null);
    findUserIdByToken.mockResolvedValue(null);

    const setup = await prepare();

    expect(setup.writeCapability.offered).toBe(false);
    expect(setup.changeProposal).toBeUndefined();
    expect(setup.maxSteps).toBe(10);
  });
});
