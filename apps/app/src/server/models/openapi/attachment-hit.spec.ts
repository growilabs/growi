import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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

    it('describes the facet=attachments shape in the apiv1 /search response', () => {
      const response = apiv1.paths['/search'].get.responses['200'];
      const serialized = JSON.stringify(response);

      expect(serialized).toContain('#/components/schemas/AttachmentHit');
      expect(serialized).toContain('attachmentHits');
      expect(serialized).toContain('primaryResultIncomplete');
      expect(serialized).toContain('hitsCount');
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

    it.each([
      ['apiv3.json'],
      ['apiv1.json'],
    ])('passes oas-validate for %s', (file) => {
      const result = spawnSync(
        'node',
        [
          join(APP_ROOT, 'node_modules/swagger2openapi/oas-validate'),
          join(dir, file),
        ],
        { encoding: 'utf8' },
      );

      expect(result.status, result.stdout + result.stderr).toBe(0);
    });
  },
);
