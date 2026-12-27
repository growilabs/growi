import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import {
  createGitCatFileReader,
  type GitCatFileReader,
  GitObjectNotFoundError,
} from './git-cat-file-reader.js';

let repoDir: string;
let gitDir: string;
let reader: GitCatFileReader;

function git(args: string[], input?: string): string {
  return execFileSync('git', ['--git-dir', gitDir, ...args], {
    encoding: 'utf8',
    input,
  }).trim();
}

function rawObject(type: string, oid: string): Buffer {
  return execFileSync('git', ['--git-dir', gitDir, 'cat-file', type, oid]);
}

/** PIDs of the `git cat-file --batch` processes running against `dir`. */
function catFilePids(dir: string): number[] {
  const pids: number[] = [];
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const args = fs
        .readFileSync(`/proc/${entry}/cmdline`, 'utf8')
        .split('\0');
      if (args.includes(dir) && args.includes('cat-file')) {
        pids.push(Number(entry));
      }
    } catch {
      // the process exited while being listed
    }
  }
  return pids;
}

async function waitUntil(condition: () => boolean): Promise<void> {
  while (!condition()) {
    // biome-ignore lint/performance/noAwaitInLoops: polling a condition
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

let blobOid: string;
let treeOid: string;
let commitOid: string;

beforeAll(() => {
  repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-cat-file-'));
  gitDir = path.join(repoDir, 'repo.git');
  execFileSync('git', ['init', '-q', '--bare', gitDir]);
  blobOid = git(['hash-object', '-w', '--stdin'], 'hello\nworld\n');
  treeOid = git(['mktree'], `100644 blob ${blobOid}\tpage.md\n`);
  commitOid = git(['commit-tree', treeOid, '-m', 'c'], undefined);
});

afterAll(() => {
  fs.rmSync(repoDir, { recursive: true, force: true });
});

afterEach(async () => {
  reader?.release();
  await waitUntil(() => catFilePids(gitDir).length === 0);
});

describe('a reader of a repository', () => {
  it('returns each object as git stores it', async () => {
    reader = createGitCatFileReader(gitDir);

    await expect(reader.read(blobOid)).resolves.toEqual({
      type: 'blob',
      content: rawObject('blob', blobOid),
    });
    await expect(reader.read(treeOid)).resolves.toEqual({
      type: 'tree',
      content: rawObject('tree', treeOid),
    });
    await expect(reader.read(commitOid)).resolves.toEqual({
      type: 'commit',
      content: rawObject('commit', commitOid),
    });
  });

  it('answers many concurrent reads, each with its own object', async () => {
    reader = createGitCatFileReader(gitDir);
    const bodies = Array.from({ length: 200 }, (_, i) =>
      // Some bodies are larger than one pipe chunk.
      `body ${i}\n`.repeat(i % 7 === 0 ? 20_000 : 1),
    );
    const oids = bodies.map((body) =>
      git(['hash-object', '-w', '--stdin'], body),
    );

    const objects = await Promise.all(oids.map((oid) => reader.read(oid)));

    expect(objects.map((o) => o.content.toString())).toEqual(bodies);
  });

  it('rejects a missing object with GitObjectNotFoundError and keeps answering', async () => {
    reader = createGitCatFileReader(gitDir);

    await expect(reader.read('0'.repeat(40))).rejects.toBeInstanceOf(
      GitObjectNotFoundError,
    );
    await expect(reader.read(blobOid)).resolves.toMatchObject({
      type: 'blob',
    });
  });

  it('rejects something that is not a full object id without asking git', async () => {
    reader = createGitCatFileReader(gitDir);

    await expect(reader.read('HEAD')).rejects.toThrow(/object id/);
    await expect(reader.read(`${blobOid}\n${blobOid}`)).rejects.toThrow(
      /object id/,
    );
  });

  it('does not start git until the first read', async () => {
    reader = createGitCatFileReader(gitDir);
    expect(catFilePids(gitDir)).toEqual([]);

    await reader.read(blobOid);

    expect(catFilePids(gitDir)).toHaveLength(1);
  });
});

describe('when git exits', () => {
  it('starts git again on the next read after it exited while idle', async () => {
    reader = createGitCatFileReader(gitDir);
    await reader.read(blobOid);
    const [first] = catFilePids(gitDir);
    process.kill(first, 'SIGKILL');
    await waitUntil(() => !catFilePids(gitDir).includes(first));

    await expect(reader.read(treeOid)).resolves.toMatchObject({
      type: 'tree',
    });
  });

  it('retries a read that was waiting for an answer on a new git', async () => {
    reader = createGitCatFileReader(gitDir);
    await reader.read(blobOid);
    const [first] = catFilePids(gitDir);
    // A stopped git cannot answer, so the read is still waiting when it dies.
    process.kill(first, 'SIGSTOP');
    const pending = reader.read(treeOid);
    process.kill(first, 'SIGKILL');

    await expect(pending).resolves.toEqual({
      type: 'tree',
      content: rawObject('tree', treeOid),
    });
    expect(catFilePids(gitDir)).not.toContain(first);
  });

  it('gives up after one retry when git keeps exiting', async () => {
    // git exits at once when the repository does not exist.
    reader = createGitCatFileReader(path.join(repoDir, 'no-such-repo.git'));

    await expect(reader.read(blobOid)).rejects.toThrow(/cat-file/);
  });
});

describe('when git answers with something other than the object asked for', () => {
  const realPath = process.env.PATH;
  afterEach(() => {
    process.env.PATH = realPath;
  });

  // A stand-in for git whose every answer has the given header line.
  function answerEveryReadWith(header: string): void {
    const binDir = fs.mkdtempSync(path.join(repoDir, 'fake-git-'));
    fs.writeFileSync(
      path.join(binDir, 'git'),
      `#!/bin/sh\nwhile read oid; do printf '%s\\nhello\\n' '${header}'; done\n`,
      { mode: 0o755 },
    );
    process.env.PATH = `${binDir}${path.delimiter}${realPath}`;
  }

  it.each([
    ['another object id', `${'0'.repeat(40)} tree 5`],
    ['a size that is not a number', 'OID tree five'],
  ])('fails the read instead of returning it, when the header has %s', async (_, header) => {
    reader = createGitCatFileReader(gitDir);
    answerEveryReadWith(header.replace('OID', treeOid));

    await expect(reader.read(treeOid)).rejects.toThrow(/cat-file/);
    // A git out of step is stopped, not left holding its packs.
    await waitUntil(() => catFilePids(gitDir).length === 0);
  });
});

describe('release()', () => {
  it('lets the current git answer the reads already sent, then exit', async () => {
    reader = createGitCatFileReader(gitDir);
    await reader.read(blobOid);
    const [first] = catFilePids(gitDir);

    const sent = reader.read(treeOid);
    reader.release();

    await expect(sent).resolves.toMatchObject({ type: 'tree' });
    await waitUntil(() => !catFilePids(gitDir).includes(first));
  });

  it('hands later reads to a new git', async () => {
    reader = createGitCatFileReader(gitDir);
    await reader.read(blobOid);
    const [first] = catFilePids(gitDir);

    reader.release();
    await waitUntil(() => !catFilePids(gitDir).includes(first));
    await reader.read(blobOid);

    expect(catFilePids(gitDir)).toHaveLength(1);
  });

  it('is a no-op before the first read', () => {
    reader = createGitCatFileReader(gitDir);

    expect(() => reader.release()).not.toThrow();
    expect(catFilePids(gitDir)).toEqual([]);
  });
});
