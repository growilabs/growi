import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { parseTreeObject } from './git-tree-object.js';

const OID_1 = '1'.repeat(40);
const OID_2 = '2'.repeat(40);

/** Encodes entries in git's raw tree format: "<mode> <name>\0<20-byte oid>". */
function rawTree(
  entries: ReadonlyArray<{ mode: string; name: string; oid: string }>,
): Buffer {
  return Buffer.concat(
    entries.map((e) =>
      Buffer.concat([
        Buffer.from(`${e.mode} ${e.name}\0`, 'utf8'),
        Buffer.from(e.oid, 'hex'),
      ]),
    ),
  );
}

describe('parseTreeObject', () => {
  let repoDir: string;
  let gitDir: string;

  const git = (args: string[], input?: string): string =>
    execFileSync('git', ['--git-dir', gitDir, ...args], {
      encoding: 'utf8',
      input,
    }).trim();

  beforeAll(() => {
    repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-tree-object-'));
    gitDir = path.join(repoDir, 'repo.git');
    execFileSync('git', ['init', '-q', '--bare', gitDir]);
  });

  afterAll(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
  });

  it('reads a tree written by git: modes, names, oids and types', () => {
    const blob = git(['hash-object', '-w', '--stdin'], 'hello\n');
    const sub = git(['mktree'], `100644 blob ${blob}\tinner.md\n`);
    const root = git(
      ['mktree'],
      [
        `100644 blob ${blob}\tpage.md`,
        `100755 blob ${blob}\trun.sh`,
        `120000 blob ${blob}\tlink`,
        `040000 tree ${sub}\tdir`,
        `160000 commit ${OID_1}\tsubmodule`,
        `100644 blob ${blob}\tページ.md`,
        '',
      ].join('\n'),
    );
    const content = execFileSync('git', [
      '--git-dir',
      gitDir,
      'cat-file',
      'tree',
      root,
    ]);

    expect(parseTreeObject(content)).toEqual([
      // '40000' in the raw object reads as '040000', as isomorphic-git does.
      { mode: '040000', path: 'dir', oid: sub, type: 'tree' },
      { mode: '120000', path: 'link', oid: blob, type: 'blob' },
      { mode: '100644', path: 'page.md', oid: blob, type: 'blob' },
      { mode: '100755', path: 'run.sh', oid: blob, type: 'blob' },
      { mode: '160000', path: 'submodule', oid: OID_1, type: 'commit' },
      { mode: '100644', path: 'ページ.md', oid: blob, type: 'blob' },
    ]);
  });

  it('orders entries by plain string comparison of their names, as isomorphic-git does', () => {
    // git's own order puts "a.md" before the directory "a" ("a/" > "a.md").
    const content = rawTree([
      { mode: '100644', name: 'a.md', oid: OID_1 },
      { mode: '40000', name: 'a', oid: OID_2 },
    ]);

    expect(parseTreeObject(content).map((e) => e.path)).toEqual(['a', 'a.md']);
  });

  it('reads an empty tree as no entries', () => {
    expect(parseTreeObject(Buffer.alloc(0))).toEqual([]);
  });

  it('rejects an entry mode git does not write', () => {
    const content = rawTree([{ mode: '100600', name: 'x', oid: OID_1 }]);

    expect(() => parseTreeObject(content)).toThrow(/mode/);
  });

  it('rejects a truncated object', () => {
    const content = rawTree([{ mode: '100644', name: 'x', oid: OID_1 }]);

    expect(() => parseTreeObject(content.subarray(0, 10))).toThrow();
    expect(() =>
      parseTreeObject(content.subarray(0, content.length - 1)),
    ).toThrow();
  });

  describe('rejects entry names that would leave or alter the checkout, as isomorphic-git does', () => {
    it.each([
      '.',
      '..',
      '.git',
      '.GIT',
      '.git.',
      '.git ',
      '.git::$INDEX_ALLOCATION',
      'git~1',
      '.git~3',
      '.g\u200Cit',
      '\u200C.',
      'a/b',
      'a\\b',
    ])('%j', (name) => {
      const content = rawTree([{ mode: '100644', name, oid: OID_1 }]);

      expect(() => parseTreeObject(content)).toThrow(/unsafe/i);
    });

    it.each(['.github', 'git~10', '..md', 'git'])('but accepts %j', (name) => {
      const content = rawTree([{ mode: '100644', name, oid: OID_1 }]);

      expect(parseTreeObject(content)).toEqual([
        { mode: '100644', path: name, oid: OID_1, type: 'blob' },
      ]);
    });
  });
});
