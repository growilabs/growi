import type { AttachmentMatchSummary } from './summarize-attachment-hits';

type TranslateCount = (
  key:
    | 'search_result.attachment_search.count_at_least'
    | 'search_result.attachment_search.count_exact',
  options: { count: number },
) => string;

export const attachmentMatchCountText = (
  summary: Pick<AttachmentMatchSummary, 'count' | 'isLowerBound'>,
  t: TranslateCount,
): string => {
  const { count, isLowerBound } = summary;
  return isLowerBound
    ? t('search_result.attachment_search.count_at_least', { count })
    : t('search_result.attachment_search.count_exact', { count });
};
