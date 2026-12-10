/**
 * What happens when the namespace ref has moved but vault_namespace_state
 * could not be written, checked against a real bare repository. The state
 * model is replaced by an in-memory map that can be told to fail, so the
 * assertions compare the recorded commit with the ref on disk.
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
import { withNamespaceLock } from './vault-namespace-lock.js';

type Builder = typeof import('./vault-namespace-builder.js');

let repoDir: string;
let repoPath: string;
let storage: typeof import('./vault-repo-storage.js');
let applyInstruction: Builder['applyInstruction'];
let NamespaceStateNotRecordedError: Builder['NamespaceStateNotRecordedError'];

/** namespace → commitOid as vault_namespace_state would hold it. */
const recordedState = new Map<string, string>();
/** Every successful state write, in the order it happened. */
const stateWrites: Array<{
  readonly namespace: string;
  readonly commitOid: string;
  readonly by: 'builder' | 'squash';
}> = [];
let stateWriteFailuresLeft = 0;

function recordState(
  namespace: string,
  commitOid: string,
  by: 'builder' | 'squash',
): void {
  recordedState.set(namespace, commitOid);
  stateWrites.push({ namespace, commitOid, by });
}

beforeAll(async () => {
  repoDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'vault-builder-state-not-recorded-'),
  );
  repoPath = path.join(repoDir, 'repo.git');
  // The repo path is resolved from the environment once, at first use.
  vi.stubEnv('VAULT_REPO_PATH', repoPath);
  storage = await import('./vault-repo-storage.js');
  await storage.init();
  ({ applyInstruction, NamespaceStateNotRecordedError } = await import(
    './vault-namespace-builder.js'
  ));
});

afterAll(() => {
  storage.releaseObjectReader();
  fs.rmSync(repoDir, { recursive: true, force: true });
});

beforeEach(() => {
  vi.clearAllMocks();
  recordedState.clear();
  stateWrites.length = 0;
  stateWriteFailuresLeft = 0;
  vi.mocked(VaultNamespaceStateModel.upsertNamespace).mockImplementation(
    (namespace, commitOid) => {
      if (stateWriteFailuresLeft > 0) {
        stateWriteFailuresLeft -= 1;
        return Promise.reject(new Error('state store unavailable'));
      }
      recordState(namespace, commitOid, 'builder');
      return Promise.resolve({
        namespace,
        commitOid,
        version: 1,
        updatedAt: new Date(),
      });
    },
  );
  vi.mocked(RevisionModel.findBodyById).mockImplementation((id) =>
    Promise.resolve({ _id: id, body: `body of ${id}` }),
  );
});

function failNextStateWrites(count: number): void {
  stateWriteFailuresLeft = count;
}

function nsRef(namespace: string): string {
  return `refs/namespaces/${namespace}/refs/heads/main`;
}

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

function upsert(
  namespace: string,
  pagePath: string,
  revisionId = `rev${pagePath}`,
): VaultInstructionDoc {
  return makeInstruction({
    op: 'upsert',
    payload: { namespace, pageId: `page${pagePath}`, pagePath, revisionId },
  });
}

async function headOf(namespace: string): Promise<string> {
  const head = await storage.readRef(nsRef(namespace));
  if (head == null) {
    throw new Error(`namespace ${namespace} has no commit`);
  }
  return head;
}

async function treeOf(commitOid: string): Promise<string> {
  const { commit } = await git.readCommit({
    fs,
    gitdir: repoPath,
    oid: commitOid,
  });
  return commit.tree;
}

/** Returns the file's content at the namespace HEAD, or null when absent. */
async function readFileAtHead(
  namespace: string,
  filepath: string,
): Promise<string | null> {
  try {
    const { blob } = await git.readBlob({
      fs,
      gitdir: repoPath,
      oid: await headOf(namespace),
      filepath,
    });
    return Buffer.from(blob).toString('utf8');
  } catch {
    return null;
  }
}

