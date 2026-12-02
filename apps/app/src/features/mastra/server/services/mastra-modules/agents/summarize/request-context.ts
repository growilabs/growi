import type { MastraRequestContextShape } from '../../types/request-context';

/**
 * Per-request page-read budget propagated through the request context, in
 * characters sent to the LLM.
 *
 * `used` and `coverage` are intentionally mutable: they are per-request
 * accumulation state scoped to a single RequestContext instance and are never
 * shared across request boundaries (Requirement 1.5 — concurrent requests
 * must not leak budget consumption into each other). The limited
 * get-page-content tool updates them BEFORE returning the result, so the
 * budget check on the next call, the route's per-step tool gate, and the
 * route's partial-coverage flag are always consistent with what has been read.
 */
export type PageReadBudget = {
  readonly limit: number;
  used: number;
  // Unset until the first successful read.
  coverage?: PageCoverage;
};

// 1-indexed, inclusive.
export type LineRange = { readonly from: number; readonly to: number };

export type PageCoverage = {
  readonly totalLines: number;
  readonly linesRead: readonly LineRange[];
};

/**
 * Extension of the shared Mastra request-context shape for the summarize
 * agent. The shared shape (`MastraRequestContextShape`) stays unmodified:
 * this type only ADDS the `pageReadBudget` key, so the wrapped
 * `getPageContentTool` keeps reading `user` as before.
 */
export type SummarizeRequestContextShape = MastraRequestContextShape & {
  pageReadBudget: PageReadBudget;
  // The page the route resolved; every read is pinned to it.
  targetPageId: string;
};
