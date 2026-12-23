import type { APIRequestContext } from '@playwright/test';
import { expect } from '@playwright/test';

import {
  type FakeExtractorServer,
  fixtureFileContent,
  startFakeExtractorServer,
} from '../../../test/setup/search-attachments/fake-extractor-server';
import {
  type CreatedPage,
  createPage,
  deletePagesCompletely,
} from './create-page';
import { rebuildSearchIndex } from './search-index';

const CONFIG_ENDPOINT = '/_api/v3/admin/attachment-search/config';

export type UploadedAttachment = {
  readonly id: string;
  readonly originalName: string;
};

export type PageWithAttachment = CreatedPage & {
  readonly attachment: UploadedAttachment;
};

export type PageWithTwoAttachments = CreatedPage & {
  readonly attachments: readonly [UploadedAttachment, UploadedAttachment];
};

export type AttachmentSearchData = {
  /** Appears in every fixture attachment's text and in bodyMatchPage's body only. */
  readonly keyword: string;
  /**
   * Body and attachment both match. The body match sits below a long filler,
   * outside the first screen of the page preview.
   */
  readonly bodyMatchPage: PageWithAttachment;
  /**
   * Only its two attachments match; neither the path nor the body holds the
   * keyword. Two, so which one comes first in the preview depends on the
   * selected row.
   */
  readonly attachmentOnlyPage: PageWithTwoAttachments;
};

export type ExtractionHold = {
  /** Resolves once the first held extraction request has arrived. */
  readonly reached: Promise<void>;
  readonly release: () => void;
};

export type AttachmentSearchFixture = {
  /**
   * Turns the feature on against an in-process fake extractor, creates the
   * pages and attachments, and returns once page search and attachment-only
   * search both find them.
   */
  setUp(request: APIRequestContext): Promise<void>;
  /**
   * Undoes whatever `setUp` got done, even when it failed or timed out
   * partway: deletes the pages, disables the feature and stops the extractor.
   * Pass the request of the calling hook. A step that fails is retried by the
   * next call.
   */
  tearDown(request: APIRequestContext): Promise<void>;
  /** Throws until `setUp` has finished. */
  readonly data: AttachmentSearchData;
  /**
   * Holds the extraction of the last uploaded fixture attachment (the second
   * one of `attachmentOnlyPage`) until `release`, e.g. during a rebuild with
   * attachments. A rebuild walks attachments in id order, so the other fixture
   * attachments are processed before it. Extractions held when tearing down
   * are released then.
   */
  holdExtraction(): ExtractionHold;
};

export type AttachmentSearchConfigResponse = {
  readonly extractorUri: string | null;
  readonly hasExtractorToken: boolean;
  readonly isAttachmentFullTextSearchEnabled: boolean;
  readonly useOnlyEnvVars: boolean;
};

export const getAttachmentSearchConfig = async (
  adminRequest: APIRequestContext,
): Promise<AttachmentSearchConfigResponse> => {
  const res = await adminRequest.get(CONFIG_ENDPOINT);
  expect(
    res.ok(),
    `get attachment-search config failed: ${res.status()} ${await res.text()}`,
  ).toBe(true);
  const { config } = await res.json();
  return config;
};

const putAttachmentSearchConfig = async (
  adminRequest: APIRequestContext,
  data: { extractorUri: string | null; extractorToken: string | null },
): Promise<void> => {
  const res = await adminRequest.put(CONFIG_ENDPOINT, { data });
  expect(
    res.ok(),
    `put attachment-search config failed: ${res.status()} ${await res.text()}`,
  ).toBe(true);
};

const uploadTextAttachment = async (
  request: APIRequestContext,
  pageId: string,
  name: string,
  content: string,
): Promise<UploadedAttachment> => {
  const res = await request.post('/_api/v3/attachment', {
    multipart: {
      page_id: pageId,
      file: { name, mimeType: 'text/plain', buffer: Buffer.from(content) },
    },
  });
  expect(
    res.ok(),
    `upload attachment failed: ${res.status()} ${await res.text()}`,
  ).toBe(true);
  const { attachment } = await res.json();
  return { id: attachment._id, originalName: attachment.originalName };
};

type SearchItem = {
  data: { _id: string };
  meta?: { attachmentHits?: { attachmentId: string }[] };
};

const searchPageIds = async (
  request: APIRequestContext,
  keyword: string,
): Promise<string[]> => {
  const res = await request.get('/_api/search', { params: { q: keyword } });
  const json = await res.json();
  if (json.ok !== true) return [];
  return (json.data as SearchItem[]).map((item) => item.data._id);
};

const searchAttachmentIds = async (
  request: APIRequestContext,
  keyword: string,
): Promise<string[]> => {
  const res = await request.get('/_api/search', {
    params: { q: keyword, facet: 'attachments' },
  });
  const json = await res.json();
  if (json.ok !== true || json.meta?.primaryResultIncomplete !== false) {
    return [];
  }
  return (json.data as SearchItem[]).flatMap(
    (item) => item.meta?.attachmentHits?.map((hit) => hit.attachmentId) ?? [],
  );
};

/**
 * Letters only: kuromoji splits a run of letters and digits at each digit, and
 * a lone digit matches unrelated pages. At most 20 characters, the max_gram of
 * the page index's edge_ngram fields.
 */
const randomSearchKeyword = (): string =>
  `quokka${Array.from({ length: 10 }, () =>
    String.fromCharCode(97 + Math.floor(Math.random() * 26)),
  ).join('')}`;

// Enough paragraphs that the 1024px-tall preview shows none of the body match.
const FILLER_PARAGRAPHS = 80;

