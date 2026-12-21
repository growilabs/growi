import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import git from 'isomorphic-git';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const { mockLoggerError } = vi.hoisted(() => ({
  mockLoggerError: vi.fn(),
}));

vi.mock('@growi/logger', () => ({
  loggerFactory: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: mockLoggerError,
    debug: vi.fn(),
  }),
}));

const OID_A = 'a'.repeat(40);
const OID_B = 'b'.repeat(40);
const OID_C = 'c'.repeat(40);
const REF_A = 'refs/namespaces/public/refs/heads/main';
const REF_B = 'refs/namespaces/group-g1/refs/heads/main';
const REF_FILTER = 'refs/vault/sparse-filters/pages-only';

let repoPath: string;
let storage: typeof import('./vault-repo-storage.js');

function writePackedRefs(lines: string[]): void {
  fs.writeFileSync(
    path.join(repoPath, 'packed-refs'),
    `${['# pack-refs with: peeled fully-peeled sorted ', ...lines].join('\n')}\n`,
  );
}

function runGit(...args: string[]): string {
  return execFileSync('git', ['--git-dir', repoPath, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function hasObject(oid: string): boolean {
  try {
    runGit('cat-file', '-e', oid);
    return true;
  } catch {
    return false;
  }
}

function looseObjectPath(oid: string): string {
  return path.join(repoPath, 'objects', oid.slice(0, 2), oid.slice(2));
}

/** Makes a loose object look as if it was written three weeks ago. */
function ageLooseObject(oid: string): void {
  const threeWeeksAgo = new Date(Date.now() - 21 * 24 * 60 * 60 * 1000);
  fs.utimesSync(looseObjectPath(oid), threeWeeksAgo, threeWeeksAgo);
}

/** The gc the maintenance scheduler runs. */
function runProductionGc(): void {
  runGit('-c', 'gc.packRefs=false', 'gc', '--prune=2.weeks.ago');
}

const BOT = { name: 'bot', email: 'bot@example.com', timestamp: 1_700_000_000 };

function looseRef(ref: string): string | null {
  const file = path.join(repoPath, ref);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : null;
}

beforeAll(async () => {
  repoPath = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), 'vault-repo-storage-spec-')),
    'repo.git',
  );
  // The repo path is resolved from the environment once, at first use.
  vi.stubEnv('VAULT_REPO_PATH', repoPath);
  storage = await import('./vault-repo-storage.js');
  await storage.init();
});

afterAll(() => {
  storage.releaseObjectReader();
  fs.rmSync(path.dirname(repoPath), { recursive: true, force: true });
  vi.unstubAllEnvs();
});

beforeEach(() => {
  vi.clearAllMocks();
  fs.rmSync(path.join(repoPath, 'packed-refs'), { force: true });
  for (const dir of ['namespaces', 'vault']) {
    fs.rmSync(path.join(repoPath, 'refs', dir), {
      recursive: true,
      force: true,
    });
  }
});

/** PIDs of the `git cat-file` processes reading this test's repository. */
function catFilePids(): number[] {
  return fs
    .readdirSync('/proc')
    .filter((entry) => /^\d+$/.test(entry))
    .filter((entry) => {
      try {
        const args = fs
          .readFileSync(`/proc/${entry}/cmdline`, 'utf8')
          .split('\0');
        return args.includes(repoPath) && args.includes('cat-file');
      } catch {
        return false;
      }
    })
    .map(Number);
}

