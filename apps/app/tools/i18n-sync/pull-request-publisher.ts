import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const API_BASE_URL = 'https://api.github.com';
const BASE_BRANCH = 'master';

/** The only branch the pull sync opens its pull request from. */
export const SYNC_BRANCH = 'i18n-sync/structural-review';

const GIT_AUTHOR_NAME = 'github-actions[bot]';
const GIT_AUTHOR_EMAIL =
  '41898282+github-actions[bot]@users.noreply.github.com';

export interface PullRequestPublisherOptions {
  readonly token: string;
  /** `owner/repo`. */
  readonly repository: string;
  /** A directory inside the checkout whose HEAD the sync branch is cut from. */
  readonly cwd: string;
  readonly fetchFn?: typeof fetch;
}

export interface PullRequestPublisher {
  /** The number of an open pull request from the sync branch, or `null`. */
  findOpenPr(): Promise<number | null>;
  /**
   * Commits `filePaths` onto a new sync branch and opens a pull request.
   * Replaces the branch, so call it only when `findOpenPr` returns `null`.
   */
  openPr(input: {
    readonly filePaths: readonly string[];
    readonly title: string;
    readonly body: string;
  }): Promise<number>;
}

export const createPullRequestPublisher = (
  options: PullRequestPublisherOptions,
): PullRequestPublisher => {
  const { token, repository, cwd, fetchFn = fetch } = options;

  const git = (...args: string[]) => execFileAsync('git', args, { cwd });

  const request = async (
    method: 'GET' | 'POST',
    path: string,
    body?: Readonly<Record<string, string>>,
  ): Promise<unknown> => {
    const response = await fetchFn(
      `${API_BASE_URL}/repos/${repository}${path}`,
      {
        method,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'x-github-api-version': '2022-11-28',
        },
        body: body != null ? JSON.stringify(body) : undefined,
      },
    );
    if (!response.ok) {
      throw new Error(
        `GitHub API ${method} ${path} failed with status ${response.status}: ${await response.text()}`,
      );
    }
    return response.json();
  };

  return {
    async findOpenPr() {
      // GitHub ignores a `head` filter that has no owner. The base branch is
      // left out on purpose: a pull request to any base shares this branch.
      const query = new URLSearchParams({
        state: 'open',
        head: `${repository.split('/')[0]}:${SYNC_BRANCH}`,
      });
      const openPrs = (await request('GET', `/pulls?${query}`)) as readonly {
        readonly number: number;
      }[];
      return openPrs[0]?.number ?? null;
    },

    async openPr({ filePaths, title, body }) {
      await git('checkout', '-B', SYNC_BRANCH);
      await git(
        '-c',
        `user.name=${GIT_AUTHOR_NAME}`,
        '-c',
        `user.email=${GIT_AUTHOR_EMAIL}`,
        'commit',
        '-m',
        title,
        '--',
        ...filePaths,
      );
      // The branch may be left over from a closed pull request, or from a run
      // that failed before opening one.
      await git('push', '--force', 'origin', SYNC_BRANCH);

      const created = (await request('POST', '/pulls', {
        title,
        body,
        head: SYNC_BRANCH,
        base: BASE_BRANCH,
      })) as { readonly number: number };
      return created.number;
    },
  };
};
