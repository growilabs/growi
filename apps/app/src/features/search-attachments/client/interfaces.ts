import type { IAttachmentHit } from '../interfaces/attachment-search';

export type SearchTarget = 'all' | 'pages' | 'attachments';

export type AttachmentHitsContext = {
  readonly query: string;
  readonly groupOf: ReadonlyMap<string, readonly string[]>;
};

export type AttachmentHitsState =
  | { readonly status: 'loading' }
  | { readonly status: 'loaded'; readonly hits: readonly IAttachmentHit[] }
  | { readonly status: 'failed'; readonly retry: () => void }
  | { readonly status: 'unavailable' };

export type AttachmentMatch = {
  readonly attachmentId: string;
  readonly pageId: string;
  readonly best: IAttachmentHit;
};