const longBodyEndingWith = (keyword: string): string =>
  [
    '# Attachment search E2E',
    ...Array.from(
      { length: FILLER_PARAGRAPHS },
      (_, i) => `Filler paragraph ${i + 1} without the search term.`,
    ),
    `The body also mentions ${keyword} here.`,
  ].join('\n\n');

// Written into the last uploaded fixture attachment only; its extraction
// passes through until a hold for it is registered.
const EXTRACTION_HOLD_KEY = 'e2e-attachment-search';

/**
 * The extractor runs in the calling worker, so call `setUp` from the spec's
 * `beforeAll` and `tearDown` from its `afterAll`; a Playwright setup project
 * would stop it before the specs run. Create the fixture outside the hooks so
 * `afterAll` can tear down a `setUp` that never returned.
 */
export const createAttachmentSearchFixture = (): AttachmentSearchFixture => {
  // The keyword shares no token with the paths or file names, so neither page
  // search nor attachment search can match on those instead of the content.
  const keyword = randomSearchKeyword();
  const pathPrefix = `/Sandbox/e2e-attachment-search-${Date.now()}`;

  const pagesToDelete: CreatedPage[] = [];
  let mayBeEnabled = false;
  let extractor: FakeExtractorServer | null = null;
  let data: AttachmentSearchData | null = null;

  const tearDown = async (request: APIRequestContext): Promise<void> => {
    const errors: unknown[] = [];
    const step = async (run: () => Promise<void>): Promise<void> => {
      try {
        await run();
      } catch (err) {
        errors.push(err);
      }
    };

    // Deleting a page drops its attachments without the detach handlers, so
    // their attachment-index docs stay until a rebuild with attachments; the
    // per-run keyword keeps them out of later runs' results.
    await step(async () => {
      if (pagesToDelete.length === 0) return;
      await deletePagesCompletely(request, pagesToDelete);
      pagesToDelete.length = 0;
    });
    // An empty URI disables the feature for the E2E files that follow
    await step(async () => {
      if (!mayBeEnabled) return;
      await putAttachmentSearchConfig(request, {
        extractorUri: null,
        extractorToken: null,
      });
      mayBeEnabled = false;
    });
    await step(async () => {
      if (extractor == null) return;
      await extractor.close();
      extractor = null;
    });

    if (errors.length === 1) throw errors[0];
    if (errors.length > 1) {
      throw new AggregateError(errors, 'attachment search teardown failed');
    }
  };

  const setUp = async (request: APIRequestContext): Promise<void> => {
    const current = await getAttachmentSearchConfig(request);
    expect(
      current.useOnlyEnvVars,
      'attachment search settings are pinned by environment variables',
    ).toBe(false);

    const server = await startFakeExtractorServer();
    extractor = server;
    // Set before the request: the config may be saved even if the response fails
    mayBeEnabled = true;
    await putAttachmentSearchConfig(request, {
      extractorUri: server.url,
      extractorToken: 'e2e-fake-extractor-token',
    });
    const enabled = await getAttachmentSearchConfig(request);
    expect(
      enabled.isAttachmentFullTextSearchEnabled,
      'attachment search did not become enabled',
    ).toBe(true);

    const bodyPage = await createPage(request, {
      path: `${pathPrefix}/body-and-attachment`,
      body: longBodyEndingWith(keyword),
    });
    pagesToDelete.push(bodyPage);
    const attachmentOnlyPage = await createPage(request, {
      path: `${pathPrefix}/attachment-only`,
      body: 'This page body does not contain the search term.',
    });
    pagesToDelete.push(attachmentOnlyPage);

    // Uploaded while the feature is on, so each is extracted and indexed on
    // upload. Uploaded in this order so the held one has the highest id; no
    // hold is registered yet, so it is not held on upload.
    const fileContent = fixtureFileContent({ pages: 1, word: keyword });
    const bodyPageAttachment = await uploadTextAttachment(
      request,
      bodyPage.pageId,
      'body-page-notes.txt',
      fileContent,
    );
    const attachmentOnlyAttachments = [
      await uploadTextAttachment(
        request,
        attachmentOnlyPage.pageId,
        'attachment-only-notes.txt',
        fileContent,
      ),
      await uploadTextAttachment(
        request,
        attachmentOnlyPage.pageId,
        'attachment-only-extra.txt',
        fixtureFileContent({
          pages: 1,
          word: keyword,
          hold: EXTRACTION_HOLD_KEY,
        }),
      ),
    ] as const;

    // A page-only rebuild leaves the attachment index alone. The attachment
    // search checks each parent page in the page index, so its poll also
    // waits for the attachment-only page.
    await rebuildSearchIndex(request);
    await expect(async () => {
      expect(await searchPageIds(request, keyword)).toContain(bodyPage.pageId);
      expect(await searchAttachmentIds(request, keyword)).toEqual(
        expect.arrayContaining([
          bodyPageAttachment.id,
          ...attachmentOnlyAttachments.map((attachment) => attachment.id),
        ]),
      );
    }).toPass({ timeout: 20_000 });

    data = {
      keyword,
      bodyMatchPage: { ...bodyPage, attachment: bodyPageAttachment },
      attachmentOnlyPage: {
        ...attachmentOnlyPage,
        attachments: attachmentOnlyAttachments,
      },
    };
  };

  return {
    setUp,
    tearDown,
    get data() {
      if (data == null)
        throw new Error('attachment search setUp has not finished');
      return data;
    },
    holdExtraction() {
      if (extractor == null) {
        throw new Error('attachment search extractor is not running');
      }
      return extractor.hold(EXTRACTION_HOLD_KEY);
    },
  };
};
