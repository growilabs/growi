import type { StringEdit } from '@growi/core/dist/utils';

export type PageRef = { readonly pageId: string } | { readonly path: string };

// Operations as the caller sent them, before page lookup
export type RawOperationInput =
  | {
      readonly type: 'edit';
      readonly target: PageRef;
      readonly edits: readonly StringEdit[];
    }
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
