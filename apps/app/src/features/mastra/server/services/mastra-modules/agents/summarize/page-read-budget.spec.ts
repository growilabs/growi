import { isPartialCoverage, recordPageRead } from './page-read-budget';
import type { PageCoverage, PageReadBudget } from './request-context';

const TOTAL_LINES = 1600;

// A body read as getPageContentTool returns it for lines
// [offset, offset + limit - 1], clipped to the page.
const bodyRead = (offset: number, limit = 500, totalLines = TOTAL_LINES) => {
  const lastLine = Math.min(offset + limit - 1, totalLines);
  const lineCount = Math.max(0, lastLine - offset + 1);
  return {
    totalLines,
    offset,
    limit,
    content: Array.from(
      { length: lineCount },
      (_, i) => `line ${offset + i}`,
    ).join('\n'),
    hasMore: lastLine < totalLines,
  };
};

type Read = ReturnType<typeof bodyRead>;

// Each entry is [what the page returned, what reached the LLM].
const budgetAfter = (
  ...reads: ReadonlyArray<Read | readonly [Read, Read]>
): PageReadBudget => ({
  limit: 60_000,
  used: 0,
  coverage: reads.reduce<PageCoverage | undefined>((coverage, read) => {
    const [delegated, fitted] = Array.isArray(read) ? read : [read, read];
    return recordPageRead(coverage, delegated, fitted);
  }, undefined),
});

describe('isPartialCoverage', () => {
  it('is false once every line from the first to the last has been read', () => {
    expect(
      isPartialCoverage(
        budgetAfter(bodyRead(1), bodyRead(501), bodyRead(1001), bodyRead(1501)),
      ),
    ).toBe(false);
  });

  it('is false when reads arrive out of order but leave no gap', () => {
    expect(
      isPartialCoverage(
        budgetAfter(bodyRead(1001), bodyRead(1), bodyRead(1501), bodyRead(501)),
      ),
    ).toBe(false);
  });

  it('is true when a read skips part of the middle and then reaches the end', () => {
    expect(isPartialCoverage(budgetAfter(bodyRead(1), bodyRead(1101)))).toBe(
      true,
    );
  });

  it('is true when only the end of the page was read', () => {
    expect(isPartialCoverage(budgetAfter(bodyRead(1101)))).toBe(true);
  });

  it('is true when the only read starts past the last line', () => {
    expect(isPartialCoverage(budgetAfter(bodyRead(TOTAL_LINES + 1)))).toBe(
      true,
    );
  });

  it('is true when no body was read', () => {
    expect(isPartialCoverage({ limit: 60_000, used: 0 })).toBe(true);
    const outlineOnly = { totalLines: TOTAL_LINES, outline: [] };
    expect(
      isPartialCoverage({
        limit: 60_000,
        used: 0,
        coverage: recordPageRead(undefined, outlineOnly, outlineOnly),
      }),
    ).toBe(true);
  });

  describe('a body cut at the budget', () => {
    const page = bodyRead(1, 500, 3); // 'line 1\nline 2\nline 3'

    it('counts the lines that reached the LLM whole', () => {
      const cutInLine3 = { ...page, content: 'line 1\nline 2\nli' };

      expect(
        isPartialCoverage(budgetAfter([page, cutInLine3], bodyRead(3, 500, 3))),
      ).toBe(false);
    });

    it('does not count the line it was cut in', () => {
      const cutInLine2 = { ...page, content: 'line 1\nli' };

      expect(
        isPartialCoverage(budgetAfter([page, cutInLine2], bodyRead(3, 500, 3))),
      ).toBe(true);
    });
  });
});
