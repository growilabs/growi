/**
 * The tree a bulk-upsert leaves, checked against a real bare repository and
 * against what git's own index computes for the same file updates (only the
 * Mongo-backed models are mocked).
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { VaultInstructionDoc } from '@growi/core/dist/interfaces/vault';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

vi.mock('@growi/logger', () => ({
  loggerFactory: () => ({
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('../models/revision.js', () => ({
  RevisionModel: { findBodyById: vi.fn(), bodyQueryByIds: vi.fn() },
}));

vi.mock('../models/vault-namespace-state.js', () => ({
  VaultNamespaceStateModel: { upsertNamespace: vi.fn() },
}));

vi.mock('../models/vault-instruction.js', () => ({
  VaultInstructionModel: { supersedeUnprocessedBefore: vi.fn() },
}));

vi.mock('../models/vault-user-view.js', () => ({
  VaultUserViewModel: { deleteAll: vi.fn() },
}));

import { RevisionModel } from '../models/revision.js';
import { VaultNamespaceStateModel } from '../models/vault-namespace-state.js';

let repoDir: string;
let repoPath: string;
let storage: typeof import('./vault-repo-storage.js');
let applyInstruction: typeof import('./vault-namespace-builder.js').applyInstruction;

beforeAll(async () => {
  repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-builder-bulk-tree-'));
  repoPath = path.join(repoDir, 'repo.git');
  // The repo path is resolved from the environment once, at first use.
  vi.stubEnv('VAULT_REPO_PATH', repoPath);
  storage = await import('./vault-repo-storage.js');
  await storage.init();
  ({ applyInstruction } = await import('./vault-namespace-builder.js'));
});

afterAll(() => {
  storage.releaseObjectReader();
  fs.rmSync(repoDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(VaultNamespaceStateModel.upsertNamespace).mockResolvedValue({
    namespace: 'unused',
    commitOid: 'unused',
    version: 1,
    updatedAt: new Date(),
  });
});

function runGit(
  args: string[],
  options: { input?: string; env?: object } = {},
): string {
  return execFileSync('git', ['--git-dir', repoPath, ...args], {
    encoding: 'utf8',
    input: options.input,
    env: { ...process.env, ...options.env },
  }).trim();
}

interface Page {
  readonly pagePath: string;
  readonly body: string;
}

/** Makes the revision query yield the given documents, one at a time. */
function stubRevisionCursor(
  docs: () => AsyncGenerator<{ _id: string; body: string }>,
): void {
  vi.mocked(RevisionModel.bodyQueryByIds).mockReturnValue({
    query: { cursor: () => ({ [Symbol.asyncIterator]: docs }) },
  } as unknown as ReturnType<typeof RevisionModel.bodyQueryByIds>);
}

let instructionSeq = 0;

/** Applies one bulk-upsert writing `pages` in order; returns the new root tree. */
async function bulkUpsert(
  namespace: string,
  pages: ReadonlyArray<Page>,
): Promise<string> {
  const docs = pages.map((page, i) => ({
    _id: `rev-${instructionSeq}-${i}`,
    body: page.body,
  }));
  stubRevisionCursor(async function* () {
    yield* docs;
  });
  instructionSeq += 1;
  const instruction: VaultInstructionDoc = {
    _id: `inst-${instructionSeq}`,
    op: 'bulk-upsert',
    issuedAt: new Date('2024-01-01T00:00:00Z'),
    processedAt: null,
    attempts: 0,
    lastError: null,
    abandonedAt: null,
    payload: {
      namespace,
      entries: pages.map((page, i) => ({
        pageId: `page-${i}`,
        pagePath: page.pagePath,
        revisionId: docs[i]._id,
      })),
    },
  };
  await applyInstruction(instruction);
  return rootTreeOf(namespace);
}

function rootTreeOf(namespace: string): string {
  return runGit([
    'rev-parse',
    `refs/namespaces/${namespace}/refs/heads/main^{tree}`,
  ]);
}

/**
 * The root tree git's index produces from `baseTree` after adding each file
 * in order (a later file wins, also over a directory of the same name).
 */
function treeByGitIndex(
  baseTree: string | null,
  files: ReadonlyArray<{ filePath: string; body: string }>,
): string {
  const env = { GIT_INDEX_FILE: path.join(repoDir, `index-${Date.now()}`) };
  if (baseTree == null) {
    runGit(['read-tree', '--empty'], { env });
  } else {
    runGit(['read-tree', baseTree], { env });
  }
  for (const { filePath, body } of files) {
    const oid = runGit(['hash-object', '-w', '--stdin'], { input: body });
    runGit(
      [
        'update-index',
        '--add',
        '--replace',
        '--cacheinfo',
        `100644,${oid},${filePath}`,
      ],
      { env },
    );
  }
  return runGit(['write-tree'], { env });
}

