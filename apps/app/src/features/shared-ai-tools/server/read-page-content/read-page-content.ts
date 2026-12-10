import type { IUserHasId } from '@growi/core';
import { isValidObjectId } from '@growi/core/dist/utils/objectid-utils';
import {
  isUserPage,
  isUsersTopPage,
} from '@growi/core/dist/utils/page-path-utils';
import type { Heading } from 'mdast';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { toString as mdastToString } from 'mdast-util-to-string';
import mongoose from 'mongoose';
import { EXIT, visit } from 'unist-util-visit';
import { z } from 'zod';

import { populateDataToShowRevision } from '~/server/models/obsolete-page';
import type { PageDocument, PageModel } from '~/server/models/page';
import { configManager } from '~/server/service/config-manager';
import loggerFactory from '~/utils/logger';

const logger = loggerFactory(
  'growi:features:shared-ai-tools:read-page-content',
);

const outlineEntrySchema = z.object({
  line: z.number().int().positive(),
  level: z.union([
    z.literal(1),
    z.literal(2),
    z.literal(3),
    z.literal(4),
    z.literal(5),
    z.literal(6),
  ]),
  heading: z.string(),
});

type OutlineEntry = z.infer<typeof outlineEntrySchema>;

// The single definition of a page read result: the tools that publish an
// output schema embed this one, so a field added here reaches all of them.
export const pageContentSchema = z.object({
  // Stable page id, surfaced so the client can build an in-app permalink
  // (/{pageId}) for the "sources" UI instead of relying on the model to
  // emit a (frequently wrong-origin) URL.
  pageId: z.string(),
  path: z.string(),
  // Optional: legacy pages predating the timestamps schema can have
  // `updatedAt == null` (the rest of the codebase guards this — see
  // file-uploader-switch.ts / slack-integration.ts / customize.ts).
  updatedAt: z.string().optional(),
  totalLines: z.number().int().nonnegative(),
  // Content fields are present only in "content mode" (offset provided, or
  // the small-page optimization on the first call). In "outline mode"
  // (offset omitted on a long page) they are omitted and `outline` carries
  // the heading list instead.
  content: z.string().optional(),
  offset: z.number().int().positive().optional(),
  // The number of lines the content covers: the requested limit, or fewer
  // when the content was cut at the size cap, so that offset + limit is
  // always where to read on.
  limit: z.number().int().positive().optional(),
  hasMore: z.boolean().optional(),
  // Present (true) only when the last returned line was itself longer than
  // the size cap and is cut mid-line.
  truncated: z.boolean().optional(),
  // Present only on the first call (offset omitted).
  outline: z.array(outlineEntrySchema).optional(),
  // Present (true) only when the page has more headings than the outline
  // holds.
  outlineTruncated: z.boolean().optional(),
});

export type PageContent = z.infer<typeof pageContentSchema>;

// Build an outline from the page body by parsing it into a MDAST tree and
// visiting heading nodes. Handles ATX (`# h`) and Setext (`h\n===` / `h\n---`)
// headings; code blocks / HTML blocks are correctly excluded by the parser.
//
// The size cap on the content does not cover the outline, so it has its own:
// a heading is one line of any length, and a page can hold any number of them.
const MAX_OUTLINE_ENTRIES = 500;
const MAX_HEADING_CHARS = 200;

const extractOutline = (
  body: string,
): { entries: OutlineEntry[]; truncated: boolean } => {
  const tree = fromMarkdown(body);
  const entries: OutlineEntry[] = [];
  let truncated = false;
  visit(tree, 'heading', (node: Heading) => {
    // node.position is normally present for parsed input; guard defensively.
    if (node.position == null) return;
    if (entries.length >= MAX_OUTLINE_ENTRIES) {
      truncated = true;
      return EXIT;
    }
    entries.push({
      line: node.position.start.line,
      level: node.depth,
      heading: mdastToString(node).slice(0, MAX_HEADING_CHARS),
    });
  });
  return { entries, truncated };
};

