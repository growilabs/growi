export type StringEdit = {
  readonly oldString: string;
  readonly newString: string;
  readonly replaceAll?: boolean;
};

export type PageRef = { readonly pageId: string } | { readonly path: string };

export type RawStringEditInput = {
  readonly type: 'edit';
  readonly target: PageRef;
  readonly edits: readonly StringEdit[];
  readonly body?: never;
};

export type RawFullEditInput = {
  readonly type: 'edit';
  readonly target: PageRef;
  readonly body: string;
  // The revision the caller based the body on
  readonly baseRevisionId: string;
  readonly edits?: never;
};

// Operations as the caller sent them, before page lookup
export type RawOperationInput =
  | RawStringEditInput
  | RawFullEditInput
  | { readonly type: 'create'; readonly path: string; readonly body: string }
  | {
      readonly type: 'move';
      readonly target: PageRef;
      readonly toPath: string;
    };

// Operations after page lookup and body assembly
export type ResolvedOperationInput =
  | {
      readonly type: 'edit';
      readonly page: { readonly id: string; readonly path: string };
      readonly baseRevisionId: string;
      readonly body: string;
    }
  | { readonly type: 'create'; readonly path: string; readonly body: string }
  | {
      readonly type: 'move';
      readonly page: { readonly id: string; readonly path: string };
      readonly toPath: string;
    };
