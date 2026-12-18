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

// Each tree write holds compression buffers outside the V8 heap, so how many
// run at once bounds the memory of one bulk-upsert.
const treeWrites = vi.hoisted(() => ({ inFlight: 0, max: 0 }));
vi.mock('./vault-repo-storage.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('./vault-repo-storage.js')>();
  return {
    ...actual,
    writeTree: async (...args: Parameters<typeof actual.writeTree>) => {
      treeWrites.inFlight += 1;
      treeWrites.max = Math.max(treeWrites.max, treeWrites.inFlight);
      try {
        return await actual.writeTree(...args);
      } finally {
        treeWrites.inFlight -= 1;
      }
    },
  };
});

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
  docs: () => Iterable<{ _id: string; body: string }>,
): void {
  vi.mocked(RevisionModel.bodyQueryByIds).mockReturnValue({
    query: {
      cursor: () => ({
        [Symbol.asyncIterator]: async function* () {
          yield* docs();
        },
      }),
    },
  });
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
  stubRevisionCursor(function* () {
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

  it('writes one tree at a time, however many directories change', async () => {
    treeWrites.max = 0;

    await bulkUpsert(
      'tree-concurrency',
      Array.from({ length: 50 }, (_, i) => ({
        pagePath: `/user/u${i}/page`,
        body: `body ${i}`,
      })),
    );

    expect(treeWrites.max).toBe(1);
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

describe('bulk-upsert reads revision bodies as a stream', () => {
  const NAMESPACE = 'streaming';

  function hasObject(oid: string): boolean {
    try {
      runGit(['cat-file', '-e', oid]);
      return true;
    } catch {
      return false;
    }
  }

  function blobOidOf(body: string): string {
    return runGit(['hash-object', '--stdin'], { input: body });
  }

  function instructionFor(
    entries: ReadonlyArray<{ pagePath: string; revisionId: string }>,
  ): VaultInstructionDoc {
    instructionSeq += 1;
    return {
      _id: `inst-${instructionSeq}`,
      op: 'bulk-upsert',
      issuedAt: new Date('2024-01-01T00:00:00Z'),
      processedAt: null,
      attempts: 0,
      lastError: null,
      abandonedAt: null,
      payload: {
        namespace: NAMESPACE,
        entries: entries.map((e, i) => ({ pageId: `page-${i}`, ...e })),
      },
    };
  }

  it('writes the bodies already read before it asks for the last one', async () => {
    const bodies = Array.from({ length: 60 }, (_, i) => `streamed ${i}`);
    let writtenBeforeLast = 0;
    stubRevisionCursor(function* () {
      for (const [i, body] of bodies.entries()) {
        if (i === bodies.length - 1) {
          writtenBeforeLast = bodies
            .slice(0, -1)
            .filter((b) => hasObject(blobOidOf(b))).length;
        }
        yield { _id: `stream-${i}`, body };
      }
    });

    await applyInstruction(
      instructionFor(
        bodies.map((_, i) => ({
          pagePath: `/s/${i}`,
          revisionId: `stream-${i}`,
        })),
      ),
    );

    // At most 16 writes are in flight at a time.
    expect(writtenBeforeLast).toBeGreaterThanOrEqual(bodies.length - 1 - 16);
  });

  it('places each page by its entry, whatever order the revisions arrive in', async () => {
    stubRevisionCursor(function* () {
      yield { _id: 'order-2', body: 'second' };
      yield { _id: 'order-1', body: 'first' };
    });
    const start = rootTreeOf(NAMESPACE);

    await applyInstruction(
      instructionFor([
        { pagePath: '/order/same', revisionId: 'order-1' },
        { pagePath: '/order/same', revisionId: 'order-2' },
        { pagePath: '/order/other', revisionId: 'order-1' },
      ]),
    );

    expect(rootTreeOf(NAMESPACE)).toBe(
      treeByGitIndex(start, [
        { filePath: 'order/same.md', body: 'second' },
        { filePath: 'order/other.md', body: 'first' },
      ]),
    );
  });

  it('writes an empty file for a revision document without a body', async () => {
    stubRevisionCursor(function* () {
      yield { _id: 'no-body' } as { _id: string; body: string };
    });
    const start = rootTreeOf(NAMESPACE);

    await applyInstruction(
      instructionFor([{ pagePath: '/no-body', revisionId: 'no-body' }]),
    );

    expect(rootTreeOf(NAMESPACE)).toBe(
      treeByGitIndex(start, [{ filePath: 'no-body.md', body: '' }]),
    );
  });

  it('fails without a commit when reading the revisions fails partway', async () => {
    stubRevisionCursor(function* () {
      yield { _id: 'before-failure', body: 'read before the failure' };
      throw new Error('cursor failed');
    });
    const start = rootTreeOf(NAMESPACE);

    await expect(
      applyInstruction(
        instructionFor([
          { pagePath: '/cursor/a', revisionId: 'before-failure' },
          { pagePath: '/cursor/b', revisionId: 'after-failure' },
        ]),
      ),
    ).rejects.toThrow('cursor failed');

    expect(rootTreeOf(NAMESPACE)).toBe(start);
  });

  it('fails without a commit, and stops reading, when a body cannot be written', async () => {
    const objectsDir = path.join(repoPath, 'objects');
    let yielded = 0;
    stubRevisionCursor(function* () {
      for (let i = 0; i < 100; i++) {
        yielded += 1;
        yield { _id: `unwritable-${i}`, body: `never stored ${i}` };
      }
    });
    const start = rootTreeOf(NAMESPACE);
    fs.chmodSync(objectsDir, 0o555);
    try {
      await expect(
        applyInstruction(
          instructionFor(
            Array.from({ length: 100 }, (_, i) => ({
              pagePath: `/unwritable/${i}`,
              revisionId: `unwritable-${i}`,
            })),
          ),
        ),
      ).rejects.toThrow();
    } finally {
      fs.chmodSync(objectsDir, 0o755);
    }

    expect(rootTreeOf(NAMESPACE)).toBe(start);
    expect(yielded).toBeLessThan(100);
  });
});