/**
 * Does to the namespace what VaultMaintenanceScheduler's squash does; the
 * caller must hold the namespace lock, as the scheduler does.
 */
async function squashHoldingLock(namespace: string): Promise<string> {
  const current = await headOf(namespace);
  const now = Math.floor(Date.now() / 1000);
  const bot = { name: 'GROWI Vault Bot', email: 'vault-bot@growi.internal' };
  const squashedOid = await storage.writeCommit({
    tree: await treeOf(current),
    parents: [],
    message: `vault: squash ${namespace}`,
    author: { ...bot, timestamp: now },
    committer: { ...bot, timestamp: now },
  });
  await storage.updateRef(nsRef(namespace), squashedOid);
  recordState(namespace, squashedOid, 'squash');
  return squashedOid;
}

function squash(namespace: string): Promise<string> {
  return withNamespaceLock([namespace], () => squashHoldingLock(namespace));
}

/** Applies the instruction expecting the state write to fail after the ref moved. */
async function applyWithStateWriteFailing(
  instruction: VaultInstructionDoc,
): Promise<InstanceType<Builder['NamespaceStateNotRecordedError']>> {
  failNextStateWrites(1);
  const error = await applyInstruction(instruction).then(
    () => null,
    (err: unknown) => err,
  );
  if (!(error instanceof NamespaceStateNotRecordedError)) {
    throw new Error(
      `expected NamespaceStateNotRecordedError, got: ${String(error)}`,
    );
  }
  return error;
}

