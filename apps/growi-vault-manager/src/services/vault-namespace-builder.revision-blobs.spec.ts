/**
 * writeRevisionBlobs against a real bare repository; only the revision
 * model is mocked, so each test controls the order and failures of the
 * revision documents it reads.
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

vi.mock('../models/revision.js', () => ({
  RevisionModel: { bodyQueryByIds: vi.fn() },
}));

import { RevisionModel } from '../models/revision.js';

let repoDir: string;
let repoPath: string;
let storage: typeof import('./vault-repo-storage.js');
let writeRevisionBlobs: typeof import('./vault-namespace-builder.js').writeRevisionBlobs;

beforeAll(async () => {
  repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-revision-blobs-'));
  repoPath = path.join(repoDir, 'repo.git');
  // The repo path is resolved from the environment once, at first use.
  vi.stubEnv('VAULT_REPO_PATH', repoPath);
  storage = await import('./vault-repo-storage.js');
  await storage.init();
  ({ writeRevisionBlobs } = await import('./vault-namespace-builder.js'));
});

afterAll(() => {
  storage.releaseObjectReader();
  fs.rmSync(repoDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

beforeEach(() => {
  vi.clearAllMocks();
});

function runGit(args: string[], input?: string): string {
  return execFileSync('git', ['--git-dir', repoPath, ...args], {
    encoding: 'utf8',
    input,
  }).trim();
}

function hasObject(oid: string): boolean {
  try {
    runGit(['cat-file', '-e', oid]);
    return true;
  } catch {
    return false;
  }
}

function blobOidOf(body: string): string {
  return runGit(['hash-object', '--stdin'], body);
}

/** Makes the revision query yield the given documents, one at a time. */
function stubRevisionCursor(
  docs: () => Iterable<{ _id: string; body?: string }>,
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

describe('writeRevisionBlobs', () => {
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

    await writeRevisionBlobs(bodies.map((_, i) => `stream-${i}`));

    // At most 16 writes are in flight at a time.
    expect(writtenBeforeLast).toBeGreaterThanOrEqual(bodies.length - 1 - 16);
  });

  it('maps each revision id to its blob, whatever order the revisions arrive in, leaving out the ones not found', async () => {
    stubRevisionCursor(function* () {
      yield { _id: 'order-2', body: 'second' };
      yield { _id: 'order-1', body: 'first' };
      yield { _id: 'empty', body: '' };
    });

    const blobs = await writeRevisionBlobs([
      'order-1',
      'missing',
      'order-2',
      'empty',
    ]);

    expect(blobs).toEqual(
      new Map([
        ['order-2', blobOidOf('second')],
        ['order-1', blobOidOf('first')],
        ['empty', blobOidOf('')],
      ]),
    );
    expect(hasObject(blobOidOf('second'))).toBe(true);
  });

  it('writes an empty blob for a revision document without a body', async () => {
    stubRevisionCursor(function* () {
      yield { _id: 'no-body' };
    });

    const blobs = await writeRevisionBlobs(['no-body']);

    expect(blobs.get('no-body')).toBe(blobOidOf(''));
  });

  it('rejects when reading the revisions fails partway', async () => {
    stubRevisionCursor(function* () {
      yield { _id: 'before-failure', body: 'read before the failure' };
      throw new Error('cursor failed');
    });

    await expect(
      writeRevisionBlobs(['before-failure', 'after-failure']),
    ).rejects.toThrow('cursor failed');
  });

  it('rejects, and stops reading, when a body cannot be written', async () => {
    const objectsDir = path.join(repoPath, 'objects');
    let yielded = 0;
    stubRevisionCursor(function* () {
      for (let i = 0; i < 100; i++) {
        yielded += 1;
        yield { _id: `unwritable-${i}`, body: `never stored ${i}` };
      }
    });
    fs.chmodSync(objectsDir, 0o555);
    try {
      await expect(
        writeRevisionBlobs(
          Array.from({ length: 100 }, (_, i) => `unwritable-${i}`),
        ),
      ).rejects.toThrow();
    } finally {
      fs.chmodSync(objectsDir, 0o755);
    }

    expect(yielded).toBeLessThan(100);
  });
});
