import { formatAttachmentHitLocation } from './format-attachment-hit-location';

const PPTX =
  'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const XLSX =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DOCX =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

describe('formatAttachmentHitLocation', () => {
  test('returns the page key with the page number for a PDF', () => {
    expect(formatAttachmentHitLocation('application/pdf', '12')).toEqual({
      key: 'search_result.attachment_search.location.page',
      values: { pageNumber: '12' },
    });
  });

  test('returns the slide key with the slide number for a presentation', () => {
    expect(formatAttachmentHitLocation(PPTX, '3')).toEqual({
      key: 'search_result.attachment_search.location.slide',
      values: { pageNumber: '3' },
    });
  });

  test('returns the sheet key with the sheet name for a spreadsheet', () => {
    expect(formatAttachmentHitLocation(XLSX, 'Q1 Sales')).toEqual({
      key: 'search_result.attachment_search.location.sheet',
      values: { label: 'Q1 Sales' },
    });
  });

  test('ignores MIME case and parameters', () => {
    expect(formatAttachmentHitLocation('Application/PDF; x=y', '2')).toEqual({
      key: 'search_result.attachment_search.location.page',
      values: { pageNumber: '2' },
    });
  });

  test.each([
    ['application/pdf', null],
    [PPTX, null],
    [XLSX, null],
  ])('returns nothing for %s when there is no label', (format, label) => {
    expect(formatAttachmentHitLocation(format, label)).toBeNull();
  });

  test.each([
    DOCX,
    'text/plain',
    'application/octet-stream',
  ])('returns nothing for %s even with a label', (format) => {
    expect(formatAttachmentHitLocation(format, '1')).toBeNull();
  });
});
