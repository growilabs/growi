import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import type {
  IAttachmentHit,
  ISnippetSegment,
} from '~/features/search-attachments/interfaces/attachment-search';

/**
 * The attachment search APIs reach the AI tooling (MCP server, SDK) only
 * through the generated OpenAPI documents, so this runs the real generator
 * scripts and checks what they publish.
 */

const APP_ROOT = resolve(import.meta.dirname, '..', '..', '..', '..');

// The `satisfies` clauses make these lists a compile-time mirror of the
// interfaces: this file is under src/, which tsgo type-checks, so adding or
// removing a field on the interface fails type-checking here.
const ATTACHMENT_HIT_KEYS = {
  attachmentId: true,
  pageId: true,
  fileName: true,
  originalName: true,
  fileFormat: true,
  fileSize: true,
  snippets: true,
  pageNumber: true,
  label: true,
} satisfies Record<keyof IAttachmentHit, true>;

const SNIPPET_SEGMENT_KEYS = {
  text: true,
  highlighted: true,
} satisfies Record<keyof ISnippetSegment, true>;

// biome-ignore lint/suspicious/noExplicitAny: parsed OpenAPI JSON is walked untyped
type JsonObject = Record<string, any>;

/**
 * Builds a zod validator from a generated response schema. zod resolves refs
 * through a `definitions` map, so the document's component schemas are moved
 * there and the `$ref` targets are rewritten to match.
 */
const toValidator = (doc: JsonObject, schema: JsonObject): z.ZodType =>
  z.fromJSONSchema(
    JSON.parse(
      JSON.stringify({
        ...schema,
        definitions: doc.components.schemas,
      }).replaceAll('#/components/schemas/', '#/definitions/'),
    ),
    { defaultTarget: 'openapi-3.0' },
  );

