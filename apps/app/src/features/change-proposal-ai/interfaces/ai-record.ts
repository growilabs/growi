export type AiRecordView = {
  readonly proposalId: string;
  readonly summary: string;
  readonly modelLabel: string;
  readonly thread: { readonly id: string; readonly isDeleted: boolean };
  // only pages the requester can view now, with their current paths
  readonly readPages: readonly { readonly id: string; readonly path: string }[];
  readonly createdAt: string;
};
