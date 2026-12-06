import type {
  IAttachmentLegacyShape,
  toLegacyAttachmentShape,
} from './attachment-serializer.js';

type AttachmentRow = Parameters<typeof toLegacyAttachmentShape>[0];

type BulkExportJobRow = {
  userId: string;
  attachmentId: string | null;
  attachment: AttachmentRow | null;
};

export type IBulkExportJobLegacyShape<J extends BulkExportJobRow> = Omit<
  J,
  'attachment'
> & {
  user: J['userId'];
  attachment:
    | IAttachmentLegacyShape<NonNullable<J['attachment']>>
    | J['attachmentId'];
};