describe.skipIf(process.platform === 'win32')(
  'attachment search OpenAPI documents',
  () => {
    let dir: string;
    let apiv3: JsonObject;
    let apiv1: JsonObject;

    const generate = (script: string, out: string): JsonObject => {
      const result = spawnSync('sh', [`bin/openapi/${script}`], {
        cwd: APP_ROOT,
        encoding: 'utf8',
        env: {
          ...process.env,
          OUT: out,
          PATH: `${join(APP_ROOT, 'node_modules', '.bin')}${delimiter}${process.env.PATH ?? ''}`,
        },
      });
      expect(result.status, result.stderr).toBe(0);
      return JSON.parse(readFileSync(out, 'utf8'));
    };

    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), 'attachment-search-openapi-'));
      apiv3 = generate('generate-spec-apiv3.sh', join(dir, 'apiv3.json'));
      apiv1 = generate('generate-spec-apiv1.sh', join(dir, 'apiv1.json'));
    }, 120_000);

    afterAll(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('publishes GET /search/attachments in the apiv3 document with an operationId', () => {
      const operation = apiv3.paths['/search/attachments']?.get;

      expect(operation).toBeDefined();
      expect(operation.operationId).toEqual(expect.any(String));
      expect(operation.parameters.map((p: JsonObject) => p.name)).toEqual(
        expect.arrayContaining(['q', 'pageIds']),
      );
      expect(Object.keys(operation.responses)).toEqual(
        expect.arrayContaining(['200', '400', '403', '500', '503']),
      );
      expect(JSON.stringify(operation.responses['200'])).toContain(
        '#/components/schemas/AttachmentHit',
      );
    });

    it('does not publish the admin or re-extraction attachment routes', () => {
      const paths = Object.keys(apiv3.paths);

      expect(paths).not.toContain('/admin/attachment-search/config');
      expect(paths).not.toContain('/admin/attachment-search/failures');
      expect(paths).not.toContain('/attachments/{id}/reextract');
    });

    it('lists every tag of GET /search/attachments in an x-tagGroups group', () => {
      const tags: string[] = apiv3.paths['/search/attachments'].get.tags;
      const grouped = new Set(
        apiv3['x-tagGroups'].flatMap((g: JsonObject) => g.tags),
      );

      expect(tags.length).toBeGreaterThan(0);
      for (const tag of tags) {
        expect(grouped, `tag ${tag} is hidden in Redoc`).toContain(tag);
      }
    });

    describe('apiv1 GET /search 200 response', () => {
      const responseSchema = (): JsonObject =>
        apiv1.paths['/search'].get.responses['200'].content['application/json']
          .schema;

      const validator = (): z.ZodType => toValidator(apiv1, responseSchema());

      // The data / meta block of the response, after the ok-wrapper allOf
      const bodyProperties = (): JsonObject =>
        responseSchema().allOf.find((s: JsonObject) => s.properties?.data)
          .properties;

      const pageDocument = {
        _id: '5f9b3c0a8e1d2a0012345678',
        path: '/docs/spec',
      };
      const hit = {
        attachmentId: '5f9b3c0a8e1d2a0012345679',
        pageId: pageDocument._id,
        fileName: 'stored-name.pdf',
        originalName: 'spec.pdf',
        fileFormat: 'application/pdf',
        fileSize: 1024,
        snippets: [{ text: 'a match', highlighted: true }],
        pageNumber: null,
        label: null,
      };

      it('describes every item as { data, meta } with the attachment hits in meta', () => {
        const items = bodyProperties().data.items;
        const meta = items.properties.meta.properties;

        expect(items.oneOf).toBeUndefined();
        expect(items.required).toEqual(['data']);
        expect(items.properties.data.$ref).toBe('#/components/schemas/Page');
        expect(meta.attachmentHits.items.$ref).toBe(
          '#/components/schemas/AttachmentHit',
        );
        expect(meta.bookmarkCount.type).toBe('integer');
        expect(Object.keys(meta.elasticSearchResult.properties).sort()).toEqual(
          ['highlightedPath', 'snippet'],
        );
      });

      it('accepts a plain page search response', () => {
        const body = {
          ok: true,
          meta: { took: 4, total: 1, hitsCount: 1 },
          data: [
            {
              data: pageDocument,
              meta: {
                bookmarkCount: 2,
                elasticSearchResult: {
                  snippet: '<em>match</em>',
                  highlightedPath: null,
                },
              },
            },
          ],
        };

        expect(validator().safeParse(body).success).toBe(true);
      });

      it('accepts a facet=attachments response whose page also matches the query', () => {
        const body = {
          ok: true,
          meta: {
            facet: 'attachments',
            total: null,
            hitsCount: 1,
            primaryResultIncomplete: false,
          },
          data: [
            {
              data: pageDocument,
              meta: {
                bookmarkCount: 0,
                elasticSearchResult: { snippet: null, highlightedPath: null },
                attachmentHits: [hit],
              },
            },
          ],
        };

        expect(validator().safeParse(body).success).toBe(true);
      });

      it('accepts a facet=attachments item that carries only attachment hits', () => {
        const body = {
          ok: true,
          meta: {
            facet: 'attachments',
            total: null,
            hitsCount: 1,
            primaryResultIncomplete: true,
          },
          data: [{ data: pageDocument, meta: { attachmentHits: [hit] } }],
        };

        expect(validator().safeParse(body).success).toBe(true);
      });

      it('rejects an attachment hit that lacks a required field', () => {
        const { fileName: _omitted, ...brokenHit } = hit;
        const body = {
          ok: true,
          meta: {
            facet: 'attachments',
            total: null,
            hitsCount: 1,
            primaryResultIncomplete: false,
          },
          data: [{ data: pageDocument, meta: { attachmentHits: [brokenHit] } }],
        };

        expect(validator().safeParse(body).success).toBe(false);
      });
      it('rejects an attachment hit whose label is not a string', () => {
        const body = {
          ok: true,
          meta: {
            facet: 'attachments',
            total: null,
            hitsCount: 1,
            primaryResultIncomplete: false,
          },
          data: [
            {
              data: pageDocument,
              meta: { attachmentHits: [{ ...hit, label: 3 }] },
            },
          ],
        };

        expect(validator().safeParse(body).success).toBe(false);
      });
    });

    it.each([
      ['apiv3', () => apiv3],
      ['apiv1', () => apiv1],
    ])('defines AttachmentHit and SnippetSegment in the %s document without field drift', (_name, doc) => {
      const { schemas } = doc().components;

      expect(Object.keys(schemas.AttachmentHit.properties).sort()).toEqual(
        Object.keys(ATTACHMENT_HIT_KEYS).sort(),
      );
      expect([...schemas.AttachmentHit.required].sort()).toEqual(
        Object.keys(ATTACHMENT_HIT_KEYS).sort(),
      );
      expect(Object.keys(schemas.SnippetSegment.properties).sort()).toEqual(
        Object.keys(SNIPPET_SEGMENT_KEYS).sort(),
      );
      expect(schemas.AttachmentHit.properties.pageNumber.nullable).toBe(true);
      expect(schemas.AttachmentHit.properties.label.nullable).toBe(true);
    });
  },
);