describe('readTree', () => {
  /** What isomorphic-git's readTree, which readTree replaced, returns. */
  async function readWithIsomorphicGit(oid: string): Promise<unknown> {
    const { tree } = await git.readTree({ fs, gitdir: repoPath, oid });
    return tree.filter((e) => e.type === 'blob' || e.type === 'tree');
  }

  let rootOid: string;
  let commitOid: string;

  beforeAll(async () => {
    const blob = await storage.writeBlob(Buffer.from('body'));
    const sub = await storage.writeTree([
      { mode: '100644', path: 'child.md', oid: blob, type: 'blob' },
    ]);
    rootOid = await storage.writeTree([
      { mode: '100644', path: 'a.md', oid: blob, type: 'blob' },
      { mode: '040000', path: 'a', oid: sub, type: 'tree' },
      { mode: '100644', path: 'B.md', oid: blob, type: 'blob' },
      { mode: '100644', path: 'ページ.md', oid: blob, type: 'blob' },
    ]);
    commitOid = await storage.writeCommit({
      tree: rootOid,
      parents: [],
      message: 'readTree',
      author: BOT,
      committer: BOT,
    });
  });

  it('returns what isomorphic-git returned, for a loose tree and for a commit', async () => {
    const expected = await readWithIsomorphicGit(rootOid);

    expect(await storage.readTree(rootOid)).toEqual(expected);
    expect(await storage.readTree(commitOid)).toEqual(expected);
  });

  it('returns the same entries once gc has moved the objects into a pack', async () => {
    const expected = await readWithIsomorphicGit(rootOid);
    runGit('update-ref', 'refs/vault/read-tree-test', commitOid);
    runProductionGc();
    expect(fs.existsSync(looseObjectPath(rootOid))).toBe(false);

    expect(await storage.readTree(rootOid)).toEqual(expected);
  });

  it('peels an annotated tag to its tree', async () => {
    const tagOid = execFileSync('git', ['--git-dir', repoPath, 'mktag'], {
      encoding: 'utf8',
      input: [
        `object ${commitOid}`,
        'type commit',
        'tag v1',
        'tagger bot <bot@example.com> 1700000000 +0000',
        '',
        'a tag',
        '',
      ].join('\n'),
    }).trim();

    expect(await storage.readTree(tagOid)).toEqual(
      await readWithIsomorphicGit(rootOid),
    );
  });

  it('reads the empty tree, even when the repository does not store it', async () => {
    expect(
      await storage.readTree('4b825dc642cb6eb9a060e54bf8d69288fbee4904'),
    ).toEqual([]);
  });

  it('rejects an oid that is not in the repository', async () => {
    await expect(storage.readTree('0'.repeat(40))).rejects.toThrow(
      /Could not find/,
    );
  });

  it('rejects a blob', async () => {
    const blob = await storage.writeBlob(Buffer.from('not a tree'));

    await expect(storage.readTree(blob)).rejects.toThrow();
  });

  it('after releaseObjectReader(), reads with a new git that sees the repository as it is now', async () => {
    await storage.readTree(rootOid);
    const before = catFilePids();
    expect(before).toHaveLength(1);

    storage.releaseObjectReader();
    await storage.readTree(rootOid);

    // The released git exits; it would otherwise keep replaced packs mapped.
    await vi.waitFor(() => {
      expect(catFilePids()).not.toContain(before[0]);
    });
    expect(catFilePids()).toHaveLength(1);
  });
});

describe('a repository with packed-refs', () => {
  it('init() logs an error that asks for a rebuild and leaves the refs as they are', async () => {
    writePackedRefs([`${OID_A} ${REF_A}`]);

    await storage.init();

    expect(mockLoggerError).toHaveBeenCalledWith(
      expect.stringMatching(/Rebuild Vault/),
    );
    expect(looseRef(REF_A)).toBeNull();
    expect(fs.existsSync(path.join(repoPath, 'packed-refs'))).toBe(true);
  });

  it('readRef refuses to read a ref that has no loose file', async () => {
    writePackedRefs([`${OID_A} ${REF_A}`]);

    await expect(storage.readRef(REF_A)).rejects.toThrow(/Rebuild Vault/);
  });

  it('readRef refuses to read a ref even when it has a loose file', async () => {
    // A write after an old gc may have left a loose ref holding a truncated
    // namespace next to its packed entry; only a rebuild repairs it.
    await storage.updateRef(REF_A, OID_A);
    writePackedRefs([`${OID_B} ${REF_A}`]);

    await expect(storage.readRef(REF_A)).rejects.toThrow(/Rebuild Vault/);
  });

  it('readRef refuses to read a ref when it cannot tell whether packed-refs exists', async () => {
    await storage.updateRef(REF_A, OID_A);
    // A self-referencing symlink fails every lookup with ELOOP, not ENOENT.
    fs.symlinkSync('packed-refs', path.join(repoPath, 'packed-refs'));

    await expect(storage.readRef(REF_A)).rejects.toThrow(/ELOOP/);
  });

  it('dropPackedNamespaceRefs() drops packed namespace refs and keeps the others loose', async () => {
    writePackedRefs([
      `${OID_A} ${REF_A}`,
      `^${OID_C}`,
      `${OID_B} ${REF_B}`,
      `${OID_C} ${REF_FILTER}`,
    ]);

    await storage.dropPackedNamespaceRefs();

    expect(await storage.readRef(REF_A)).toBeNull();
    expect(await storage.readRef(REF_B)).toBeNull();
    expect(await storage.readRef(REF_FILTER)).toBe(OID_C);
  });

  it('dropPackedNamespaceRefs() keeps a loose ref outside namespaces as it is', async () => {
    await storage.updateRef(REF_FILTER, OID_A);
    writePackedRefs([`${OID_C} ${REF_FILTER}`]);

    await storage.dropPackedNamespaceRefs();

    expect(await storage.readRef(REF_FILTER)).toBe(OID_A);
  });
});

