import { readFileSync } from 'node:fs';
import path from 'node:path';
import swaggerJsdoc from 'swagger-jsdoc';

const APP_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const ROUTES_GLOB = 'src/features/change-proposal-ai/server/routes/*.ts';

type PathItem = Record<string, { tags?: string[]; responses?: object }>;

const EXPECTED_OPERATIONS: [string, string][] = [
  ['/change-proposal-ai/drafts/{id}', 'get'],
  ['/change-proposal-ai/drafts/{id}/confirm', 'post'],
  ['/change-proposal-ai/drafts/{id}/cancel', 'post'],
  ['/change-proposal-ai/records/{proposalId}', 'get'],
];

describe('change-proposal-ai OpenAPI documentation', () => {
  it('documents the four routes under the ChangeProposalAi tag', () => {
    // WHY: swagger-jsdoc types its result as a bare object.
    const spec = swaggerJsdoc({
      definition: {
        openapi: '3.0.1',
        info: { title: 'test', version: '0.0.0' },
      },
      apis: [path.join(APP_ROOT, ROUTES_GLOB)],
      failOnErrors: true,
    }) as { paths?: Record<string, PathItem> };
    const paths = spec.paths ?? {};

    const documented = Object.entries(paths).flatMap(([route, item]) =>
      Object.keys(item).map((method) => [route, method]),
    );
    expect(documented).toEqual(expect.arrayContaining(EXPECTED_OPERATIONS));
    expect(documented).toHaveLength(EXPECTED_OPERATIONS.length);
    for (const [route, method] of EXPECTED_OPERATIONS) {
      const operation = paths[route]?.[method];
      expect(operation?.tags).toEqual(['ChangeProposalAi']);
      expect(operation?.responses).toBeDefined();
    }
  });

  it('is scanned by the apiv3 spec generation script and grouped in the docs', () => {
    const script = readFileSync(
      path.join(APP_ROOT, 'bin/openapi/generate-spec-apiv3.sh'),
      'utf8',
    );
    const definition = readFileSync(
      path.join(APP_ROOT, 'bin/openapi/definition-apiv3.cjs'),
      'utf8',
    );

    expect(script).toContain(`"\${APP_PATH}/${ROUTES_GLOB}"`);
    expect(definition).toContain("'ChangeProposalAi'");
  });
});
