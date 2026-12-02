import { cutText } from '../../tools/page-content';
import type {
  LineRange,
  PageCoverage,
  PageReadBudget,
} from './request-context';

type PageSlice = {
  readonly content?: string;
  readonly hasMore?: boolean;
  readonly outline?: readonly unknown[];
};

// One getPageContentTool result; offset/limit/content are present only when
// it returned body lines.
type PageRead = PageSlice & {
  readonly totalLines: number;
  readonly offset?: number;
  readonly limit?: number;
};

export const isPageReadBudgetExhausted = (budget: PageReadBudget): boolean =>
  budget.used >= budget.limit;

const countNewlines = (text: string): number => text.split('\n').length - 1;

// The lines of one read that reached the LLM whole. A body cut at the budget
// ends in a partial line, so only the lines its newlines close count.
const linesReceived = (
  delegated: PageRead,
  fitted: PageRead,
): LineRange | undefined => {
  const { offset: from, limit, content } = delegated;
  if (from == null || limit == null || content == null) return undefined;
  if (fitted.content == null) return undefined;
  const to =
    fitted.content.length < content.length
      ? from + countNewlines(fitted.content) - 1
      : Math.min(from + limit - 1, delegated.totalLines);
  return to >= from ? { from, to } : undefined;
};

/**
 * Adds one read to the coverage: the page's line count, and the lines of
 * `fitted` (what `fitPageToBudget` left of `delegated`) that reached the LLM.
 */
export const recordPageRead = (
  coverage: PageCoverage | undefined,
  delegated: PageRead,
  fitted: PageRead,
): PageCoverage => {
  const linesRead = coverage?.linesRead ?? [];
  const range = linesReceived(delegated, fitted);
  return {
    totalLines: delegated.totalLines,
    linesRead: range == null ? linesRead : [...linesRead, range],
  };
};

// How many lines, counted from line 1, reached the LLM with no gap.
const linesReadFromStart = (ranges: readonly LineRange[]): number => {
  let readThrough = 0;
  for (const range of [...ranges].sort((a, b) => a.from - b.from)) {
    if (range.from > readThrough + 1) break;
    readThrough = Math.max(readThrough, range.to);
  }
  return readThrough;
};

// Full coverage means every line of the page reached the LLM, whatever order
// the reads came in; the LLM picks the offsets, so their order proves nothing.
export const isPartialCoverage = (budget: PageReadBudget): boolean =>
  budget.coverage == null ||
  linesReadFromStart(budget.coverage.linesRead) < budget.coverage.totalLines;

// Keeps the leading outline entries whose JSON array fits in `room`; the
// count is exactly JSON.stringify(outline).length.
const fitOutline = <T extends PageSlice>(
  page: T,
  room: number,
): { page: T; outlineChars: number } => {
  if (page.outline == null) {
    return { page, outlineChars: 0 };
  }
  let chars = '[]'.length;
  let count = 0;
  for (const entry of page.outline) {
    const entryChars = JSON.stringify(entry).length + (count > 0 ? 1 : 0);
    if (chars + entryChars > room) break;
    chars += entryChars;
    count += 1;
  }
  if (chars > room) {
    return { page: { ...page, outline: undefined }, outlineChars: 0 };
  }
  return count === page.outline.length
    ? { page, outlineChars: chars }
    : {
        page: { ...page, outline: page.outline.slice(0, count) },
        outlineChars: chars,
      };
};

/**
 * Charges one tool result against the remaining budget, in characters: the
 * outline as the LLM receives it (serialised), then the body. Whatever does
 * not fit is cut at the remaining room; a cut body is reported as `hasMore`.
 */
export const fitPageToBudget = <T extends PageSlice>(
  slice: T,
  remaining: number,
): { page: T; consumed: number } => {
  const { page, outlineChars } = fitOutline(slice, remaining);
  if (page.content == null) {
    return { page, consumed: outlineChars };
  }

  const contentRoom = Math.max(0, remaining - outlineChars);
  if (page.content.length <= contentRoom) {
    return { page, consumed: outlineChars + page.content.length };
  }
  const content = cutText(page.content, contentRoom);
  return {
    page: { ...page, content, hasMore: true },
    consumed: outlineChars + content.length,
  };
};
