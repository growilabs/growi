/**
 * The tree applyNamespaceChanges leaves, checked against a real bare
 * repository and against what git's own index computes for the same changes
 * (only the Mongo-backed models are mocked).
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type { FileChange } from './placement/types.js';

vi.mock('@growi/logger', () => ({
  loggerFactory: () => ({
    warn: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

vi.mock('../models/vault-namespace-state.js', () => ({
  VaultNamespaceStateModel: { upsertNamespace: vi.fn() },
}));

// Each tree write holds compression buffers outside the V8 heap, so how many
// run at once bounds the memory of one commit.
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

import { VaultNamespaceStateModel } from '../models/vault-namespace-state.js';
import * as VaultPathMapper from './vault-path-mapper.js';

let repoDir: string;
let repoPath: string;
let storage: typeof import('./vault-repo-storage.js');
let builder: typeof import('./vault-namespace-builder.js');

beforeAll(async () => {
  repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-builder-changes-'));
  repoPath = path.join(repoDir, 'repo.git');
  // The repo path is resolved from the environment once, at first use.
  vi.stubEnv('VAULT_REPO_PATH', repoPath);
  storage = await import('./vault-repo-storage.js');
  await storage.init();
  builder = await import('./vault-namespace-builder.js');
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
    stdio: ['pipe', 'pipe', 'pipe'],
  }).trim();
}

/** A change as a test states it: a body to write, or null to delete. */
type Change = readonly [filePath: string, body: string | null];

function blobOf(body: string): string {
  return runGit(['hash-object', '-w', '--stdin'], { input: body });
}

function toFileChanges(changes: readonly Change[]): FileChange[] {
  return changes.map(([filePath, body]) =>
    body == null
      ? { kind: 'delete', filePath }
      : { kind: 'write', filePath, blobOid: blobOf(body) },
  );
}

function headOf(namespace: string): string | null {
  try {
    return runGit([
      'rev-parse',
      '--verify',
      `refs/namespaces/${namespace}/refs/heads/main`,
    ]);
  } catch {
    return null;
  }
}

function rootTreeOf(namespace: string): string {
  return runGit([
    'rev-parse',
    `refs/namespaces/${namespace}/refs/heads/main^{tree}`,
  ]);
}

async function apply(
  namespace: string,
  changes: readonly Change[],
): Promise<void> {
  await builder.applyNamespaceChanges(
    namespace,
    toFileChanges(changes),
    'test',
  );
}

let indexSeq = 0;

/**
 * The root tree git's index produces from `baseTree` after removing the
 * deleted files and then adding the written ones. Without `--replace`, git
 * refuses a file and a directory of the same name, so this throws then.
 */
