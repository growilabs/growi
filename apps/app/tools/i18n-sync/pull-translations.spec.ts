import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mock } from 'vitest-mock-extended';

import type { PoeditorClient } from './poeditor-client.ts';
import {
  createPullRequestPublisher,
  SYNC_BRANCH,
} from './pull-request-publisher.ts';
import { main, runPull } from './pull-translations.ts';

type Content = Record<string, unknown>;

const OTHER_LANGUAGES = ['ja_JP', 'zh_CN', 'fr_FR', 'ko_KR'];
const SOURCE = { admin: { a: 'A' }, translation: { t: 'T' }, commons: {} };
const TRANSLATED = {
  admin: { a: 'a0' },
  translation: { t: 't0' },
  commons: {},
};

const JA_TRANSLATION = 'public/static/locales/ja_JP/translation.json';

interface FakePr {
  number: number;
  state: 'open' | 'closed';
  head: string;
  base: string;
  title: string;
  body: string;
}

/** The parts of GitHub's pull request API the sync uses. */
const createFakeGitHub = () => {
  const prs: FakePr[] = [];
  let rejectsCreation = false;

  // biome-ignore lint/suspicious/useAwait: must match fetch's Promise-returning signature.
  const fetchFn: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname !== '/repos/growilabs/growi/pulls') {
      return Response.json({ message: 'Not Found' }, { status: 404 });
    }
    if (init?.method === 'POST') {
      if (rejectsCreation) {
        return Response.json({ message: 'Server Error' }, { status: 500 });
      }
      const pr: FakePr = {
        ...JSON.parse(String(init.body)),
        number: prs.length + 1,
        state: 'open',
      };
      prs.push(pr);
      return Response.json(pr, { status: 201 });
    }
    return Response.json(
      prs.filter(
        (pr) =>
          pr.state === url.searchParams.get('state') &&
          pr.base === (url.searchParams.get('base') ?? pr.base) &&
          `growilabs:${pr.head}` === url.searchParams.get('head'),
      ),
    );
  };

  return {
    prs,
    fetchFn,
    rejectCreation: (rejects: boolean) => {
      rejectsCreation = rejects;
    },
  };
};

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
    { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();

const writeLocale = async (
  repoDir: string,
  language: string,
  contents: Record<string, Content>,
): Promise<void> => {
  const dir = path.join(repoDir, 'public/static/locales', language);
  await mkdir(dir, { recursive: true });
  await Promise.all(
    Object.entries(contents).map(([namespace, content]) =>
      writeFile(
        path.join(dir, `${namespace}.json`),
        `${JSON.stringify(content, null, 2)}\n`,
      ),
    ),
  );
};

describe('runPull', () => {
  let rootDir: string;
  let originDir: string;
  /** Another developer's clone, used to change master. */
  let developerDir: string;
  let github: ReturnType<typeof createFakeGitHub>;
  /** What POEditor returns for each of its own language codes. */
  let exports: Record<string, string>;
  let runCount: number;

  beforeEach(async () => {
    rootDir = await mkdtemp(path.join(tmpdir(), 'i18n-sync-'));
    originDir = path.join(rootDir, 'origin.git');
    developerDir = path.join(rootDir, 'developer');
    git(rootDir, 'init', '--quiet', '--bare', '-b', 'master', originDir);
    git(rootDir, 'clone', '--quiet', originDir, developerDir);
    await writeLocale(developerDir, 'en_US', SOURCE);
    for (const language of OTHER_LANGUAGES) {
      // biome-ignore lint/performance/noAwaitInLoops: a few small fixture files.
      await writeLocale(developerDir, language, TRANSLATED);
    }
    pushToMaster();

    github = createFakeGitHub();
    const unchanged = JSON.stringify(TRANSLATED);
    exports = {
      ja: unchanged,
      'zh-CN': unchanged,
      fr: unchanged,
      ko: unchanged,
    };
    runCount = 0;
  });

  afterEach(async () => {
    await rm(rootDir, { recursive: true, force: true });
  });

  const pushToMaster = (): void => {
    git(developerDir, 'checkout', '--quiet', '-B', 'master');
    git(developerDir, 'add', '-A');
    git(developerDir, 'commit', '--quiet', '-m', 'change');
    git(developerDir, 'push', '--quiet', 'origin', 'master');
  };

  /** One workflow run: a fresh checkout of master, then the sync. */
  const run = () => {
    runCount += 1;
    const checkoutDir = path.join(rootDir, `run-${runCount}`);
    git(rootDir, 'clone', '--quiet', originDir, checkoutDir);

    const poeditorClient = mock<PoeditorClient>();
    // biome-ignore lint/suspicious/useAwait: must match PoeditorClient's Promise-returning signature.
    poeditorClient.exportTranslations.mockImplementation(async (input) => {
      const value = exports[input.language];
      return value == null
        ? { ok: false, error: { type: 'not_found' } }
        : { ok: true, value };
    });
    return runPull({
      poeditorClient,
      publisher: createPullRequestPublisher({
        token: 'token',
        repository: 'growilabs/growi',
        cwd: checkoutDir,
        fetchFn: github.fetchFn,
      }),
      baseDir: checkoutDir,
    });
  };

  const translateInPoeditor = (contents: Record<string, Content>): void => {
    exports.ja = JSON.stringify({ ...TRANSLATED, ...contents });
  };

  const originRef = (ref: string): string =>
    git(
      originDir,
      'for-each-ref',
      '--format=%(objectname)',
      `refs/heads/${ref}`,
    );

  const proposedJson = (file: string): Content =>
    JSON.parse(git(originDir, 'show', `${SYNC_BRANCH}:${file}`));

  const proposedFiles = (): string[] =>
    git(originDir, 'diff', '--name-only', 'master', SYNC_BRANCH).split('\n');

  it('opens one pull request holding only the changed files, and lists the changed keys', async () => {
    translateInPoeditor({ translation: { t: 't1', added: 'new' } });

    await expect(run()).resolves.toEqual({ kind: 'pr_opened', prNumber: 1 });

    expect(github.prs).toHaveLength(1);
    expect(github.prs[0]).toMatchObject({ head: SYNC_BRANCH, base: 'master' });
    expect(github.prs[0].body).toBe(
      [
        '- `ja_JP` / `translation`: 1 added, 0 removed, 1 changed',
        '  - added `added`',
        '  - changed `t`',
      ].join('\n'),
    );
    expect(proposedFiles()).toEqual([JA_TRANSLATION]);
    expect(proposedJson(JA_TRANSLATION)).toEqual({ t: 't1', added: 'new' });
  });

  it('does nothing when POEditor holds no change, even if some keys are untranslated there', async () => {
    translateInPoeditor({ translation: { t: '' } });

    await expect(run()).resolves.toEqual({ kind: 'no_changes' });

    expect(github.prs).toEqual([]);
    expect(originRef(SYNC_BRANCH)).toBe('');
  });

  it('does nothing when a group of keys became one key that is not translated yet', async () => {
    await writeLocale(developerDir, 'en_US', { translation: { t: 'T' } });
    await writeLocale(developerDir, 'ja_JP', {
      translation: { t: { a: 'x' } },
    });
    pushToMaster();
    translateInPoeditor({ translation: { t: '' } });

    await expect(run()).resolves.toEqual({ kind: 'no_changes' });
  });

  it('keeps the lines of unchanged keys in place when POEditor returns the keys in another order', async () => {
    await writeLocale(developerDir, 'ja_JP', {
      translation: { t: 't0', group: { a: 'a0', b: 'b0' }, last: 'l0' },
    });
    pushToMaster();
    translateInPoeditor({
      translation: { last: 'l0', group: { b: 'b1', a: 'a0' }, t: 't0' },
    });

    await run();

    expect(
      git(originDir, 'diff', '--numstat', 'master', SYNC_BRANCH).split('\t'),
    ).toEqual(['1', '1', JA_TRANSLATION]);
  });

  it('keeps the existing value of a key that is untranslated in POEditor when another key changes', async () => {
    translateInPoeditor({ translation: { t: '', added: 'new' } });

    await run();

    expect(proposedJson(JA_TRANSLATION)).toEqual({ t: 't0', added: 'new' });
  });

  it('removes a key only when en_US no longer has it either', async () => {
    await writeLocale(developerDir, 'ja_JP', {
      translation: { t: 't0', obsolete: 'x' },
    });
    pushToMaster();
    translateInPoeditor({ translation: {} });

    await run();

    expect(proposedJson(JA_TRANSLATION)).toEqual({ t: 't0' });
  });

  it.each([
    'master',
    'support/other',
  ])('leaves an open pull request to %s untouched when the translations change again', async (base) => {
    translateInPoeditor({ translation: { t: 't1' } });
    await run();
    github.prs[0].base = base;
    const reviewedPrs = structuredClone(github.prs);
    const reviewedCommit = originRef(SYNC_BRANCH);

    translateInPoeditor({ translation: { t: 't2' } });

    await expect(run()).resolves.toEqual({
      kind: 'pr_already_open',
      prNumber: 1,
    });
    expect(github.prs).toEqual(reviewedPrs);
    expect(originRef(SYNC_BRANCH)).toBe(reviewedCommit);
  });

  it('proposes the remaining changes after the pull request is merged', async () => {
    translateInPoeditor({ translation: { t: 't1' } });
    await run();
    git(developerDir, 'pull', '--quiet', 'origin', SYNC_BRANCH);
    git(developerDir, 'push', '--quiet', 'origin', 'master');
    github.prs[0].state = 'closed';

    await expect(run()).resolves.toEqual({ kind: 'no_changes' });

    translateInPoeditor({ translation: { t: 't2' } });

    await expect(run()).resolves.toEqual({ kind: 'pr_opened', prNumber: 2 });
    expect(proposedJson(JA_TRANSLATION)).toEqual({ t: 't2' });
  });

  it('starts over from the latest master after a conflicting pull request is closed', async () => {
    translateInPoeditor({ translation: { t: 't1' } });
    await run();
    await writeLocale(developerDir, 'ja_JP', { translation: { t: 'dev' } });
    pushToMaster();
    github.prs[0].state = 'closed';

    await expect(run()).resolves.toEqual({ kind: 'pr_opened', prNumber: 2 });

    expect(git(originDir, 'rev-parse', `${SYNC_BRANCH}^`)).toBe(
      originRef('master'),
    );
    expect(proposedJson(JA_TRANSLATION)).toEqual({ t: 't1' });
  });

  it.each([
    ['fails', undefined],
    ['is cut off', '{"admin":{"a":'],
    ['is empty', '{}'],
    ['lacks one namespace', '{"admin":{"a":"a0"},"translation":{"t":"t0"}}'],
  ])('fails without proposing anything when the export of one language %s', async (_, brokenExport) => {
    translateInPoeditor({ translation: { t: 't1' } });
    if (brokenExport == null) {
      delete exports.ko;
    } else {
      exports.ko = brokenExport;
    }

    await expect(run()).rejects.toThrow('ko_KR');

    expect(github.prs).toEqual([]);
    expect(originRef(SYNC_BRANCH)).toBe('');
    await expect(
      readFile(path.join(rootDir, 'run-1', JA_TRANSLATION), 'utf-8'),
    ).resolves.toContain('t0');
  });

  it('opens the pull request on the next run when GitHub rejected it after the push', async () => {
    translateInPoeditor({ translation: { t: 't1' } });
    github.rejectCreation(true);
    await expect(run()).rejects.toThrow('500');

    github.rejectCreation(false);
    translateInPoeditor({ translation: { t: 't2' } });

    await expect(run()).resolves.toEqual({ kind: 'pr_opened', prNumber: 1 });
    expect(proposedJson(JA_TRANSLATION)).toEqual({ t: 't2' });
  });

  it('shortens the key list of a file with many changes', async () => {
    const added = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [`k${i}`, 'x']),
    );
    translateInPoeditor({ translation: { t: 't0', ...added } });

    await run();

    const lines = github.prs[0].body.split('\n');
    expect(lines[0]).toContain('60 added');
    expect(lines).toHaveLength(52);
    expect(lines.at(-1)).toBe('  - and 10 more');
  });
});

describe('main', () => {
  const fetchMock = vi.fn<typeof fetch>();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('POEDITOR_API_TOKEN', 'poeditor-token');
    vi.stubEnv('I18N_SYNC_PUBLISH_TOKEN', 'publish-token');
    vi.stubEnv('GITHUB_REPOSITORY', 'growilabs/growi');
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each([
    'POEDITOR_API_TOKEN',
    'I18N_SYNC_PUBLISH_TOKEN',
    'GITHUB_REPOSITORY',
  ])('fails before any request when %s is not set', async (name) => {
    vi.stubEnv(name, '');

    await main();

    expect(process.exitCode).toBe(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails the process when POEditor cannot be reached', async () => {
    fetchMock.mockRejectedValue(new Error('unreachable'));

    await main();

    expect(process.exitCode).toBe(1);
  });
});
