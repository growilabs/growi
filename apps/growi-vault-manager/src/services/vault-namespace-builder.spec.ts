/**
 * Unit tests for VaultNamespaceBuilder.applyInstruction
 *
 * All git I/O (VaultRepoStorage), DB access (RevisionModel,
 * VaultNamespaceStateModel, VaultUserViewModel), and pure-function
 * services (VaultPathMapper, VaultBlobHasher) are vi.mock'd so that
 * tests run without a real git bare repository or MongoDB instance.
 */

import type { VaultInstructionDoc } from '@growi/core/dist/interfaces/vault';
import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks — must be declared before importing the module under test
// ---------------------------------------------------------------------------

vi.mock('./vault-repo-storage.js', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('./vault-repo-storage.js')>();
  return {
    ...actual,
    readRef: vi.fn(),
    updateRef: vi.fn(),
    deleteAllNamespaceRefs: vi.fn(),
    dropPackedNamespaceRefs: vi.fn(),
    readTree: vi.fn(),
    writeTree: vi.fn(),
    writeBlob: vi.fn(),
    writeCommit: vi.fn(),
  };
});

vi.mock('./vault-blob-hasher.js', () => ({
  hashBlob: vi.fn(),
}));

vi.mock('./vault-path-mapper.js', () => ({
  map: vi.fn(),
  mapPrefix: vi.fn(),
  isExcludedFromVault: vi.fn(),
}));

vi.mock('../models/revision.js', () => ({
  RevisionModel: {
    findBodyById: vi.fn(),
    bodyQueryByIds: vi.fn(),
  },
}));

vi.mock('../models/vault-namespace-state.js', () => ({
  VaultNamespaceStateModel: {
    upsertNamespace: vi.fn(),
    find: vi.fn(),
    deleteAll: vi.fn(),
  },
}));

vi.mock('../models/vault-instruction.js', () => ({
  VaultInstructionModel: {
    supersedeUnprocessedBefore: vi.fn(),
  },
}));

vi.mock('../models/vault-user-view.js', () => ({
  VaultUserViewModel: {
    deleteAll: vi.fn(),
  },
}));

vi.mock('../models/vault-page-placement.js', () => ({
  VaultPagePlacementModel: {
    deleteAll: vi.fn(),
  },
}));

vi.mock('../models/vault-sync-state.js', () => ({
  VaultSyncStateModel: {
    setContentFormatVersion: vi.fn(),
  },
}));

const { mockLoggerWarn } = vi.hoisted(() => ({
  mockLoggerWarn: vi.fn(),
}));

