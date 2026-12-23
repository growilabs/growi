import { normalizeMime } from './normalize-mime';

const PPTX_MIME =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export type AttachmentHitLocation =
  | {
      readonly key:
        | 'search_result.attachment_search.location.page'
        | 'search_result.attachment_search.location.slide';
      readonly values: { readonly pageNumber: string };
    }
  | {
      readonly key: 'search_result.attachment_search.location.sheet';
      readonly values: { readonly label: string };
    };

// `label` is a bare number for PDF / PPTX and the sheet name for XLSX; the wording is added by the caller's translation.
export const formatAttachmentHitLocation = (
  fileFormat: string,
  label: string | null,
): AttachmentHitLocation | null => {
  if (label == null) {
    return null;
  }
  switch (normalizeMime(fileFormat)) {
    case 'application/pdf':
      return {
        key: 'search_result.attachment_search.location.page',
        values: { pageNumber: label },
      };
    case PPTX_MIME:
      return {
        key: 'search_result.attachment_search.location.slide',
        values: { pageNumber: label },
      };
    case XLSX_MIME:
      return {
        key: 'search_result.attachment_search.location.sheet',
        values: { label },
      };
    default:
      return null;
  }
};
