import { RequestContext } from '@mastra/core/request-context';
import { describe, expect, it } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type {
  BasedOn,
  BasedOnRelation,
} from '~/features/change-proposal/interfaces';
import type { ChangeProposalService } from '~/features/change-proposal/server';

import type {
  ChangeProposalRunContext,
  MastraRequestContextShape,
} from '../types/request-context';
import {
  BASE_INSTRUCTIONS,
  BASED_ON_INSTRUCTIONS,
  buildGrowiAgentInstructions,
  NO_WRITE_NOTICE,
  WRITE_INSTRUCTIONS,
} from './growi-agent-instructions';

const LANGUAGE_LINE =
  "- ALWAYS RESPOND IN THE SAME LANGUAGE AS THE USER'S INPUT.";

const runContext = (basedOn?: BasedOn): ChangeProposalRunContext => ({
  threadId: 'thread-1',
  runId: 'run-1',
  userText: ['please fix /a'],
  enabledOperationTypes: new Set(['edit']),
  modelLabel: 'model',
  request: {},
  coreService: mock<ChangeProposalService>(),
  ...(basedOn == null ? {} : { basedOn }),
});

const offeredContext = (basedOn?: BasedOn) => {
  const ctx = new RequestContext<MastraRequestContextShape>();
  ctx.set('writeCapability', {
    offered: true,
    enabledOperationTypes: new Set(['edit']),
  });
  ctx.set('changeProposal', runContext(basedOn));
  return ctx;
};

const notOfferedContext = () => {
  const ctx = new RequestContext<MastraRequestContextShape>();
  ctx.set('writeCapability', {
    offered: false,
    reason: 'not-allowed-for-this-run',
  });
  return ctx;
};

const disabledContexts = () => {
  const withReason = new RequestContext<MastraRequestContextShape>();
  withReason.set('writeCapability', {
    offered: false,
    reason: 'feature-disabled',
  });
  // Runs whose writer sets no writeCapability at all are the disabled case too.
  return [withReason, new RequestContext<MastraRequestContextShape>()];
};

const basedOn = (relation: BasedOnRelation): BasedOn => ({
  proposalId: '6650a1b2c3d4e5f6a7b8c9d0',
  relation,
  operationKeys: ['op-1'],
});

describe('buildGrowiAgentInstructions', () => {
  it('gives exactly the base instructions when the feature is disabled', () => {
    for (const ctx of disabledContexts()) {
      expect(buildGrowiAgentInstructions(ctx)).toBe(BASE_INSTRUCTIONS);
    }
  });

  it('adds only the no-write notice when the feature is enabled but the tool is not offered', () => {
    expect(buildGrowiAgentInstructions(notOfferedContext())).toBe(
      BASE_INSTRUCTIONS + NO_WRITE_NOTICE,
    );
  });

  it('adds the write instructions when the tool is offered without an original proposal', () => {
    expect(buildGrowiAgentInstructions(offeredContext())).toBe(
      BASE_INSTRUCTIONS + WRITE_INSTRUCTIONS,
    );
  });

  it.each([
    'follow-up',
    'rework',
  ] as const)('adds the %s instructions after the write instructions when the run has an original proposal', (relation) => {
    expect(buildGrowiAgentInstructions(offeredContext(basedOn(relation)))).toBe(
      BASE_INSTRUCTIONS + WRITE_INSTRUCTIONS + BASED_ON_INSTRUCTIONS[relation],
    );
  });

  it('keeps the response-language line verbatim in every case', () => {
    const contexts = [
      ...disabledContexts(),
      notOfferedContext(),
      offeredContext(),
      offeredContext(basedOn('follow-up')),
      offeredContext(basedOn('rework')),
    ];
    for (const ctx of contexts) {
      const lines = buildGrowiAgentInstructions(ctx)
        .split('\n')
        .map((line) => line.trim());
      expect(lines).toContain(LANGUAGE_LINE);
    }
  });

  it('never names a response language in the added instructions', () => {
    const added = [
      WRITE_INSTRUCTIONS,
      NO_WRITE_NOTICE,
      ...Object.values(BASED_ON_INSTRUCTIONS),
    ];
    for (const text of added) {
      expect(text).not.toMatch(/language/i);
    }
  });

  it('tells the agent to separate applied changes from those waiting for approval (requirement 6.4)', () => {
    expect(WRITE_INSTRUCTIONS).toMatch(
      /which changes were already applied, which are waiting for the user's approval/,
    );
  });

  it('tells the agent to ask before calling the write tool when the target is unclear (requirement 6.6)', () => {
    expect(WRITE_INSTRUCTIONS).toMatch(
      /not sure which page to change, or which path a new page should have, ask the user in the chat BEFORE calling proposeChanges/,
    );
    expect(WRITE_INSTRUCTIONS).toMatch(/"top page" or "root page"/);
  });
});