// Single-pass scanner: counts total lines and extracts a 1-indexed line range
// without allocating one substring per line, so a long page costs no more
// than the lines actually returned.
//
// CRLF semantics are those of `split(/\r?\n/).join('\n')`:
//  - The \r preceding the closing \n of the last returned line is stripped
//    (so the slice ends at the line content, not at the CR).
//  - Internal \r\n sequences within the slice are normalised to \n.
//  - A bare \r at end-of-body (no trailing \n) is preserved verbatim.
const scanBody = (
  text: string,
  sliceFrom: number, // 1-indexed inclusive start of the slice
  sliceCount: number, // number of lines to take
): { totalLines: number; slice: string; hasMore: boolean } => {
  const sliceTo = sliceFrom + sliceCount - 1; // 1-indexed inclusive end

  let totalLines = 1;
  let sliceStartPos: number | undefined = sliceFrom === 1 ? 0 : undefined;
  let sliceEndPos: number | undefined;

  let pos = 0;
  while (true) {
    const nl = text.indexOf('\n', pos);
    if (nl === -1) break;
    totalLines += 1;
    // After this newline, line `totalLines` begins at nl + 1.
    if (totalLines === sliceFrom) sliceStartPos = nl + 1;
    if (totalLines === sliceTo + 1) {
      // End of the requested range. Strip a preceding \r so the slice ends
      // on the line's last visible char (CRLF normalisation parity).
      sliceEndPos =
        nl > 0 && text.charCodeAt(nl - 1) === 13 /* \r */ ? nl - 1 : nl;
    }
    pos = nl + 1;
  }

  // sliceFrom past EOF → empty slice, definitively no more pages.
  if (sliceStartPos == null) {
    return { totalLines, slice: '', hasMore: false };
  }
  if (sliceEndPos == null) sliceEndPos = text.length;

  let slice = text.substring(sliceStartPos, sliceEndPos);
  if (slice.indexOf('\r') !== -1) slice = slice.replace(/\r\n/g, '\n');

  // hasMore iff a line numbered (sliceTo + 1) exists in the body.
  return { totalLines, slice, hasMore: sliceTo < totalLines };
};

// A line count alone does not bound the response: one line can be megabytes.
const MAX_CONTENT_CHARS = 50_000;
const MAX_PAGE_PATH_CHARS = 1000;

// Cuts a line range to the size cap, at a line boundary where there is one.
const capContent = (
  slice: string,
): { content: string; lines: number | null; truncated: boolean } => {
  if (slice.length <= MAX_CONTENT_CHARS) {
    return { content: slice, lines: null, truncated: false };
  }
  const cutAt = slice.lastIndexOf('\n', MAX_CONTENT_CHARS);
  if (cutAt === -1) {
    // The first line alone passes the cap.
    return {
      content: slice.slice(0, MAX_CONTENT_CHARS),
      lines: 1,
      truncated: true,
    };
  }
  const content = slice.slice(0, cutAt);
  return { content, lines: content.split('\n').length, truncated: false };
};

export const readPageContentInputSchema = z
  .object({
    pageId: z
      .string()
      .refine(isValidObjectId, {
        message: 'pageId must be a MongoDB ObjectId (24 hex characters)',
      })
      .optional()
      .describe('MongoDB ObjectId of the page'),
    pagePath: z
      .string()
      .max(MAX_PAGE_PATH_CHARS)
      .optional()
      .describe('Page path starting with "/"'),
    offset: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "1-indexed start line. Omit on the first call to receive the page outline, plus the content when the whole page fits within `limit` lines. Re-call with offset set to an outline entry's line number to read that section.",
      ),
    limit: z
      .number()
      .int()
      .positive()
      .max(500)
      .optional()
      .default(200)
      .describe(
        'Maximum lines to return (default 200, max 500). The content is also capped at 50,000 characters per call: when it is cut, `limit` in the result is the number of lines actually returned and `hasMore` is true, so read on from `offset` + `limit`.',
      ),
  })
  .refine((input) => input.pageId != null || input.pagePath != null, {
    message: 'Either pageId or pagePath must be provided',
  });

export type ReadPageContentInput = z.infer<typeof readPageContentInputSchema>;