describe('a repository without packed-refs', () => {
  it('reports a missing ref as null', async () => {
    expect(await storage.readRef(REF_A)).toBeNull();
  });

  it('reads a loose ref', async () => {
    await storage.updateRef(REF_A, OID_A);

    expect(await storage.readRef(REF_A)).toBe(OID_A);
  });

  it('dropPackedNamespaceRefs() is a no-op', async () => {
    await expect(storage.dropPackedNamespaceRefs()).resolves.toBeUndefined();
  });
});

describe('an old, unreferenced object that a write reuses', () => {
  // The write has not been committed to a ref yet when the gc runs.
  it.each([
    ['blob', () => storage.writeBlob(Buffer.from('reused blob'))],
    [
      'tree',
      async () =>
        storage.writeTree([
          {
            mode: '100644',
            path: 'page.md',
            oid: await storage.writeBlob(Buffer.from('tree member')),
            type: 'blob',
          },
        ]),
    ],
    [
      'commit',
      async () =>
        storage.writeCommit({
          tree: await storage.writeTree([]),
          parents: [],
          message: 'reused commit',
          author: BOT,
          committer: BOT,
        }),
    ],
  ])('survives a gc when it is a loose %s', async (_type, write) => {
    const oid = await write();
    ageLooseObject(oid);

    expect(await write()).toBe(oid);
    runProductionGc();

    expect(hasObject(oid)).toBe(true);
  });

  it('survives a gc when it only exists in a pack', async () => {
    const write = () => storage.writeBlob(Buffer.from('packed blob'));
    const oid = await write();
    ageLooseObject(oid);
    runGit('-c', 'gc.packRefs=false', 'gc', '--prune=never');
    expect(fs.existsSync(looseObjectPath(oid))).toBe(false);

    expect(await write()).toBe(oid);
    runProductionGc();

    expect(hasObject(oid)).toBe(true);
  });

  it('is written again when a prune removes it while the write is reusing it', async () => {
    const write = () => storage.writeBlob(Buffer.from('raced blob'));
    const oid = await write();
    const realUtimes = fs.promises.utimes;
    // Stands in for a prune that unlinks the object right after the write
    // saw it on disk.
    vi.spyOn(fs.promises, 'utimes').mockImplementationOnce((file, ...rest) => {
      fs.rmSync(file as string);
      return realUtimes(file, ...rest);
    });

    expect(await write()).toBe(oid);

    expect(hasObject(oid)).toBe(true);
  });

  it('is pruned by a gc when no write reused it', async () => {
    const oid = await storage.writeBlob(Buffer.from('abandoned blob'));
    ageLooseObject(oid);

    runProductionGc();

    expect(hasObject(oid)).toBe(false);
  });
});

