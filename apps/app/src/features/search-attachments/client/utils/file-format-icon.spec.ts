import { fileFormatIcon } from './file-format-icon';

describe('fileFormatIcon', () => {
  test.each([
    ['application/pdf', 'picture_as_pdf'],
    [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'table_chart',
    ],
    ['application/vnd.ms-excel', 'table_chart'],
    [
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'slideshow',
    ],
    ['application/vnd.ms-powerpoint', 'slideshow'],
    [
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'description',
    ],
    ['application/msword', 'description'],
    ['application/vnd.oasis.opendocument.spreadsheet', 'table_chart'],
    ['application/vnd.oasis.opendocument.presentation', 'slideshow'],
    ['application/vnd.oasis.opendocument.text', 'description'],
    ['application/rtf', 'description'],
    ['application/epub+zip', 'description'],
    ['application/json', 'article'],
    ['application/xml', 'article'],
    ['application/x-ipynb+json', 'article'],
    ['application/yaml', 'article'],
    ['application/x-yaml', 'article'],
    ['text/plain', 'article'],
    ['text/csv', 'table_chart'],
    ['text/tab-separated-values', 'table_chart'],
    ['application/octet-stream', 'attach_file'],
    ['image/png', 'attach_file'],
    ['', 'attach_file'],
  ])('maps %s to %s', (mime, icon) => {
    expect(fileFormatIcon(mime)).toBe(icon);
  });

  test('ignores case and MIME parameters', () => {
    expect(fileFormatIcon('Application/PDF; charset=binary')).toBe(
      'picture_as_pdf',
    );
  });
});
