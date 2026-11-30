/**
 * bulk-upsert / upsert behaviour when a revision cannot be found, checked
 * against a real bare repository (only the Mongo-backed models are mocked)
 * so the assertions are on the resulting files, not on internal calls.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { VaultInstructionDoc } from '@growi/core/dist/interfaces/vault';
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

const { mockLoggerWarn } = vi.hoisted(() => ({ mockLoggerWarn: vi.fn() }));

vi.mock('@growi/logger', () => ({
  loggerFactory: () => ({
    warn: mockLoggerWarn,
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

const NAMESPACE = 'public';
const NS_REF = `refs/namespaces/${NAMESPACE}/refs/heads/main`;

beforeAll(async () => {
  repoDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'vault-builder-missing-rev-'),
  );
  repoPath = path.join(repoDir, 'repo.git');
  // The repo path is resolved from the environment once, at first use.
  vi.stubEnv('VAULT_REPO_PATH', repoPath);
  storage = await import('./vault-repo-storage.js');
  await storage.init();
  ({ applyInstruction } = await import('./vault-namespace-builder.js'));
});

afterAll(() => {
  fs.rmSync(repoDir, { recursive: true, force: true });
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(VaultNamespaceStateModel.upsertNamespace).mockResolvedValue({
    namespace: NAMESPACE,
    commitOid: 'unused',
    version: 1,
    updatedAt: new Date(),
  });
});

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

/** Makes the revision query yield exactly these revisions. */
function stubRevisions(
  bodies: ReadonlyArray<{ _id: string; body: string }>,
  skippedIds: string[] = [],
): void {
  vi.mocked(RevisionModel.bodyQueryByIds).mockReturnValue({
    query: {
      cursor: () => ({
        // biome-ignore lint/suspicious/useAwait: generator needs to be async for for-await compatibility
        [Symbol.asyncIterator]: async function* () {
          for (const doc of bodies) {
            yield doc;
          }
        },
      }),
    },
    skippedIds,
  } as unknown as ReturnType<typeof RevisionModel.bodyQueryByIds>);
}

function readNsRef(): Promise<string | null> {
  return storage.readRef(NS_REF);
}

/** Returns the file's content at the namespace HEAD, or null when absent. */
async function readFileAtHead(filepath: string): Promise<string | null> {
  const head = await readNsRef();
  if (head == null) {
    return null;
  }
  try {
    const { blob } = await git.readBlob({
      fs,
      gitdir: repoPath,
      oid: head,
      filepath,
    });
    return Buffer.from(blob).toString('utf8');
  } catch {
    return null;
  }
}

async function commitMessage(): Promise<string> {
  const head = await readNsRef();
  if (head == null) {
    throw new Error('namespace has no commit');
  }
  const { commit } = await git.readCommit({
    fs,
    gitdir: repoPath,
    oid: head,
  });
  return commit.message;
}

function bulkEntries(...specs: Array<[pageId: string, revisionId: string]>) {
  return specs.map(([pageId, revisionId]) => ({
    pageId,
    pagePath: `/${pageId}`,
    revisionId,
  }));
}