describe('a state write that fails after the ref has moved', () => {
  it('rejects with NamespaceStateNotRecordedError while the ref already holds the change', async () => {
    const ns = 'ns-reject';
    await applyInstruction(upsert(ns, '/seed'));
    const headBefore = await headOf(ns);

    const error = await applyWithStateWriteFailing(upsert(ns, '/new-page'));

    expect(error.cause).toEqual(new Error('state store unavailable'));
    expect(await headOf(ns)).not.toBe(headBefore);
    expect(await readFileAtHead(ns, 'new-page.md')).toBe(
      'body of rev/new-page',
    );
    expect(recordedState.get(ns)).toBe(headBefore);
  });

  it('completeRecording records the commit the ref points to without writing another commit', async () => {
    const ns = 'ns-complete';
    await applyInstruction(upsert(ns, '/seed'));
    const error = await applyWithStateWriteFailing(upsert(ns, '/new-page'));
    const headAfterApply = await headOf(ns);

    await error.completeRecording();

    expect(await headOf(ns)).toBe(headAfterApply);
    expect(recordedState.get(ns)).toBe(headAfterApply);
    expect(await readFileAtHead(ns, 'new-page.md')).toBe(
      'body of rev/new-page',
    );
  });

  it('does not use NamespaceStateNotRecordedError for a failure before the ref moves', async () => {
    const ns = 'ns-before-ref';
    await applyInstruction(upsert(ns, '/seed'));
    const headBefore = await headOf(ns);
    vi.mocked(RevisionModel.findBodyById).mockResolvedValueOnce(null);

    const error = await applyInstruction(upsert(ns, '/missing')).then(
      () => null,
      (err: unknown) => err,
    );

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(NamespaceStateNotRecordedError);
    expect(await headOf(ns)).toBe(headBefore);
  });

  it('completeRecording records the ref as rewritten by a squash in between, not the applied commit', async () => {
    const ns = 'ns-squash';
    await applyInstruction(upsert(ns, '/seed'));
    const error = await applyWithStateWriteFailing(upsert(ns, '/new-page'));
    const appliedCommit = await headOf(ns);

    const squashedCommit = await squash(ns);
    expect(squashedCommit).not.toBe(appliedCommit);

    await error.completeRecording();

    expect(await headOf(ns)).toBe(squashedCommit);
    expect(recordedState.get(ns)).toBe(squashedCommit);
  });

  it('completeRecording waits for a squash that holds the namespace lock', async () => {
    const ns = 'ns-lock';
    await applyInstruction(upsert(ns, '/seed'));
    const error = await applyWithStateWriteFailing(upsert(ns, '/new-page'));
    const appliedCommit = await headOf(ns);
    const writesBefore = stateWrites.length;

    let openGate: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      openGate = resolve;
    });
    const held = withNamespaceLock([ns], async () => {
      await gate;
      return squashHoldingLock(ns);
    });
    const pending = error.completeRecording();
    openGate();
    const [squashedCommit] = await Promise.all([held, pending]);

    const writesSince = stateWrites.slice(writesBefore);
    expect(writesSince.map((w) => w.commitOid)).not.toContain(appliedCommit);
    expect(writesSince).toEqual([
      { namespace: ns, commitOid: squashedCommit, by: 'squash' },
      { namespace: ns, commitOid: squashedCommit, by: 'builder' },
    ]);
  });

  it('completeRecording rejects when the namespace ref no longer exists', async () => {
    const ns = 'ns-ref-gone';
    await applyInstruction(upsert(ns, '/seed'));
    const error = await applyWithStateWriteFailing(upsert(ns, '/new-page'));
    const writesBefore = stateWrites.length;
    await storage.deleteNamespace(ns);

    await expect(error.completeRecording()).rejects.toThrow(ns);
    expect(stateWrites.slice(writesBefore)).toEqual([]);
  });

  it('completeRecording records every namespace the error names', async () => {
    const first = 'ns-several-a';
    const second = 'ns-several-b';
    await applyInstruction(upsert(first, '/seed'));
    await applyInstruction(upsert(second, '/seed'));
    await applyWithStateWriteFailing(upsert(first, '/new-page'));
    await applyWithStateWriteFailing(upsert(second, '/new-page'));
    const error = new NamespaceStateNotRecordedError(
      [first, second],
      new Error('state store unavailable'),
    );

    await error.completeRecording();

    expect(error.namespaces).toEqual([first, second]);
    expect(recordedState.get(first)).toBe(await headOf(first));
    expect(recordedState.get(second)).toBe(await headOf(second));
  });

  it('completeRecording rejects while the state write keeps failing and succeeds on a later call', async () => {
    const ns = 'ns-retry';
    await applyInstruction(upsert(ns, '/seed'));
    const error = await applyWithStateWriteFailing(upsert(ns, '/new-page'));
    const headAfterApply = await headOf(ns);

    failNextStateWrites(1);
    await expect(error.completeRecording()).rejects.toThrow(
      'state store unavailable',
    );
    expect(recordedState.get(ns)).not.toBe(headAfterApply);

    await error.completeRecording();
    expect(recordedState.get(ns)).toBe(headAfterApply);

    await error.completeRecording();
    expect(recordedState.get(ns)).toBe(headAfterApply);
    expect(await headOf(ns)).toBe(headAfterApply);
  });

  it('nests a directory renamed under itself exactly once', async () => {
    const ns = 'ns-rename';
    await applyInstruction(upsert(ns, '/a/x'));
    await applyInstruction(upsert(ns, '/a/sub/y'));

    const error = await applyWithStateWriteFailing(
      makeInstruction({
        op: 'rename-prefix',
        payload: { namespace: ns, oldPrefix: '/a', newPrefix: '/a/b' },
      }),
    );
    await error.completeRecording();

    expect(await readFileAtHead(ns, 'a/b/x.md')).toBe('body of rev/a/x');
    expect(await readFileAtHead(ns, 'a/b/sub/y.md')).toBe(
      'body of rev/a/sub/y',
    );
    expect(await readFileAtHead(ns, 'a/b/b/x.md')).toBeNull();
    expect(await readFileAtHead(ns, 'a/x.md')).toBeNull();
    expect(recordedState.get(ns)).toBe(await headOf(ns));
  });
});
