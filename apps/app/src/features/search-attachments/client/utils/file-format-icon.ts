import { normalizeMime } from './normalize-mime';

export type FileFormatIcon =
  | 'picture_as_pdf'
  | 'table_chart'
  | 'slideshow'
  | 'description'
  | 'article'
  | 'attach_file';

const ICON_BY_MIME: Record<string, FileFormatIcon> = {
  'application/pdf': 'picture_as_pdf',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':
    'table_chart',
  'application/vnd.ms-excel': 'table_chart',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation':
    'slideshow',
  'application/vnd.ms-powerpoint': 'slideshow',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    'description',
  'application/msword': 'description',
  'application/vnd.oasis.opendocument.spreadsheet': 'table_chart',
  'text/csv': 'table_chart',
  'text/tab-separated-values': 'table_chart',
  'application/vnd.oasis.opendocument.presentation': 'slideshow',
  'application/vnd.oasis.opendocument.text': 'description',
  'application/rtf': 'description',
  'application/epub+zip': 'description',
  'application/json': 'article',
  'application/xml': 'article',
  'application/x-ipynb+json': 'article',
  'application/yaml': 'article',
  'application/x-yaml': 'article',
};

export const fileFormatIcon = (mime: string): FileFormatIcon => {
  const essence = normalizeMime(mime);
  return (
    ICON_BY_MIME[essence] ??
    (essence.startsWith('text/') ? 'article' : 'attach_file')
  );
};
