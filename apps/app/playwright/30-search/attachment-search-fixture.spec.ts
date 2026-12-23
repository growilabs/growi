import { expect, test } from '@playwright/test';

import {
  createAttachmentSearchFixture,
  getAttachmentSearchConfig,
} from '../utils/api';

test.describe
  .serial('attachment search E2E fixture', () => {
    const fixture = createAttachmentSearchFixture();

    test.beforeAll(async ({ request }) => {
      await fixture.setUp(request);
    });

    test.afterAll(async ({ request }) => {
      await fixture.tearDown(request);
    });

    test('page search finds the page whose body matches, and only that one', async ({
      request,
    }) => {
      const { keyword, bodyMatchPage, attachmentOnlyPage } = fixture.data;
      const res = await request.get('/_api/search', { params: { q: keyword } });
      const json = await res.json();

      const pageIds = json.data.map(
        (item: { data: { _id: string } }) => item.data._id,
      );
      expect(pageIds).toContain(bodyMatchPage.pageId);
      expect(pageIds).not.toContain(attachmentOnlyPage.pageId);
    });

    test('attachment-only search finds both attachments under their pages', async ({
      request,
    }) => {
      const { keyword, bodyMatchPage, attachmentOnlyPage } = fixture.data;
      const res = await request.get('/_api/search', {
        params: { q: keyword, facet: 'attachments' },
      });
      const json = await res.json();

      const hits = json.data.flatMap(
        (item: {
          meta: {
            attachmentHits: {
              attachmentId: string;
              pageId: string;
              originalName: string;
            }[];
          };
        }) => item.meta.attachmentHits,
      );
      for (const page of [bodyMatchPage, attachmentOnlyPage]) {
        expect(hits).toContainEqual(
          expect.objectContaining({
            attachmentId: page.attachment.id,
            pageId: page.pageId,
            originalName: page.attachment.originalName,
          }),
        );
      }
    });

    test('tearing down disables the feature again', async ({ request }) => {
      await fixture.tearDown(request);

      const config = await getAttachmentSearchConfig(request);
      expect(config.extractorUri).toBeNull();
      expect(config.isAttachmentFullTextSearchEnabled).toBe(false);
    });
  });
