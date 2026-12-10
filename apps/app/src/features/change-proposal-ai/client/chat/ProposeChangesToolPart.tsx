import type { JSX } from 'react';

import { HeldDraftCard } from './HeldDraftCard';
import { ProposalCard } from './ProposalCard';
import type { SendChatMessage } from './use-send-based-on-request';

type CardTarget =
  | { readonly type: 'proposal'; readonly proposalId: string }
  | { readonly type: 'held-draft'; readonly draftId: string };

const nonEmptyString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

// The output comes back from the conversation memory, where an older or broken
// shape may remain, so it is checked at runtime despite its static type
// (requirements.md 12.3).
const toCardTarget = (output: unknown): CardTarget | undefined => {
  if (typeof output !== 'object' || output == null || !('result' in output)) {
    return undefined;
  }
  if (output.result === 'proposed' && 'proposalId' in output) {
    const proposalId = nonEmptyString(output.proposalId);
    return proposalId == null ? undefined : { type: 'proposal', proposalId };
  }
  if (output.result === 'held' && 'draftId' in output) {
    const draftId = nonEmptyString(output.draftId);
    return draftId == null ? undefined : { type: 'held-draft', draftId };
  }
  return undefined;
};

type Props = {
  readonly part: { readonly state: string; readonly output?: unknown };
  readonly sendMessage: SendChatMessage;
};

/**
 * Shows the card for one write-tool result in the chat. The cards fetch the
 * current state themselves, so a reopened conversation shows it too.
 */
export const ProposeChangesToolPart = ({
  part,
  sendMessage,
}: Props): JSX.Element | null => {
  if (part.state !== 'output-available') {
    return null;
  }
  const target = toCardTarget(part.output);
  if (target == null) {
    return null;
  }
  return target.type === 'proposal' ? (
    <ProposalCard proposalId={target.proposalId} sendMessage={sendMessage} />
  ) : (
    <HeldDraftCard draftId={target.draftId} sendMessage={sendMessage} />
  );
};