function treeObjects(): Set<string> {
  const lines = runGit([
    'cat-file',
    '--batch-all-objects',
    '--batch-check=%(objecttype) %(objectname)',
  ]);
  return new Set(
    lines
      .split('\n')
      .filter((line) => line.startsWith('tree '))
      .map((line) => line.slice('tree '.length)),
  );
}

describe('bulk-upsert builds the same tree as applying each file in turn', () => {
  const NAMESPACE = 'tree-equivalence';
  let baseTree: string;

  beforeAll(async () => {
    baseTree = await bulkUpsert(NAMESPACE, [
      { pagePath: '/top', body: 'top' },
      { pagePath: '/a/b/c/deep', body: 'deep' },
      { pagePath: '/a/b/sibling', body: 'sibling' },
      { pagePath: '/untouched/x', body: 'x' },
      { pagePath: '/untouched/y/z', body: 'z' },
    ]);
    expect(baseTree).toBe(
      treeByGitIndex(null, [
        { filePath: 'top.md', body: 'top' },
        { filePath: 'a/b/c/deep.md', body: 'deep' },
        { filePath: 'a/b/sibling.md', body: 'sibling' },
        { filePath: 'untouched/x.md', body: 'x' },
        { filePath: 'untouched/y/z.md', body: 'z' },
      ]),
    );
  });

  it('updates, adds and nests files on top of an existing tree', async () => {
    const result = await bulkUpsert(NAMESPACE, [
      { pagePath: '/a/b/c/deep', body: 'deep v2' },
      { pagePath: '/a/b/new', body: 'new in an existing directory' },
      { pagePath: '/a/fresh/dir/page', body: 'new directories' },
      { pagePath: '/top', body: 'top v2' },
      { pagePath: '/a', body: 'a page next to its own directory' },
    ]);

    expect(result).toBe(
      treeByGitIndex(baseTree, [
        { filePath: 'a/b/c/deep.md', body: 'deep v2' },
        { filePath: 'a/b/new.md', body: 'new in an existing directory' },
        { filePath: 'a/fresh/dir/page.md', body: 'new directories' },
        { filePath: 'top.md', body: 'top v2' },
        { filePath: 'a.md', body: 'a page next to its own directory' },
      ]),
    );
  });

  it('keeps the later entry when one instruction writes a file twice', async () => {
    const start = rootTreeOf(NAMESPACE);

    const result = await bulkUpsert(NAMESPACE, [
      { pagePath: '/twice/page', body: 'first' },
      { pagePath: '/twice/page', body: 'second' },
    ]);

    expect(result).toBe(
      treeByGitIndex(start, [{ filePath: 'twice/page.md', body: 'second' }]),
    );
  });

  it('keeps whichever of a file and a directory of the same name comes later', async () => {
    // "/x.md/child" needs a directory "x.md"; the page "/x" is the file "x.md".
    const start = rootTreeOf(NAMESPACE);
    const fileLast = [
      { pagePath: '/x.md/child', body: 'child' },
      { pagePath: '/x', body: 'x' },
    ];
    const dirLast = [...fileLast].reverse();

    expect(await bulkUpsert(NAMESPACE, fileLast)).toBe(
      treeByGitIndex(start, [
        { filePath: 'x.md/child.md', body: 'child' },
        { filePath: 'x.md', body: 'x' },
      ]),
    );
    const afterFileLast = rootTreeOf(NAMESPACE);
    expect(await bulkUpsert(NAMESPACE, dirLast)).toBe(
      treeByGitIndex(afterFileLast, [
        { filePath: 'x.md', body: 'x' },
        { filePath: 'x.md/child.md', body: 'child' },
      ]),
    );
  });

  it('writes each changed directory once, not once per file', async () => {
    const before = treeObjects();

    const result = await bulkUpsert(
      'tree-count',
      Array.from({ length: 30 }, (_, i) => ({
        pagePath: `/dir/sub/page-${i}`,
        body: `body ${i}`,
      })),
    );

    const added = [...treeObjects()].filter((oid) => !before.has(oid));
    // The root, "dir" and "dir/sub": the only trees the result is made of.
    expect(added).toHaveLength(3);
    expect(added).toContain(result);
  });
});