export type ReadPageContentResult =
  | { readonly kind: 'ok'; readonly page: PageContent }
  | { readonly kind: 'not_found_or_forbidden' }
  | { readonly kind: 'missing_input' }
  | { readonly kind: 'failed'; readonly cause: unknown };

export const readPageContent = async (
  deps: { readonly user: IUserHasId },
  input: ReadPageContentInput,
): Promise<ReadPageContentResult> => {
  const { user } = deps;
  const { pageId, pagePath, offset, limit } = input;

  // Defense-in-depth runtime check. The input schema's refine should already
  // guarantee at least one of pageId / pagePath, but callers that bypass the
  // schema must still get a value, not an exception.
  if (pageId == null && pagePath == null) {
    return { kind: 'missing_input' };
  }

  try {
    const Page = mongoose.model<PageDocument, PageModel>('Page');

    // Grant resolution is fully delegated to Page.findByIdAndViewer /
    // findByPathAndViewer. Both methods auto-resolve the calling user's
    // user-group memberships internally, so we do NOT compute userGroups
    // here. Passing the user alone is sufficient.
    const page =
      pageId != null
        ? await Page.findByIdAndViewer(pageId, user)
        : // useFindOne=true selects the single-document overload; null
          // userGroups triggers the internal auto-resolution path.
          await Page.findByPathAndViewer(pagePath as string, user, null, true);

    if (page == null) {
      return { kind: 'not_found_or_forbidden' };
    }

    // The viewer lookup does not apply this setting; the page API and search
    // do, so the same pages stay hidden here.
    if (
      configManager.getConfig('security:disableUserPages') &&
      (isUserPage(page.path) || isUsersTopPage(page.path))
    ) {
      return { kind: 'not_found_or_forbidden' };
    }

    // Populate revision so page.revision.body (Markdown) is available.
    // Empty userPublicFields is fine — we only need the revision body here.
    await populateDataToShowRevision(page, '');

    const body = String(
      page.revision != null &&
        typeof page.revision === 'object' &&
        'body' in page.revision
        ? ((page.revision as { body?: unknown }).body ?? '')
        : '',
    );
    // Legacy pages predating the timestamps schema can have `updatedAt`
    // missing; omit the field in that case rather than crashing on
    // `.toISOString()`.
    const updatedAt =
      page.updatedAt != null
        ? (page.updatedAt as Date).toISOString()
        : undefined;

    // offset is omitted on the first call, which starts at the first line.
    const startLine = offset ?? 1;

    // Line-based pagination via a single-pass scan: counts totalLines AND
    // extracts the requested slice without materialising every line as a
    // separate string.
    const { totalLines, slice, hasMore } = scanBody(body, startLine, limit);

    // === Mode selection (outline vs content) ===
    // `offset` omitted  → outline mode  (return the heading list; the agent
    //                      then drills into a section by re-calling with a
    //                      heading's line number as `offset`).
    // `offset` provided → content mode  (return the requested line slice).
    // Small-page optimization: when the whole page fits in one page
    // (totalLines <= limit), the first call also returns the content so the
    // agent can answer in a single round-trip without a follow-up call.
    const isFirstCall = offset == null;
    const fitsInOnePage = totalLines <= limit;
    const includeOutline = isFirstCall;
    const includeContent = !isFirstCall || fitsInOnePage;

    const outline = includeOutline ? extractOutline(body) : undefined;

    const capped = capContent(slice);
    const contentFields = includeContent
      ? {
          content: capped.content,
          offset: startLine,
          limit: capped.lines ?? limit,
          // A cut always leaves lines (or the rest of a line) unread.
          hasMore: hasMore || capped.lines != null,
          ...(capped.truncated ? { truncated: true } : {}),
        }
      : undefined;

    return {
      kind: 'ok',
      page: {
        pageId: String(page._id),
        path: page.path,
        ...(updatedAt != null ? { updatedAt } : {}),
        totalLines,
        ...(contentFields ?? {}),
        ...(outline != null ? { outline: outline.entries } : {}),
        ...(outline?.truncated ? { outlineTruncated: true } : {}),
      },
    };
  } catch (cause) {
    logger.error('read-page-content failed', cause);
    return { kind: 'failed', cause };
  }
};
