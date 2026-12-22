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