describe('namespace refs as a whole', () => {
  const VIEW_REF = 'refs/namespaces/user-u1-view/refs/heads/main';

  it('deleteAllNamespaceRefs() removes every namespace and keeps refs outside namespaces', async () => {
    await storage.updateRef(REF_A, OID_A);
    await storage.updateRef(VIEW_REF, OID_B);
    await storage.ensureNamespaceHead('user-u1-view');
    await storage.updateRef(REF_FILTER, OID_C);

    await storage.deleteAllNamespaceRefs();

    expect(fs.existsSync(path.join(repoPath, 'refs', 'namespaces'))).toBe(
      false,
    );
    expect(await storage.readRef(REF_A)).toBeNull();
    expect(await storage.readRef(VIEW_REF)).toBeNull();
    expect(await storage.readRef(REF_FILTER)).toBe(OID_C);
  });

  it('deleteAllNamespaceRefs() is a no-op before any namespace is written', async () => {
    await expect(storage.deleteAllNamespaceRefs()).resolves.toBeUndefined();
  });
});

describe('deleteNamespace', () => {
  let commitOid: string;

  const mainRef = (ns: string): string =>
    `refs/namespaces/${ns}/refs/heads/main`;

  const listRefs = (): string => runGit('for-each-ref');

  const resolves = (ref: string): boolean => {
    try {
      runGit('rev-parse', '--verify', '--quiet', ref);
      return true;
    } catch {
      return false;
    }
  };

  const seedNamespace = async (ns: string): Promise<void> => {
    await storage.updateRef(mainRef(ns), commitOid);
    await storage.ensureNamespaceHead(ns);
  };

  beforeAll(async () => {
    commitOid = await storage.writeCommit({
      tree: await storage.writeTree([]),
      parents: [],
      message: 'seed',
      author: BOT,
      committer: BOT,
    });
  });

  it('removes a loose ref and the namespace HEAD file', async () => {
    await seedNamespace('loose-ns');

    await storage.deleteNamespace('loose-ns');

    expect(resolves(mainRef('loose-ns'))).toBe(false);
    expect(listRefs()).not.toContain('refs/namespaces/loose-ns/');
    expect(
      fs.existsSync(path.join(repoPath, 'refs', 'namespaces', 'loose-ns')),
    ).toBe(false);
  });

  it('removes a ref that exists only in packed-refs', async () => {
    await seedNamespace('packed-ns');
    runGit('pack-refs', '--all');
    expect(fs.existsSync(path.join(repoPath, mainRef('packed-ns')))).toBe(
      false,
    );
    expect(resolves(mainRef('packed-ns'))).toBe(true);

    await storage.deleteNamespace('packed-ns');

    expect(resolves(mainRef('packed-ns'))).toBe(false);
    expect(listRefs()).not.toContain('refs/namespaces/packed-ns/');
    expect(
      fs.existsSync(path.join(repoPath, 'refs', 'namespaces', 'packed-ns')),
    ).toBe(false);
  });

  it.each([
    { label: 'loose', pack: false },
    { label: 'packed', pack: true },
  ])('keeps other namespaces and sparse-filter refs ($label)', async ({
    pack,
  }) => {
    await seedNamespace('target-ns');
    await seedNamespace('other-ns');
    await storage.updateRef(
      'refs/vault/sparse-filters/exclude-user-pages',
      commitOid,
    );
    if (pack) {
      runGit('pack-refs', '--all');
    }

    await storage.deleteNamespace('target-ns');

    expect(resolves(mainRef('target-ns'))).toBe(false);
    expect(resolves(mainRef('other-ns'))).toBe(true);
    expect(resolves('refs/vault/sparse-filters/exclude-user-pages')).toBe(true);
    expect(
      fs.readFileSync(
        path.join(repoPath, 'refs', 'namespaces', 'other-ns', 'HEAD'),
        'utf8',
      ),
    ).toContain('refs/namespaces/other-ns/refs/heads/main');
  });

  it('resolves without error and changes nothing for a namespace that does not exist', async () => {
    await seedNamespace('bystander-ns');
    const before = listRefs();

    await expect(storage.deleteNamespace('absent-ns')).resolves.toBeUndefined();

    expect(listRefs()).toBe(before);
    expect(resolves(mainRef('bystander-ns'))).toBe(true);
  });
});