vi.mock('@growi/logger', () => ({
  loggerFactory: () => ({
    warn: mockLoggerWarn,
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// ---------------------------------------------------------------------------
// Imports — after vi.mock declarations
// ---------------------------------------------------------------------------

import { RevisionModel } from '../models/revision.js';
import { VaultInstructionModel } from '../models/vault-instruction.js';
import { VaultNamespaceStateModel } from '../models/vault-namespace-state.js';
import { VaultPagePlacementModel } from '../models/vault-page-placement.js';
import { VaultSyncStateModel } from '../models/vault-sync-state.js';
import { VaultUserViewModel } from '../models/vault-user-view.js';
import * as VaultBlobHasher from './vault-blob-hasher.js';
import { applyInstruction, wipeVault } from './vault-namespace-builder.js';
import { withNamespaceLock } from './vault-namespace-lock.js';
import * as VaultPathMapper from './vault-path-mapper.js';
import type { CommitOptions, TreeEntry } from './vault-repo-storage.js';
import * as VaultRepoStorage from './vault-repo-storage.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Builds a minimal VaultInstructionDoc for testing. */
function makeInstruction(
  overrides: Partial<VaultInstructionDoc> & { op: VaultInstructionDoc['op'] },
): VaultInstructionDoc {
  return {
    _id: 'inst-001',
    issuedAt: new Date('2024-01-01T00:00:00Z'),
    processedAt: null,
    attempts: 0,
    lastError: null,
    abandonedAt: null,
    payload: {},
    ...overrides,
  };
}

type MockFn = ReturnType<typeof vi.fn> & {
  mockResolvedValueOnce: (v: unknown) => MockFn;
  mockReturnValueOnce: (v: unknown) => MockFn;
};

/** Casts any value to a vi mock so callers can call .mockResolvedValue / .mockReturnValue. */
function asMock(fn: unknown): MockFn {
  // biome-ignore lint/suspicious/noExplicitAny: intentional any cast in test helper
  return fn as any;
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();

  // Default: namespace has no existing ref → root commit.
  asMock(VaultRepoStorage.readRef).mockResolvedValue(null);
  // Default: writeTree returns a deterministic fake OID.
  asMock(VaultRepoStorage.writeTree).mockResolvedValue('tree-oid-root');
  // Default: writeBlob returns a fake OID.
  asMock(VaultRepoStorage.writeBlob).mockResolvedValue('blob-oid');
  // Default: writeCommit returns a fake commit OID.
  asMock(VaultRepoStorage.writeCommit).mockResolvedValue('commit-oid');
  // Default: readTree returns empty entries.
  asMock(VaultRepoStorage.readTree).mockResolvedValue([]);
  // Default: updateRef succeeds silently.
  asMock(VaultRepoStorage.updateRef).mockResolvedValue(undefined);
  // Default: the wipe succeeds.
  asMock(VaultRepoStorage.deleteAllNamespaceRefs).mockResolvedValue(undefined);
  asMock(VaultRepoStorage.dropPackedNamespaceRefs).mockResolvedValue(undefined);
  asMock(VaultInstructionModel.supersedeUnprocessedBefore).mockResolvedValue(
    undefined,
  );

  // Default: hashBlob returns a deterministic OID.
  asMock(VaultBlobHasher.hashBlob).mockResolvedValue('blob-sha1-oid');

  // Default: map returns a simple file path.
  asMock(VaultPathMapper.map).mockReturnValue('pages/page.md');
  // Default: mapPrefix returns a directory prefix.
  asMock(VaultPathMapper.mapPrefix).mockReturnValue('pages');
  // Default: isExcludedFromVault returns false (no filtering).
  asMock(VaultPathMapper.isExcludedFromVault).mockReturnValue(false);

  // Default: upsertNamespace resolves.
  asMock(VaultNamespaceStateModel.upsertNamespace).mockResolvedValue({
    namespace: 'public',
    commitOid: 'commit-oid',
    version: 1,
    updatedAt: new Date(),
  });

  // Default: VaultUserViewModel.deleteAll resolves.
  asMock(VaultUserViewModel.deleteAll).mockResolvedValue(undefined);
  asMock(VaultPagePlacementModel.deleteAll).mockResolvedValue(undefined);
  asMock(VaultSyncStateModel.setContentFormatVersion).mockResolvedValue(
    undefined,
  );
});

// ---------------------------------------------------------------------------
// upsert
// ---------------------------------------------------------------------------

describe('op: upsert', () => {
  it('writes blob, updates tree, creates commit, and updates ref', async () => {
    asMock(RevisionModel.findBodyById).mockResolvedValue({
      _id: 'rev-001',
      body: '# Page body',
    });
    asMock(VaultBlobHasher.hashBlob).mockResolvedValue('blob-abc123');
    asMock(VaultPathMapper.map).mockReturnValue('docs/page.md');
    asMock(VaultRepoStorage.writeTree).mockResolvedValue('tree-oid-1');
    asMock(VaultRepoStorage.writeCommit).mockResolvedValue('commit-xyz');

    const instruction = makeInstruction({
      op: 'upsert',
      payload: {
        namespace: 'public',
        pageId: 'page-001',
        pagePath: '/docs/page',
        revisionId: 'rev-001',
      },
    });

    await applyInstruction(instruction);

    // Blob should be written with the page body.
    expect(VaultRepoStorage.writeBlob).toHaveBeenCalledWith(
      Buffer.from('# Page body'),
    );

    // Ref should be updated with the new commit OID.
    expect(VaultRepoStorage.updateRef).toHaveBeenCalledWith(
      'refs/namespaces/public/refs/heads/main',
      'commit-xyz',
    );

    // State should be persisted.
    expect(VaultNamespaceStateModel.upsertNamespace).toHaveBeenCalledWith(
      'public',
      'commit-xyz',
    );
  });

  it('throws when revision is not found', async () => {
    asMock(RevisionModel.findBodyById).mockResolvedValue(null);

    const instruction = makeInstruction({
      op: 'upsert',
      payload: {
        namespace: 'public',
        pageId: 'page-001',
        pagePath: '/docs/page',
        revisionId: 'rev-missing',
      },
    });

    await expect(applyInstruction(instruction)).rejects.toThrow('rev-missing');
  });

  it('throws when required payload fields are missing', async () => {
    const instruction = makeInstruction({
      op: 'upsert',
      payload: { namespace: 'public' }, // missing pageId, pagePath, revisionId
    });

    await expect(applyInstruction(instruction)).rejects.toThrow(
      'missing required payload fields',
    );
  });

  it('uses existing namespace HEAD as parent commit', async () => {
    asMock(RevisionModel.findBodyById).mockResolvedValue({
      _id: 'rev-001',
      body: 'body',
    });
    asMock(VaultRepoStorage.readRef).mockResolvedValue('existing-commit-oid');
    asMock(VaultRepoStorage.readTree).mockResolvedValue([]);

    const instruction = makeInstruction({
      op: 'upsert',
      payload: {
        namespace: 'public',
        pageId: 'page-001',
        pagePath: '/docs/page',
        revisionId: 'rev-001',
      },
    });

    await applyInstruction(instruction);

    expect(VaultRepoStorage.writeCommit).toHaveBeenCalledWith(
      expect.objectContaining({ parents: ['existing-commit-oid'] }),
    );
  });
});

// ---------------------------------------------------------------------------
// remove
// ---------------------------------------------------------------------------

describe('op: remove', () => {
  it('removes the file entry, creates a commit, and updates ref', async () => {
    asMock(VaultPathMapper.map).mockReturnValue('docs/page.md');
    // Simulate an existing tree entry for the page.
    asMock(VaultRepoStorage.readTree).mockResolvedValue([
      { mode: '040000', path: 'docs', oid: 'tree-docs', type: 'tree' },
    ]);
    asMock(VaultRepoStorage.writeTree).mockResolvedValue('tree-after-remove');
    asMock(VaultRepoStorage.writeCommit).mockResolvedValue('commit-remove');

    const instruction = makeInstruction({
      op: 'remove',
      payload: {
        namespace: 'public',
        pageId: 'page-001',
        pagePath: '/docs/page',
      },
    });

    await applyInstruction(instruction);

    expect(VaultRepoStorage.updateRef).toHaveBeenCalledWith(
      'refs/namespaces/public/refs/heads/main',
      'commit-remove',
    );
    expect(VaultNamespaceStateModel.upsertNamespace).toHaveBeenCalledWith(
      'public',
      'commit-remove',
    );
  });

  it('is idempotent: removing a non-existent file still creates a commit', async () => {
    asMock(VaultPathMapper.map).mockReturnValue('docs/missing.md');
    asMock(VaultRepoStorage.readTree).mockResolvedValue([]); // empty tree
    asMock(VaultRepoStorage.writeTree).mockResolvedValue('empty-tree-oid');
    asMock(VaultRepoStorage.writeCommit).mockResolvedValue('commit-noop');

    const instruction = makeInstruction({
      op: 'remove',
      payload: {
        namespace: 'public',
        pageId: 'page-001',
        pagePath: '/docs/missing',
      },
    });

    await applyInstruction(instruction);

    expect(VaultRepoStorage.updateRef).toHaveBeenCalledWith(
      'refs/namespaces/public/refs/heads/main',
      'commit-noop',
    );
  });

  it('throws when required payload fields are missing', async () => {
    const instruction = makeInstruction({
      op: 'remove',
      payload: { namespace: 'public' },
    });

    await expect(applyInstruction(instruction)).rejects.toThrow(
      'missing required payload fields',
    );
  });
});

// ---------------------------------------------------------------------------
// Idempotency: same upsert instruction twice → same commit OID
// ---------------------------------------------------------------------------

describe('idempotency', () => {
  it('same upsert instruction twice produces the same commit OID', async () => {
    asMock(RevisionModel.findBodyById).mockResolvedValue({
      _id: 'rev-001',
      body: 'deterministic body',
    });
    asMock(VaultBlobHasher.hashBlob).mockResolvedValue('blob-fixed-oid');
    asMock(VaultPathMapper.map).mockReturnValue('docs/page.md');
    // writeTree always returns the same OID for the same content (content-addressed).
    asMock(VaultRepoStorage.writeTree).mockResolvedValue('tree-fixed-oid');
    // Simulate no existing ref → root commit.
    asMock(VaultRepoStorage.readRef).mockResolvedValue(null);
    asMock(VaultRepoStorage.writeCommit).mockResolvedValue('commit-fixed-oid');

    const instruction = makeInstruction({
      op: 'upsert',
      payload: {
        namespace: 'public',
        pageId: 'page-001',
        pagePath: '/docs/page',
        revisionId: 'rev-001',
      },
    });

    await applyInstruction(instruction);
    // Second invocation — readRef now returns the first commit.
    asMock(VaultRepoStorage.readRef).mockResolvedValue('commit-fixed-oid');
    await applyInstruction(instruction);

    const updateRefCalls = asMock(VaultRepoStorage.updateRef).mock.calls;
    // Both calls should update the ref to the same commit OID because the
    // same tree content produces the same tree OID, and the commit OID is
    // determined by our mock returning 'commit-fixed-oid'.
    expect(updateRefCalls[0][1]).toEqual(updateRefCalls[1][1]);
  });
});

// ---------------------------------------------------------------------------
// bulk-upsert
// ---------------------------------------------------------------------------

describe('op: bulk-upsert', () => {
  function makeBulkCursor(bodies: Array<{ _id: string; body: string }>) {
    // Simulate an async iterable cursor returned by Mongoose.
    return {
      // biome-ignore lint/suspicious/useAwait: generator needs to be async for for-await compatibility
      [Symbol.asyncIterator]: async function* () {
        for (const doc of bodies) {
          yield doc;
        }
      },
    };
  }

  beforeEach(() => {
    asMock(VaultRepoStorage.readTree).mockResolvedValue([]);
  });

  it('N=1: fetches revision, writes blob, builds tree, creates single commit', async () => {
    const cursor = makeBulkCursor([{ _id: 'rev-001', body: 'body-1' }]);
    asMock(RevisionModel.bodyQueryByIds).mockReturnValue({
      query: { cursor: () => cursor },
    });
    asMock(VaultPathMapper.map).mockReturnValue('pages/p1.md');
    asMock(VaultBlobHasher.hashBlob).mockResolvedValue('blob-1');
    asMock(VaultRepoStorage.writeTree).mockResolvedValue('tree-bulk-1');
    asMock(VaultRepoStorage.writeCommit).mockResolvedValue('commit-bulk-1');

    const instruction = makeInstruction({
      op: 'bulk-upsert',
      payload: {
        namespace: 'public',
        entries: [
          { pageId: 'p1', pagePath: '/pages/p1', revisionId: 'rev-001' },
        ],
      },
    });

    await applyInstruction(instruction);

    expect(VaultRepoStorage.writeBlob).toHaveBeenCalledTimes(1);
    expect(VaultRepoStorage.writeCommit).toHaveBeenCalledTimes(1);
    expect(VaultRepoStorage.updateRef).toHaveBeenCalledTimes(1);
    expect(VaultNamespaceStateModel.upsertNamespace).toHaveBeenCalledTimes(1);
  });

  it('N=1000: fetches all revisions in one cursor, creates exactly 1 commit', async () => {
    const N = 1000;
    const revisions = Array.from({ length: N }, (_, i) => ({
      _id: `rev-${i}`,
      body: `body-${i}`,
    }));
    const entries = Array.from({ length: N }, (_, i) => ({
      pageId: `p${i}`,
      pagePath: `/pages/p${i}`,
      revisionId: `rev-${i}`,
    }));

    const cursor = makeBulkCursor(revisions);
    asMock(RevisionModel.bodyQueryByIds).mockReturnValue({
      query: { cursor: () => cursor },
    });
    asMock(VaultPathMapper.map).mockImplementation(
      (_path: unknown, _id: unknown) => `pages/p${_id}.md`,
    );
    asMock(VaultBlobHasher.hashBlob).mockResolvedValue('blob-oid');
    asMock(VaultRepoStorage.writeTree).mockResolvedValue('tree-bulk-1000');
    asMock(VaultRepoStorage.writeCommit).mockResolvedValue('commit-bulk-1000');

    const instruction = makeInstruction({
      op: 'bulk-upsert',
      payload: { namespace: 'public', entries },
    });

    await applyInstruction(instruction);

    // Only one commit should be created regardless of entry count.
    expect(VaultRepoStorage.writeCommit).toHaveBeenCalledTimes(1);
    // updateRef should be called exactly once.
    expect(VaultRepoStorage.updateRef).toHaveBeenCalledTimes(1);
    // bodyQueryByIds should be called once (single query).
    expect(RevisionModel.bodyQueryByIds).toHaveBeenCalledTimes(1);
  });

  it('N=1001 (chunk boundary): still creates exactly 1 commit', async () => {
    const N = 1001;
    const revisions = Array.from({ length: N }, (_, i) => ({
      _id: `rev-${i}`,
      body: `body-${i}`,
    }));
    const entries = Array.from({ length: N }, (_, i) => ({
      pageId: `p${i}`,
      pagePath: `/pages/p${i}`,
      revisionId: `rev-${i}`,
    }));

    const cursor = makeBulkCursor(revisions);
    asMock(RevisionModel.bodyQueryByIds).mockReturnValue({
      query: { cursor: () => cursor },
    });
    asMock(VaultPathMapper.map).mockImplementation(
      (_path: unknown, _id: unknown) => `pages/p${_id}.md`,
    );
    asMock(VaultBlobHasher.hashBlob).mockResolvedValue('blob-oid');
    asMock(VaultRepoStorage.writeTree).mockResolvedValue('tree-bulk-1001');
    asMock(VaultRepoStorage.writeCommit).mockResolvedValue('commit-bulk-1001');

    const instruction = makeInstruction({
      op: 'bulk-upsert',
      payload: { namespace: 'public', entries },
    });

    await applyInstruction(instruction);

    expect(VaultRepoStorage.writeCommit).toHaveBeenCalledTimes(1);
    expect(VaultRepoStorage.updateRef).toHaveBeenCalledTimes(1);
  });

  it('throws when entries list is empty', async () => {
    const instruction = makeInstruction({
      op: 'bulk-upsert',
      payload: { namespace: 'public', entries: [] },
    });

    await expect(applyInstruction(instruction)).rejects.toThrow(
      'missing required payload fields',
    );
  });

  it('N=1000 with 10 invalid (empty) revisionIds: succeeds and emits 1 warn with instructionId', async () => {
    const N = 1000;
    const INVALID_COUNT = 10;

    // 990 valid revisions
    const validRevisions = Array.from(
      { length: N - INVALID_COUNT },
      (_, i) => ({
        _id: `rev-${i}`,
        body: `body-${i}`,
      }),
    );

    // entries: first 10 have empty revisionId, rest are valid
    const entries = Array.from({ length: N }, (_, i) => ({
      pageId: `p${i}`,
      pagePath: `/pages/p${i}`,
      revisionId: i < INVALID_COUNT ? '' : `rev-${i - INVALID_COUNT}`,
    }));

    const cursor = makeBulkCursor(validRevisions);
    // bodyQueryByIds leaves the empty strings out of the query
    asMock(RevisionModel.bodyQueryByIds).mockReturnValue({
      query: { cursor: () => cursor },
    });
    asMock(VaultPathMapper.map).mockImplementation(
      (_path: unknown, _id: unknown) => `pages/p${_id}.md`,
    );
    asMock(VaultBlobHasher.hashBlob).mockResolvedValue('blob-oid');
    asMock(VaultRepoStorage.writeTree).mockResolvedValue('tree-bulk-mixed');
    asMock(VaultRepoStorage.writeCommit).mockResolvedValue('commit-bulk-mixed');

    const instruction = makeInstruction({
      _id: 'inst-bulk-mixed',
      op: 'bulk-upsert',
      payload: { namespace: 'public', entries },
    });

    // Should not throw
    await expect(applyInstruction(instruction)).resolves.toBeUndefined();

    // logger.warn should have been called exactly once for the skipped IDs
    expect(mockLoggerWarn).toHaveBeenCalledTimes(1);
    // The warn call should include the instructionId
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      expect.objectContaining({
        instructionId: 'inst-bulk-mixed',
        missingCount: INVALID_COUNT,
      }),
      expect.stringContaining('skipped'),
    );

    // updateRef should still be called (990 valid entries committed)
    expect(VaultRepoStorage.updateRef).toHaveBeenCalledTimes(1);
    expect(VaultRepoStorage.writeCommit).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// rename-prefix
// ---------------------------------------------------------------------------

describe('op: rename-prefix', () => {
  it('moves subtree from oldPrefix to newPrefix without re-writing blobs', async () => {
    asMock(VaultPathMapper.mapPrefix)
      .mockReturnValueOnce('old/prefix') // first call → oldFilePrefix
      .mockReturnValueOnce('new/prefix'); // second call → newFilePrefix

    // Simulate root tree with an 'old' directory.
    asMock(VaultRepoStorage.readRef).mockResolvedValue('existing-commit-oid');
    asMock(VaultRepoStorage.readTree)
      .mockResolvedValueOnce([
        // root tree — has 'old' subtree
        { mode: '040000', path: 'old', oid: 'tree-old', type: 'tree' },
      ])
      .mockResolvedValueOnce([
        // 'old' subtree → 'prefix' subtree
        { mode: '040000', path: 'prefix', oid: 'tree-prefix', type: 'tree' },
      ])
      .mockResolvedValueOnce([
        // 'prefix' subtree contents
        { mode: '100644', path: 'page.md', oid: 'blob-abc', type: 'blob' },
      ])
      .mockResolvedValue([]); // any remaining reads → empty

    asMock(VaultRepoStorage.writeTree).mockResolvedValue('tree-renamed');
    asMock(VaultRepoStorage.writeCommit).mockResolvedValue('commit-rename');

    const instruction = makeInstruction({
      op: 'rename-prefix',
      payload: {
        namespace: 'public',
        oldPrefix: '/old/prefix',
        newPrefix: '/new/prefix',
      },
    });

    await applyInstruction(instruction);

    // writeBlob must NOT be called (no blob re-writing).
    expect(VaultRepoStorage.writeBlob).not.toHaveBeenCalled();

    expect(VaultRepoStorage.updateRef).toHaveBeenCalledWith(
      'refs/namespaces/public/refs/heads/main',
      'commit-rename',
    );
  });
});

describe('op: rename-prefix — resulting namespace tree', () => {
  /** Backs readTree / writeTree / readRef / writeCommit with an in-memory object store. */
  function useInMemoryRepo(files: Record<string, string>): {
    readFiles: () => Promise<Record<string, string>>;
  } {
    const objects = new Map<string, ReadonlyArray<TreeEntry>>();
    const commitTrees = new Map<string, string>();
    const storeTree = (entries: ReadonlyArray<TreeEntry>): string => {
      const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));
      const oid = `tree:${JSON.stringify(sorted)}`;
      objects.set(oid, sorted);
      return oid;
    };
    const buildTree = (paths: Record<string, string>): string => {
      const blobs: TreeEntry[] = [];
      const dirs = new Map<string, Record<string, string>>();
      for (const [filePath, blobOid] of Object.entries(paths)) {
        const [head, ...rest] = filePath.split('/');
        if (rest.length === 0) {
          blobs.push({
            mode: '100644',
            path: head,
            oid: blobOid,
            type: 'blob',
          });
        } else {
          dirs.set(head, { ...dirs.get(head), [rest.join('/')]: blobOid });
        }
      }
      const trees: TreeEntry[] = [...dirs].map(([name, children]) => ({
        mode: '040000',
        path: name,
        oid: buildTree(children),
        type: 'tree',
      }));
      return storeTree([...blobs, ...trees]);
    };
    const flatten = (oid: string, prefix: string): Record<string, string> =>
      Object.assign(
        {},
        ...(objects.get(oid) ?? []).map((e) =>
          e.type === 'tree'
            ? flatten(e.oid, `${prefix}${e.path}/`)
            : { [`${prefix}${e.path}`]: e.oid },
        ),
      );

    let headCommit = 'commit-0';
    commitTrees.set(headCommit, buildTree(files));

    asMock(VaultRepoStorage.readRef).mockImplementation(() =>
      Promise.resolve(headCommit),
    );
    asMock(VaultRepoStorage.readTree).mockImplementation((oid: string) => {
      const entries = objects.get(commitTrees.get(oid) ?? oid);
      return entries == null
        ? Promise.reject(new Error(`unknown object ${oid}`))
        : Promise.resolve(entries);
    });
    asMock(VaultRepoStorage.writeTree).mockImplementation(
      (entries: ReadonlyArray<TreeEntry>) =>
        Promise.resolve(storeTree(entries)),
    );
    asMock(VaultRepoStorage.writeCommit).mockImplementation(
      (opts: CommitOptions) => {
        const oid = `commit-${commitTrees.size}`;
        commitTrees.set(oid, opts.tree);
        return Promise.resolve(oid);
      },
    );
    asMock(VaultRepoStorage.updateRef).mockImplementation(
      (_ref: string, oid: string) => {
        headCommit = oid;
        return Promise.resolve();
      },
    );

    return {
      readFiles: () => {
        const treeOid = commitTrees.get(headCommit);
        return Promise.resolve(treeOid == null ? {} : flatten(treeOid, ''));
      },
    };
  }

  const renamePrefix = (oldPrefix: string, newPrefix: string) =>
    applyInstruction(
      makeInstruction({
        op: 'rename-prefix',
        payload: { namespace: 'public', oldPrefix, newPrefix },
      }),
    );

  beforeEach(async () => {
    const actualMapper = await vi.importActual<
      typeof import('./vault-path-mapper.js')
    >('./vault-path-mapper.js');
    asMock(VaultPathMapper.map).mockImplementation(actualMapper.map);
    asMock(VaultPathMapper.mapPrefix).mockImplementation(
      actualMapper.mapPrefix,
    );
  });

  it('moves every file under the old directory to the new directory', async () => {
    const repo = useInMemoryRepo({
      'a/x.md': 'blob-x',
      'a/sub/y.md': 'blob-y',
      'other.md': 'blob-other',
    });

    await renamePrefix('/a', '/c');

    expect(await repo.readFiles()).toEqual({
      'c/x.md': 'blob-x',
      'c/sub/y.md': 'blob-y',
      'other.md': 'blob-other',
    });
  });

  it('merges into an existing destination directory, keeping entries from both sides', async () => {
    const repo = useInMemoryRepo({
      'a/x.md': 'blob-x',
      'a/sub/y.md': 'blob-y',
      'c/existing.md': 'blob-existing',
      'c/sub/z.md': 'blob-z',
    });

    await renamePrefix('/a', '/c');

    expect(await repo.readFiles()).toEqual({
      'c/x.md': 'blob-x',
      'c/existing.md': 'blob-existing',
      'c/sub/y.md': 'blob-y',
      'c/sub/z.md': 'blob-z',
    });
  });

  it('keeps the entry already at the destination when a name exists on both sides', async () => {
    const repo = useInMemoryRepo({
      'a/x.md': 'blob-x-moved',
      'a/sub/y.md': 'blob-y-moved',
      'c/x.md': 'blob-x-destination',
      'c/sub/y.md': 'blob-y-destination',
    });

    await renamePrefix('/a', '/c');

    expect(await repo.readFiles()).toEqual({
      'c/x.md': 'blob-x-destination',
      'c/sub/y.md': 'blob-y-destination',
    });
  });

  it('renames a directory under itself one level deeper, not further', async () => {
    const repo = useInMemoryRepo({
      'a/x.md': 'blob-x',
      'a/sub/y.md': 'blob-y',
    });

    await renamePrefix('/a', '/a/b');

    expect(await repo.readFiles()).toEqual({
      'a/b/x.md': 'blob-x',
      'a/b/sub/y.md': 'blob-y',
    });
  });

  it('leaves the renamed page file in place when it was already written at its new path inside the old directory', async () => {
    const repo = useInMemoryRepo({
      'a/b.md': 'blob-renamed-page',
      'a/x.md': 'blob-x',
    });

    await renamePrefix('/a', '/a/b');

    expect(await repo.readFiles()).toEqual({
      'a/b.md': 'blob-renamed-page',
      'a/b/x.md': 'blob-x',
    });
  });

  it('moves a descendant that shares a name with the new path below the new directory', async () => {
    const repo = useInMemoryRepo({
      'a/b/c.md': 'blob-renamed-page',
      'a/b.md': 'blob-descendant-b',
      'a/b/y.md': 'blob-descendant-b-y',
    });

    await renamePrefix('/a', '/a/b/c');

    expect(await repo.readFiles()).toEqual({
      'a/b/c.md': 'blob-renamed-page',
      'a/b/c/b.md': 'blob-descendant-b',
      'a/b/c/b/y.md': 'blob-descendant-b-y',
    });
  });
});

// ---------------------------------------------------------------------------
// reset-all
// ---------------------------------------------------------------------------

describe('op: reset-all', () => {
  it('deletes all namespace refs, clears state, preserves object pool', async () => {
    // Simulate three existing namespaces.
    // The implementation calls .find({}, {namespace:1}).lean<...>() which returns a Promise.
    const namespaceDocs = [
      { namespace: 'public' },
      { namespace: 'group-g1' },
      { namespace: 'user-u1-only-me' },
    ];
    asMock(VaultNamespaceStateModel.find).mockReturnValue({
      lean: () => Promise.resolve(namespaceDocs),
    });
    asMock(VaultNamespaceStateModel.deleteAll).mockResolvedValue(undefined);

    const instruction = makeInstruction({
      op: 'reset-all',
      payload: {},
    });

    await applyInstruction(instruction);

    // Every namespace ref on disk goes, not only those the state knows.
    expect(VaultRepoStorage.deleteAllNamespaceRefs).toHaveBeenCalled();

    // Packed namespace refs go with the wipe as well.
    expect(VaultRepoStorage.dropPackedNamespaceRefs).toHaveBeenCalled();

    // Instructions still pending from before the wipe are superseded by it.
    expect(
      VaultInstructionModel.supersedeUnprocessedBefore,
    ).toHaveBeenCalledWith(instruction.issuedAt);

    // State collections must be cleared.
    expect(VaultNamespaceStateModel.deleteAll).toHaveBeenCalled();
    expect(VaultUserViewModel.deleteAll).toHaveBeenCalled();

    // Object pool (writeBlob, writeTree, writeCommit) must NOT be touched.
    expect(VaultRepoStorage.writeBlob).not.toHaveBeenCalled();
    expect(VaultRepoStorage.writeTree).not.toHaveBeenCalled();
    expect(VaultRepoStorage.writeCommit).not.toHaveBeenCalled();
  });

  it('forgets every placement, but does not record the content format', async () => {
    asMock(VaultNamespaceStateModel.find).mockReturnValue({
      lean: () => Promise.resolve([{ namespace: 'public' }]),
    });
    asMock(VaultNamespaceStateModel.deleteAll).mockResolvedValue(undefined);

    await applyInstruction(makeInstruction({ op: 'reset-all', payload: {} }));

    expect(VaultPagePlacementModel.deleteAll).toHaveBeenCalled();
    // The bulk-upserts of the old bootstrap that follows record no placement.
    expect(VaultSyncStateModel.setContentFormatVersion).not.toHaveBeenCalled();
  });

  it('succeeds with no namespaces (empty state)', async () => {
    asMock(VaultNamespaceStateModel.find).mockReturnValue({
      lean: () => Promise.resolve([]),
    });
    asMock(VaultNamespaceStateModel.deleteAll).mockResolvedValue(undefined);

    const instruction = makeInstruction({
      op: 'reset-all',
      payload: {},
    });

    await applyInstruction(instruction);

    expect(VaultRepoStorage.deleteAllNamespaceRefs).toHaveBeenCalled();
    expect(VaultNamespaceStateModel.deleteAll).toHaveBeenCalled();
    expect(VaultUserViewModel.deleteAll).toHaveBeenCalled();
  });

  describe('when a step of the wipe fails', () => {
    const failure = new Error('wipe step failed');

    beforeEach(() => {
      asMock(VaultNamespaceStateModel.find).mockReturnValue({
        lean: () => Promise.resolve([{ namespace: 'public' }]),
      });
      asMock(VaultNamespaceStateModel.deleteAll).mockResolvedValue(undefined);
    });

    it.each([
      [
        'deleting the namespace refs',
        () => asMock(VaultRepoStorage.deleteAllNamespaceRefs),
      ],
      [
        'clearing the namespace state',
        () => asMock(VaultNamespaceStateModel.deleteAll),
      ],
      ['clearing the views', () => asMock(VaultUserViewModel.deleteAll)],
      [
        'clearing the placements',
        () => asMock(VaultPagePlacementModel.deleteAll),
      ],
      [
        'superseding the pending instructions',
        () => asMock(VaultInstructionModel.supersedeUnprocessedBefore),
      ],
    ])('leaves packed-refs in place when %s fails', async (_step, failingStep) => {
      failingStep().mockRejectedValue(failure);

      await expect(
        applyInstruction(makeInstruction({ op: 'reset-all', payload: {} })),
      ).rejects.toThrow(failure);

      expect(VaultRepoStorage.dropPackedNamespaceRefs).not.toHaveBeenCalled();
    });
  });
});

describe('wipeVault', () => {
  beforeEach(() => {
    asMock(VaultNamespaceStateModel.find).mockReturnValue({
      lean: () => Promise.resolve([{ namespace: 'public' }]),
    });
    asMock(VaultNamespaceStateModel.deleteAll).mockResolvedValue(undefined);
  });

  it('wipes like reset-all, but leaves pending instructions alone', async () => {
    await wipeVault();

    expect(VaultRepoStorage.deleteAllNamespaceRefs).toHaveBeenCalled();
    expect(VaultNamespaceStateModel.deleteAll).toHaveBeenCalled();
    expect(VaultUserViewModel.deleteAll).toHaveBeenCalled();
    expect(VaultPagePlacementModel.deleteAll).toHaveBeenCalled();
    expect(VaultRepoStorage.dropPackedNamespaceRefs).toHaveBeenCalled();
    expect(VaultSyncStateModel.setContentFormatVersion).toHaveBeenCalledWith(
      VAULT_PLACEMENT_FORMAT_VERSION,
    );
    expect(
      VaultInstructionModel.supersedeUnprocessedBefore,
    ).not.toHaveBeenCalled();
  });

  it('records the content format after the last step of the wipe', async () => {
    await wipeVault();

    const [versionWrittenAt] = asMock(
      VaultSyncStateModel.setContentFormatVersion,
    ).mock.invocationCallOrder;
    const [packedDroppedAt] = asMock(VaultRepoStorage.dropPackedNamespaceRefs)
      .mock.invocationCallOrder;
    expect(versionWrittenAt).toBeGreaterThan(packedDroppedAt);
  });

  describe('when a step of the wipe fails', () => {
    const failure = new Error('wipe step failed');

    it.each([
      [
        'deleting the namespace refs',
        () => asMock(VaultRepoStorage.deleteAllNamespaceRefs),
      ],
      [
        'clearing the namespace state',
        () => asMock(VaultNamespaceStateModel.deleteAll),
      ],
      ['clearing the views', () => asMock(VaultUserViewModel.deleteAll)],
      [
        'clearing the placements',
        () => asMock(VaultPagePlacementModel.deleteAll),
      ],
    ])('leaves packed-refs in place and records no content format when %s fails', async (_step, failingStep) => {
      failingStep().mockRejectedValue(failure);

      await expect(wipeVault()).rejects.toThrow(failure);

      expect(VaultRepoStorage.dropPackedNamespaceRefs).not.toHaveBeenCalled();
      expect(
        VaultSyncStateModel.setContentFormatVersion,
      ).not.toHaveBeenCalled();
    });

    it('records no content format when dropping packed-refs fails', async () => {
      asMock(VaultRepoStorage.dropPackedNamespaceRefs).mockRejectedValue(
        failure,
      );

      await expect(wipeVault()).rejects.toThrow(failure);

      expect(
        VaultSyncStateModel.setContentFormatVersion,
      ).not.toHaveBeenCalled();
    });
  });
});

// ---------------------------------------------------------------------------
// isExcludedFromVault filtering (Requirements 6.3, 6.4)
// ---------------------------------------------------------------------------

describe('isExcludedFromVault filtering', () => {
  function makeBulkCursor(bodies: Array<{ _id: string; body: string }>) {
    return {
      // biome-ignore lint/suspicious/useAwait: generator needs to be async for for-await compatibility
      [Symbol.asyncIterator]: async function* () {
        for (const doc of bodies) {
          yield doc;
        }
      },
    };
  }

  beforeEach(() => {
    asMock(VaultRepoStorage.readTree).mockResolvedValue([]);
  });

  it('bulk-upsert: trash-only entries → commitAndUpdateRef not called (no-op)', async () => {
    // All entries are excluded (e.g. /trash/foo paths)
    asMock(VaultPathMapper.isExcludedFromVault).mockReturnValue(true);

    const cursor = makeBulkCursor([]);
    asMock(RevisionModel.bodyQueryByIds).mockReturnValue({
      query: { cursor: () => cursor },
    });

    const instruction = makeInstruction({
      op: 'bulk-upsert',
      payload: {
        namespace: 'public',
        entries: [
          { pageId: 'p1', pagePath: '/trash/foo', revisionId: 'rev-001' },
          { pageId: 'p2', pagePath: '/trash/bar', revisionId: 'rev-002' },
        ],
      },
    });

    await applyInstruction(instruction);

    // No commit should be created for a trash-only instruction.
    expect(VaultRepoStorage.writeCommit).not.toHaveBeenCalled();
    expect(VaultRepoStorage.updateRef).not.toHaveBeenCalled();
    expect(VaultNamespaceStateModel.upsertNamespace).not.toHaveBeenCalled();
  });

  it('bulk-upsert: mixed (trash + normal) entries → only normal entries committed', async () => {
    // isExcludedFromVault returns true only for /trash/ paths
    asMock(VaultPathMapper.isExcludedFromVault).mockImplementation(
      (p: string) => p.startsWith('/trash/'),
    );

    const cursor = makeBulkCursor([{ _id: 'rev-002', body: 'normal body' }]);
    asMock(RevisionModel.bodyQueryByIds).mockReturnValue({
      query: { cursor: () => cursor },
    });
    asMock(VaultPathMapper.map).mockReturnValue('pages/normal.md');
    asMock(VaultBlobHasher.hashBlob).mockResolvedValue('blob-normal');
    asMock(VaultRepoStorage.writeTree).mockResolvedValue('tree-mixed');
    asMock(VaultRepoStorage.writeCommit).mockResolvedValue('commit-mixed');

    const instruction = makeInstruction({
      op: 'bulk-upsert',
      payload: {
        namespace: 'public',
        entries: [
          { pageId: 'p1', pagePath: '/trash/foo', revisionId: 'rev-001' },
          { pageId: 'p2', pagePath: '/pages/normal', revisionId: 'rev-002' },
        ],
      },
    });

    await applyInstruction(instruction);

    // Exactly one commit should be created (for the normal entry only).
    expect(VaultRepoStorage.writeCommit).toHaveBeenCalledTimes(1);
    expect(VaultRepoStorage.updateRef).toHaveBeenCalledTimes(1);
    // RevisionModel should be called with only the non-excluded revisionId.
    expect(RevisionModel.bodyQueryByIds).toHaveBeenCalledWith(['rev-002']);
  });

  it('remove: trash-only entry → no-op (commitAndUpdateRef not called)', async () => {
    // The single entry is excluded (trash path)
    asMock(VaultPathMapper.isExcludedFromVault).mockReturnValue(true);

    const instruction = makeInstruction({
      op: 'remove',
      payload: {
        namespace: 'public',
        pageId: 'p1',
        pagePath: '/trash/foo',
      },
    });

    await applyInstruction(instruction);

    // No commit should be created for a trash remove.
    expect(VaultRepoStorage.writeCommit).not.toHaveBeenCalled();
    expect(VaultRepoStorage.updateRef).not.toHaveBeenCalled();
    expect(VaultNamespaceStateModel.upsertNamespace).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Per-namespace lock shared with the squash
// ---------------------------------------------------------------------------

describe('namespace lock', () => {
  // The lock is module-wide state; a holder left open by a failed assertion
  // would stall every later test on the same namespace.
  const openHolders: Array<() => void> = [];

  afterEach(() => {
    for (const release of openHolders.splice(0)) {
      release();
    }
  });

  /** Holds the lock on the given namespaces until the returned release runs. */
  function holdNamespaces(namespaces: string[]): {
    release: () => void;
    held: Promise<void>;
  } {
    let release: () => void = () => {};
    const held = withNamespaceLock(
      namespaces,
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    openHolders.push(() => release());
    return { release: () => release(), held };
  }

  /** Lets every already-settled promise continuation run. */
  async function flush(): Promise<void> {
    await new Promise((r) => setImmediate(r));
  }

  beforeEach(() => {
    asMock(RevisionModel.findBodyById).mockResolvedValue({
      _id: 'rev-001',
      body: '# Page body',
    });
  });

  const upsertOn = (namespace: string): VaultInstructionDoc =>
    makeInstruction({
      op: 'upsert',
      payload: {
        namespace,
        pageId: 'page-001',
        pagePath: '/docs/page',
        revisionId: 'rev-001',
      },
    });

  it('does not write the namespace ref while another writer holds that namespace', async () => {
    const holder = holdNamespaces(['public']);

    const applying = applyInstruction(upsertOn('public'));
    await flush();
    expect(VaultRepoStorage.updateRef).not.toHaveBeenCalled();

    holder.release();
    await Promise.all([holder.held, applying]);
    expect(VaultRepoStorage.updateRef).toHaveBeenCalledWith(
      'refs/namespaces/public/refs/heads/main',
      'commit-oid',
    );
  });

  it('builds on the HEAD left by the writer that held the namespace before it', async () => {
    const heads = new Map([['refs/namespaces/public/refs/heads/main', 'c1']]);
    asMock(VaultRepoStorage.readRef).mockImplementation((ref: string) =>
      Promise.resolve(heads.get(ref) ?? null),
    );
    let releaseHolder: () => void = () => {};
    const holder = withNamespaceLock(['public'], async () => {
      await new Promise<void>((r) => {
        releaseHolder = r;
      });
      heads.set('refs/namespaces/public/refs/heads/main', 'c2');
    });

    const applying = applyInstruction(upsertOn('public'));
    await flush();
    releaseHolder();
    await Promise.all([holder, applying]);

    expect(VaultRepoStorage.writeCommit).toHaveBeenCalledWith(
      expect.objectContaining({ parents: ['c2'] }),
    );
  });

  it('does not wait for a writer that holds a different namespace', async () => {
    const holder = holdNamespaces(['group-g1']);

    await applyInstruction(upsertOn('public'));

    expect(VaultRepoStorage.updateRef).toHaveBeenCalledWith(
      'refs/namespaces/public/refs/heads/main',
      'commit-oid',
    );
    holder.release();
    await holder.held;
  });

  it('reset-all waits while any known namespace is held', async () => {
    asMock(VaultNamespaceStateModel.find).mockReturnValue({
      lean: () =>
        Promise.resolve([{ namespace: 'public' }, { namespace: 'group-g1' }]),
    });
    asMock(VaultNamespaceStateModel.deleteAll).mockResolvedValue(undefined);
    const holder = holdNamespaces(['group-g1']);

    const applying = applyInstruction(
      makeInstruction({ op: 'reset-all', payload: {} }),
    );
    await flush();
    expect(VaultRepoStorage.deleteAllNamespaceRefs).not.toHaveBeenCalled();

    holder.release();
    await Promise.all([holder.held, applying]);
    expect(VaultRepoStorage.deleteAllNamespaceRefs).toHaveBeenCalledTimes(1);
  });

  it('wipeVault waits while any known namespace is held', async () => {
    asMock(VaultNamespaceStateModel.find).mockReturnValue({
      lean: () =>
        Promise.resolve([{ namespace: 'public' }, { namespace: 'group-g1' }]),
    });
    asMock(VaultNamespaceStateModel.deleteAll).mockResolvedValue(undefined);
    const holder = holdNamespaces(['group-g1']);

    const wiping = wipeVault();
    await flush();
    expect(VaultRepoStorage.deleteAllNamespaceRefs).not.toHaveBeenCalled();

    holder.release();
    await Promise.all([holder.held, wiping]);
    expect(VaultRepoStorage.deleteAllNamespaceRefs).toHaveBeenCalledTimes(1);
  });
});
