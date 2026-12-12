import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { collectViolations } = require('./viewer-condition-guard.cjs');

type Violation = { file: string; line: number; rule: string; detail: string };

const check = (source: string, filename = 'src/server/routes/fixture.ts') =>
  collectViolations(source, filename) as Violation[];

describe('viewer-condition-guard', () => {
  it.each([
    'generateGrantCondition',
    'addConditionToFilteringByViewer',
    'addConditionToFilteringByViewerToEdit',
  ])('flags %s used outside the allow list', (identifier) => {
    const violations = check(`await Page.${identifier}(builder, user);`);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      file: 'src/server/routes/fixture.ts',
      line: 1,
      rule: 'viewer-condition',
    });
    expect(violations[0].detail).toContain(identifier);
  });

  it('reports the line of each use', () => {
    const violations = check(
      ['const a = 1;', '', 'Page.addConditionToFilteringByViewer(b, u);'].join(
        '\n',
      ),
    );
    expect(violations.map((v) => v.line)).toEqual([3]);
  });

  it('does not flag the list variant of the filter', () => {
    expect(
      check('await Page.addConditionToFilteringByViewerForList(b, u);'),
    ).toEqual([]);
  });

  it('does not flag names in comments or string literals', () => {
    const src = `
// addConditionToFilteringByViewer is the grant-only filter
/** generateGrantCondition */
const a = 'addConditionToFilteringByViewerToEdit';
const b = \`generateGrantCondition\`;
`;
    expect(check(src)).toEqual([]);
  });

  it('does not flag an allow-listed file', () => {
    const src = 'Page.generateGrantCondition(user, groups);';
    expect(check(src, '/repo/apps/app/src/server/models/page.ts')).toEqual([]);
    expect(
      check(
        src,
        '/repo/apps/app/src/features/growi-vault/server/services/reconcile/reconcile-acl-evaluator.ts',
      ),
    ).toEqual([]);
  });

  it('flags a file whose path only resembles an allow-listed one', () => {
    const src = 'Page.generateGrantCondition(user, groups);';
    expect(check(src, 'src/server/models/page.tsx')).toHaveLength(1);
  });

  it('parses both TypeScript and JavaScript syntax', () => {
    expect(
      check(
        'const f = (x: number): number => x; Page.generateGrantCondition(u, g);',
        'src/a.ts',
      ),
    ).toHaveLength(1);
    expect(
      check(
        'module.exports = (u, g) => Page.generateGrantCondition(u, g);',
        'src/a.js',
      ),
    ).toHaveLength(1);
    expect(
      check(
        'const el = <div>{Page.generateGrantCondition(u, g)}</div>;',
        'src/a.tsx',
      ),
    ).toHaveLength(1);
  });
});
