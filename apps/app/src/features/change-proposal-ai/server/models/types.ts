import type { BasedOn } from '~/features/change-proposal/interfaces';

import type { AiRecordState, HoldReason } from '../../interfaces';

export type ResolvedOperation =
  | {
      readonly type: 'edit';
      readonly page: { readonly id: string; readonly path: string };
      readonly baseRevisionId: string;
      readonly normalizedBase: string;
      readonly body: string;
    }
  | { readonly type: 'create'; readonly path: string; readonly body: string }
  | {
      readonly type: 'move';
      readonly page: { readonly id: string; readonly path: string };
      readonly toPath: string;
    };

export type DraftOperation = ResolvedOperation & {
  readonly key: string;
  readonly isAiSuggestion: boolean;
  readonly narrowerReadPageIds: readonly string[];
};

// A held operation before createRecord assigns its key
export type NewDraftOperation = ResolvedOperation & {
  readonly isAiSuggestion: boolean;
  readonly narrowerReadPageIds: readonly string[];
};

export type ReadPage = { readonly pageId: string; readonly path: string };

export type ChangeProposalAiRecordDocument = {
  readonly _id: string;
  readonly requester: string;
  readonly threadId: string;
  readonly threadDeletedAt?: Date;
  readonly runId: string;
  readonly state: AiRecordState;
  readonly proposalId?: string;
  readonly summary: string;
  readonly modelLabel: string;
  readonly holdReasons?: readonly HoldReason[];
  readonly operations?: readonly DraftOperation[];
  readonly acknowledgedNarrowerReadPageIds?: readonly string[];
  readonly readPages: readonly ReadPage[];
  readonly aiSuggestedOperationKeys: readonly string[];
  readonly basedOn?: BasedOn;
  readonly confirmLeaseUntil?: Date;
  readonly expiresAt?: Date;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

type CreateRecordCommon = {
  readonly requester: string;
  readonly threadId: string;
  readonly runId: string;
  readonly summary: string;
  readonly modelLabel: string;
  readonly readPages: readonly ReadPage[];
  readonly basedOn?: BasedOn;
};

export type CreateRecordInput =
  | (CreateRecordCommon & {
      readonly state: 'proposed';
      readonly proposalId: string;
      // keys of the core proposal's operations that the AI suggested
      readonly aiSuggestedOperationKeys: readonly string[];
    })
  | (CreateRecordCommon & {
      readonly state: 'held';
      readonly holdReasons: readonly HoldReason[];
      readonly operations: readonly NewDraftOperation[];
    });

export type ReadVia = 'search' | 'content';

export type LedgerEntry = {
  readonly pageId: string;
  readonly path: string;
  readonly via: ReadVia;
  readonly firstReadAt: Date;
};

export type ChatReadLedgerDocument = {
  readonly _id: string;
  readonly threadId: string;
  readonly requester: string;
  readonly isIncomplete: boolean;
  readonly entries: readonly LedgerEntry[];
  readonly createdAt: Date;
  readonly updatedAt: Date;
};
