/**
 * Viewer-condition guard.
 *
 * `generateGrantCondition`, `addConditionToFilteringByViewer` and
 * `addConditionToFilteringByViewerToEdit` filter by grant only, so a caller
 * that uses them directly skips the rules `addViewerCondition` layers on top
 * (for example hiding user pages when they are disabled). They may be used
 * only from the files on ALLOWED_FILES; everything else goes through
 * `addViewerCondition` or a `*AndViewer` finder.
 *
 * Identifiers are matched by AST node, so comments and string literals are
 * ignored and `addConditionToFilteringByViewerForList` is not matched.
 *
 * Usage:
 *   node tools/lint/viewer-condition-guard.cjs <dir> [...dirs]
 *   Exits with code 1 if any violations are found.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const jscodeshift = require('jscodeshift');

const GRANT_ONLY_IDENTIFIERS = new Set([
  'generateGrantCondition',
  'addConditionToFilteringByViewer',
  'addConditionToFilteringByViewerToEdit',
]);

// Paths are relative to apps/app/src.
const ALLOWED_FILES = [
  'server/models/page.ts',
  'server/models/obsolete-page.js',
  'server/service/page-grant.ts',
  'server/service/page/index.ts',
  'server/service/page/duplicate/run-descendant-duplication-v4.ts',
  'server/service/activity/build-listable-page-filter.ts',
  'features/growi-vault/server/services/reconcile/reconcile-acl-evaluator.ts',
  'migrations/20261207120000-delete-subscriptions-to-unviewable-pages.js',
];

const isAllowedFile = (filename) => {
  const normalized = filename.split(path.sep).join('/');
  return ALLOWED_FILES.some(
    (allowed) =>
      normalized === `src/${allowed}` || normalized.endsWith(`/src/${allowed}`),
  );
};

/**
 * @param {string} source file contents
 * @param {string} filename used in violation records and the allow-list check
 * @returns {{ file: string, line: number, rule: string, detail: string }[]}
 */
const collectViolations = (source, filename) => {
  if (isAllowedFile(filename)) return [];
  // Parsing is the expensive part and almost no file mentions these names.
  if (![...GRANT_ONLY_IDENTIFIERS].some((name) => source.includes(name))) {
    return [];
  }

  const j = jscodeshift.withParser(
    /\.(tsx|jsx)$/.test(filename) ? 'tsx' : 'ts',
  );
  let root;
  try {
    root = j(source);
  } catch (e) {
    return [
      { file: filename, line: 0, rule: 'parse-error', detail: String(e) },
    ];
  }

  const violations = [];
  root.find(j.Identifier).forEach((p) => {
    const { name } = p.node;
    if (!GRANT_ONLY_IDENTIFIERS.has(name)) return;
    violations.push({
      file: filename,
      line: p.node.loc ? p.node.loc.start.line : 0,
      rule: 'viewer-condition',
      detail: `${name} is the grant-only filter; use addViewerCondition or a *AndViewer finder, or add the file to the allow list with a reason`,
    });
  });
  return violations;
};

const collectTargetFiles = (dir) => {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
      out.push(...collectTargetFiles(full));
      continue;
    }
    if (!/\.(js|ts|tsx)$/.test(entry.name)) continue;
    if (/\.(spec|integ)\.(js|ts|tsx)$/.test(entry.name)) continue;
    out.push(full);
  }
  return out;
};

const main = () => {
  const targets = process.argv.slice(2);
  if (targets.length === 0) {
    process.stderr.write(
      'usage: node viewer-condition-guard.cjs <dir> [...dirs]\n',
    );
    process.exit(2);
  }
  const violations = [];
  let fileCount = 0;
  for (const target of targets) {
    for (const file of collectTargetFiles(target)) {
      fileCount += 1;
      violations.push(
        ...collectViolations(fs.readFileSync(file, 'utf8'), file),
      );
    }
  }
  if (violations.length > 0) {
    for (const v of violations) {
      process.stderr.write(`${v.file}:${v.line} [${v.rule}] ${v.detail}\n`);
    }
    process.stderr.write(
      `viewer-condition-guard: ${violations.length} violation(s) in ${fileCount} file(s)\n`,
    );
    process.exit(1);
  }
  process.stdout.write(
    `viewer-condition-guard: OK (${fileCount} files checked)\n`,
  );
};

module.exports = { collectViolations };

if (require.main === module) {
  main();
}