describe('bulk-upsert with revisions that cannot be found', () => {
  it('skips the page without a revision and writes the others (including an empty body)', async () => {
    // A file that already exists at the missing page's path must stay as is.
    stubRevisions([{ _id: 'rev-old', body: 'old content' }]);
    await applyInstruction(
      makeInstruction({
        _id: 'inst-seed',
        op: 'bulk-upsert',
        payload: {
          namespace: NAMESPACE,
          entries: bulkEntries(['missing-page', 'rev-old']),
        },
      }),
    );
    expect(await readFileAtHead('missing-page.md')).toBe('old content');

    stubRevisions([
      { _id: 'rev-body', body: '# has body' },
      { _id: 'rev-empty', body: '' },
    ]);
    await applyInstruction(
      makeInstruction({
        _id: 'inst-mixed',
        op: 'bulk-upsert',
        payload: {
          namespace: NAMESPACE,
          entries: bulkEntries(
            ['body-page', 'rev-body'],
            ['missing-page', 'rev-gone'],
            ['empty-page', 'rev-empty'],
          ),
        },
      }),
    );

    expect(await readFileAtHead('body-page.md')).toBe('# has body');
    expect(await readFileAtHead('empty-page.md')).toBe('');
    expect(await readFileAtHead('missing-page.md')).toBe('old content');
  });

  it('creates no file for a missing-revision page when none existed', async () => {
    stubRevisions([{ _id: 'rev-ok', body: 'ok' }]);
    await applyInstruction(
      makeInstruction({
        _id: 'inst-new',
        op: 'bulk-upsert',
        payload: {
          namespace: NAMESPACE,
          entries: bulkEntries(['fresh-ok', 'rev-ok'], ['fresh-gone', 'rev-x']),
        },
      }),
    );

    expect(await readFileAtHead('fresh-ok.md')).toBe('ok');
    expect(await readFileAtHead('fresh-gone.md')).toBeNull();
  });

  it('records the number of pages actually written in the commit message', async () => {
    stubRevisions([{ _id: 'rev-a', body: 'a' }]);
    await applyInstruction(
      makeInstruction({
        op: 'bulk-upsert',
        payload: {
          namespace: NAMESPACE,
          entries: bulkEntries(
            ['gone-first', 'rev-1'],
            ['written', 'rev-a'],
            ['gone-last', 'rev-2'],
          ),
        },
      }),
    );

    const message = await commitMessage();
    expect(message).toContain('bulk-upsert 1 entries');
    expect(message).toContain('entryCount: 1');
    expect(message).toContain('firstPageId: written');
    expect(message).toContain('lastPageId: written');
  });

  it('warns once with the instruction id, the count and the revision ids', async () => {
    stubRevisions([{ _id: 'rev-a', body: 'a' }], ['']);
    await applyInstruction(
      makeInstruction({
        _id: 'inst-warn',
        op: 'bulk-upsert',
        payload: {
          namespace: NAMESPACE,
          entries: bulkEntries(
            ['w-a', 'rev-a'],
            ['w-gone', 'rev-gone'],
            ['w-invalid', ''],
          ),
        },
      }),
    );

    expect(mockLoggerWarn).toHaveBeenCalledTimes(1);
    const [fields] = mockLoggerWarn.mock.calls[0];
    expect(fields).toMatchObject({
      instructionId: 'inst-warn',
      missingCount: 2,
    });
    expect(fields.missingRevisionIds).toEqual(
      expect.arrayContaining(['rev-gone', '']),
    );
  });

  it('does not warn when every revision is found', async () => {
    stubRevisions([{ _id: 'rev-fine', body: 'fine' }]);
    await applyInstruction(
      makeInstruction({
        op: 'bulk-upsert',
        payload: {
          namespace: NAMESPACE,
          entries: bulkEntries(['fine-page', 'rev-fine']),
        },
      }),
    );

    expect(mockLoggerWarn).not.toHaveBeenCalled();
  });

  it('leaves the namespace ref and state untouched when no revision is found', async () => {
    stubRevisions([{ _id: 'rev-seed', body: 'seed' }]);
    await applyInstruction(
      makeInstruction({
        _id: 'inst-seed-none',
        op: 'bulk-upsert',
        payload: {
          namespace: NAMESPACE,
          entries: bulkEntries(['seed-page', 'rev-seed']),
        },
      }),
    );
    vi.mocked(VaultNamespaceStateModel.upsertNamespace).mockClear();
    const headBefore = await readNsRef();
    expect(headBefore).not.toBeNull();
    stubRevisions([]);

    await expect(
      applyInstruction(
        makeInstruction({
          op: 'bulk-upsert',
          payload: {
            namespace: NAMESPACE,
            entries: bulkEntries(['n1', 'rev-n1'], ['n2', 'rev-n2']),
          },
        }),
      ),
    ).resolves.toBeUndefined();

    expect(await readNsRef()).toBe(headBefore);
    expect(VaultNamespaceStateModel.upsertNamespace).not.toHaveBeenCalled();
  });
});