function treeByGitIndex(
  baseTree: string | null,
  changes: readonly Change[],
): string {
  indexSeq += 1;
  const env = { GIT_INDEX_FILE: path.join(repoDir, `index-${indexSeq}`) };
  runGit(
    baseTree == null ? ['read-tree', '--empty'] : ['read-tree', baseTree],
    {
      env,
    },
  );
  for (const [filePath, body] of changes) {
    if (body == null) {
      // Mode 0 removes the entry; --force-remove would need a work tree.
      runGit(['update-index', '--index-info'], {
        env,
        input: `0 ${'0'.repeat(40)}\t${filePath}\n`,
      });
    }
  }
  for (const [filePath, body] of changes) {
    if (body != null) {
      runGit(
        [
          'update-index',
          '--add',
          '--cacheinfo',
          `100644,${blobOf(body)},${filePath}`,
        ],
        { env },
      );
    }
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

const BASE: readonly Change[] = [
  ['top.md', 'top'],
  ['a/b/c/deep.md', 'deep'],
  ['a/b/sibling.md', 'sibling'],
  ['lonely/only/child.md', 'only child'],
  ['untouched/x.md', 'x'],
  ['dir-or-file.md/inside.md', 'inside'],
];

describe('applyNamespaceChanges builds the same tree as git index', () => {
  it('writes files into a namespace that has no commit yet', async () => {
    await apply('fresh', BASE);

    expect(rootTreeOf('fresh')).toBe(treeByGitIndex(null, BASE));
    expect(VaultNamespaceStateModel.upsertNamespace).toHaveBeenCalledWith(
      'fresh',
      headOf('fresh'),
    );
  });

  it('writes, deletes and removes the directories left empty in one commit', async () => {
    await apply('mixed', BASE);
    const start = rootTreeOf('mixed');
    const parent = headOf('mixed');
    const changes: Change[] = [
      ['a/b/c/deep.md', null], // empties a/b/c
      ['a/b/sibling.md', 'sibling v2'],
      ['a/new/page.md', 'new'],
      ['lonely/only/child.md', null], // empties lonely/only and lonely
      ['top.md', null],
      ['untouched/missing.md', null], // already absent
      ['nowhere/at/all.md', null], // no such directory
      ['untouched/x.md/below.md', null], // a file stands where the directory would be
      ['dir-or-file.md', null], // a directory, not a file: kept
    ];

    await apply('mixed', changes);

    expect(rootTreeOf('mixed')).toBe(treeByGitIndex(start, changes));
    expect(
      runGit([
        'rev-list',
        '--parents',
        '-n',
        '1',
        'refs/namespaces/mixed/refs/heads/main',
      ]),
    ).toBe(`${headOf('mixed')} ${parent}`);
  });

  it('commits the empty tree when every file is deleted', async () => {
    await apply('emptied', [
      ['dir/only.md', 'only'],
      ['root.md', 'root'],
    ]);
    const start = rootTreeOf('emptied');
    const changes: Change[] = [
      ['dir/only.md', null],
      ['root.md', null],
    ];

    await apply('emptied', changes);

    expect(rootTreeOf('emptied')).toBe(treeByGitIndex(start, changes));
  });

  it('gives the same tree whatever the order of the changes', async () => {
    await apply('order-a', BASE);
    await apply('order-b', BASE);
    const changes: Change[] = [
      ['a/b/c/deep.md', null],
      ['a/b/c/again.md', 'again'],
      ['z/last.md', 'last'],
      ['top.md', 'top v2'],
    ];

    await apply('order-a', changes);
    await apply('order-b', [...changes].reverse());

    expect(rootTreeOf('order-b')).toBe(rootTreeOf('order-a'));
  });

  it('writes only the directories that change, each once', async () => {
    await apply('tree-count', [
      ['p/q/x.md', 'x'],
      ['p/r/y.md', 'y'],
      ['p/s/z.md', 'z'],
      ['other/w.md', 'w'],
    ]);
    const before = treeObjects();

    await apply('tree-count', [
      ['p/q/x.md', 'x changed'],
      ['p/q/x2.md', 'x2 added'],
      ['p/r/y.md', null], // empties p/r
      ['other/missing.md', null], // changes nothing in other
    ]);

    const added = [...treeObjects()].filter((oid) => !before.has(oid));
    // The root, "p" and "p/q": the only trees that changed.
    expect(added).toHaveLength(3);
    expect(added).toContain(rootTreeOf('tree-count'));
  });

  it('writes one tree at a time, however many directories change', async () => {
    treeWrites.max = 0;

    await apply(
      'tree-concurrency',
      Array.from(
        { length: 50 },
        (_, i): Change => [`user/u${i}/page.md`, `body ${i}`],
      ),
    );

    expect(treeWrites.max).toBe(1);
  });
});

describe('applyNamespaceChanges makes no commit when nothing changes', () => {
  it('does not create a namespace for deletes alone', async () => {
    await apply('never-written', [['gone.md', null]]);

    expect(headOf('never-written')).toBeNull();
    expect(VaultNamespaceStateModel.upsertNamespace).not.toHaveBeenCalled();
  });

  it('does not commit a write of the file already there or a delete of an absent one', async () => {
    await apply('steady', BASE);
    const head = headOf('steady');
    vi.mocked(VaultNamespaceStateModel.upsertNamespace).mockClear();

    await apply('steady', [
      ['a/b/sibling.md', 'sibling'],
      ['a/b/absent.md', null],
    ]);

    expect(headOf('steady')).toBe(head);
    expect(VaultNamespaceStateModel.upsertNamespace).not.toHaveBeenCalled();
  });
});

describe('a file and a directory of the same name', () => {
  // The path mapper does produce both: the page "/A" is the file "A.md", and
  // the page "/A.md/B" needs a directory "A.md".
  const file = VaultPathMapper.map('/A');
  const fileBelow = VaultPathMapper.map('/A.md/B');

  it('come from two pages through the path mapper', () => {
    expect(file).toBe('A.md');
    expect(fileBelow).toBe('A.md/B.md');
  });

  it('lets a file take the place of a directory the same call empties', async () => {
    await apply('dir-to-file', [[fileBelow, 'below']]);
    const start = rootTreeOf('dir-to-file');
    const changes: Change[] = [
      [file, 'file'],
      [fileBelow, null],
    ];

    await apply('dir-to-file', changes);

    expect(rootTreeOf('dir-to-file')).toBe(treeByGitIndex(start, changes));
  });

  it('lets a directory take the place of a file the same call deletes', async () => {
    await apply('file-to-dir', [[file, 'file']]);
    const start = rootTreeOf('file-to-dir');
    const changes: Change[] = [
      [fileBelow, 'below'],
      [file, null],
    ];

    await apply('file-to-dir', changes);

    expect(rootTreeOf('file-to-dir')).toBe(treeByGitIndex(start, changes));
  });

  let conflictSeq = 0;

  it.each<[string, readonly Change[], readonly Change[], string]>([
    [
      'a write meets a file kept in the tree',
      [[file, 'file']],
      [[fileBelow, 'below']],
      file,
    ],
    [
      'a write meets a directory kept in the tree',
      [[fileBelow, 'below']],
      [[file, 'file']],
      file,
    ],
    [
      'one call writes both, file first',
      [],
      [
        [file, 'file'],
        [fileBelow, 'below'],
      ],
      file,
    ],
    [
      'one call writes both, directory first',
      [],
      [
        [fileBelow, 'below'],
        [file, 'file'],
      ],
      file,
    ],
  ])('are refused, as git index refuses them, when %s', async (_case, before, changes, blockingPath) => {
    conflictSeq += 1;
    const namespace = `conflict-${conflictSeq}`;
    await apply(namespace, [['keep.md', 'keep'], ...before]);
    const head = headOf(namespace);
    const start = rootTreeOf(namespace);
    const treesBefore = treeObjects();

    const applying = apply(namespace, changes);

    await expect(applying).rejects.toThrow(
      builder.NamespaceChangeConflictError,
    );
    await expect(applying).rejects.toMatchObject({ namespace, blockingPath });
    expect(() => treeByGitIndex(start, changes)).toThrow();
    expect(headOf(namespace)).toBe(head);
    expect([...treeObjects()].filter((oid) => !treesBefore.has(oid))).toEqual(
      [],
    );
  });
});

it('refuses two changes to one path', async () => {
  await apply('same-path', [['p.md', 'p']]);
  const head = headOf('same-path');

  await expect(
    apply('same-path', [
      ['p.md', 'written'],
      ['p.md', null],
    ]),
  ).rejects.toMatchObject({ filePath: 'p.md', blockingPath: 'p.md' });
  expect(headOf('same-path')).toBe(head);
});

it('reports a ref that moved without its state recorded, and records it on request', async () => {
  await apply('state-not-recorded', [['before.md', 'before']]);
  const head = headOf('state-not-recorded');
  vi.mocked(VaultNamespaceStateModel.upsertNamespace).mockRejectedValueOnce(
    new Error('mongo down'),
  );

  const failure = await apply('state-not-recorded', [
    ['after.md', 'after'],
  ]).catch((error: unknown) => error);

  if (!(failure instanceof builder.NamespaceStateNotRecordedError)) {
    throw new Error(`expected NamespaceStateNotRecordedError, got ${failure}`);
  }
  const moved = headOf('state-not-recorded');
  expect(moved).not.toBe(head);

  vi.mocked(VaultNamespaceStateModel.upsertNamespace).mockClear();
  await failure.completeRecording();
  expect(VaultNamespaceStateModel.upsertNamespace).toHaveBeenCalledWith(
    'state-not-recorded',
    moved,
  );
});
