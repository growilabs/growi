import type { CreatableOperationType } from '~/features/change-proposal/interfaces';

export type HoldReason =
  | 'ai-suggested-target'
  | 'narrower-read'
  | 'read-record-incomplete';

export type AiRecordState = 'held' | 'proposing' | 'proposed' | 'cancelled';

export type HeldDraftView = {
  readonly id: string;
  readonly state: AiRecordState;
  readonly proposalId?: string;
  readonly summary: string;
  readonly reasons: readonly HoldReason[];
  readonly operations: readonly {
    readonly key: string;
    readonly type: CreatableOperationType;
    readonly isAiSuggestion: boolean;
    // create/move destination is under a page the user specified
    readonly isPlacementSpecified: boolean;
    readonly page?: { readonly id: string; readonly path: string };
    readonly path?: string; // create
    readonly toPath?: string; // move
    readonly baseRevisionId?: string; // edit
    readonly proposedBody?: string; // edit/create
  }[];
  readonly narrowerReadPages: readonly {
    readonly pageId: string;
    readonly path: string;
  }[];
  readonly expiresAt?: string; // absent once proposed
};

export type ConfirmDraftRequest = {
  readonly includeOperationKeys: readonly string[];
  readonly placements?: readonly {
    readonly operationKey: string;
    readonly parentPath: string;
  }[];
  // Absent: the proposer has not acknowledged. Present: they acknowledged the list on
  // screen, whose page ids are given (empty for a draft held only because its read
  // record is incomplete).
  readonly acknowledgedNarrowerReads?: {
    readonly pageIds: readonly string[];
  };
};

export type ConfirmDraftResult = { readonly proposalId: string };
