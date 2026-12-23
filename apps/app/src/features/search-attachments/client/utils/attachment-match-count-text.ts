import type { AttachmentMatchSummary } from './summarize-attachment-hits';

type TranslateCountAtLeast = (
  key: 'search_result.attachment_search.count_at_least',
  options: { count: number },
) => string;

export const attachmentMatchCountText = (
  summary: Pick<AttachmentMatchSummary, 'count' | 'isLowerBound'>,
  t: TranslateCountAtLeast,
): string => {
  const { count, isLowerBound } = summary;
  return isLowerBound
    ? t('search_result.attachment_search.count_at_least', { count })
    : String(count);
};
