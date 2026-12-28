#!/usr/bin/env node
/**
 * Read-only list of repository security advisories with their status comments
 * and mechanical inconsistencies, for the `vuln-status` skill. The status
 * comment format is defined in
 * `.claude/skills/vuln-status/references/common.md`.
 *
 * Usage: node list-advisories.ts [--stale-days N]
 */
import { execFile } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

const REPO = 'growilabs/growi';
const STAGES = [
  '受付',
  '判定',
  '修正',
  '公開準備',
  '公開済み',
  '完了',
  '却下',
] as const;
type Stage = (typeof STAGES)[number];

export type Advisory = {
  readonly ghsa_id: string;
  readonly state: string;
  readonly summary: string;
  readonly severity: string | null;
  readonly cve_id: string | null;
  readonly updated_at: string;
  readonly vulnerabilities: readonly {
    readonly patched_versions: string | null;
  }[];
};

export type Comment = {
  readonly id: number;
  readonly body: string;
  readonly updated_at: string;
  readonly user: { readonly login: string } | null;
};

export type Status = {
  readonly commentId: number;
  readonly updatedAt: string;
  readonly stage: Stage | null;
  readonly owner: string;
  readonly next: string;
  readonly due: string | null;
};

const field = (body: string, name: string): string =>
  body
    .split(/\r?\n/)
    .find((line) => line.startsWith(`- ${name}:`))
    ?.slice(name.length + 3)
    .trim() ?? '';

export const parseStatus = (comment: Comment): Status => {
  const stage = field(comment.body, '段階');
  const next = field(comment.body, '次の作業と期限');
  return {
    commentId: comment.id,
    updatedAt: comment.updated_at,
    stage: STAGES.find((s) => s === stage) ?? null,
    owner: field(comment.body, '担当'),
    next,
    // Only the marked date is the deadline: the line may mention other dates.
    due: next.match(/期限\s*[:：]?\s*(\d{4}-\d{2}-\d{2})/)?.[1] ?? null,
  };
};

const isOpen = (state: string): boolean =>
  state === 'draft' || state === 'triage';

const stageMatchesState = (stage: Stage, state: string): boolean => {
  if (state === 'published') return stage === '公開済み' || stage === '完了';
  if (state === 'closed') return stage === '却下';
  if (state === 'triage') return stage === '受付' || stage === '判定';
  return stage !== '公開済み' && stage !== '完了' && stage !== '却下';
};

// Deadlines are Japanese calendar dates.
const todayInJapan = (now: Date): string =>
  new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10);

export const findProblems = (
  advisory: Advisory,
  status: Status | null,
  options: { readonly now: Date; readonly staleDays: number },
): string[] => {
  const findings: string[] = [];
  const { state } = advisory;
  // A published case stays unfinished until its stage says 完了. One without a
  // status comment predates this flow.
  const unfinished =
    status == null
      ? isOpen(state)
      : status.stage !== '完了' && status.stage !== '却下';

  if (status == null) {
    if (isOpen(state)) findings.push('status-not-found');
  } else {
    if (status.stage == null || !stageMatchesState(status.stage, state)) {
      findings.push('state-stage-mismatch');
    }
    if (unfinished) {
      if (status.due == null) findings.push('no-due-date');
      else if (status.due < todayInJapan(options.now)) {
        findings.push('overdue');
      }
    }
  }

  // Editing a comment may not touch the advisory's own timestamp.
  const lastActivity = Math.max(
    Date.parse(advisory.updated_at),
    status == null ? 0 : Date.parse(status.updatedAt),
  );
  const idleMs = options.now.getTime() - lastActivity;
  if (unfinished && idleMs > options.staleDays * 86_400_000) {
    findings.push('stale');
  }

  if (state === 'published') {
    // Cases from before this flow often have no CVE number by design.
    if (status != null && advisory.cve_id == null) {
      findings.push('published-without-cve');
    }
    if (!advisory.vulnerabilities.some((v) => v.patched_versions)) {
      findings.push('published-without-fixed-version');
    }
  }
  return findings;
};

// The collaborator permission API reports `maintain` as `write`.
export const hasWriteAccess = (permission: string): boolean =>
  permission === 'admin' || permission === 'write';

/**
 * The maintainers' status comment. Both conditions matter: a reporter can post
 * a look-alike, and maintainers post other comments.
 */
export const selectStatus = async (
  comments: readonly Comment[],
  canWrite: (login: string) => Promise<boolean>,
): Promise<Status | null> => {
  for (const comment of comments) {
    if (
      comment.body.startsWith('## 状況') &&
      comment.user != null &&
      // biome-ignore lint/performance/noAwaitInLoops: stop at the first match
      (await canWrite(comment.user.login))
    ) {
      return parseStatus(comment);
    }
  }
  return null;
};

export type ReportSource = {
  readonly listAdvisories: () => Promise<readonly Advisory[]>;
  readonly isRepoAdmin: () => Promise<boolean>;
  readonly listComments: (ghsaId: string) => Promise<readonly Comment[]>;
  readonly canWrite: (login: string) => Promise<boolean>;
};

export const buildReport = async (
  source: ReportSource,
  options: { readonly now: Date; readonly staleDays: number },
) => {
  const advisories = await source.listAdvisories();
  // Without enough rights the list silently omits unpublished advisories.
  // (Security managers see all of them, but that role cannot be read here.)
  const mayBeIncomplete = !(await source.isRepoAdmin());
  const rows = [];
  for (const advisory of advisories) {
    let status: Status | null = null;
    let unavailable = false;
    try {
      // biome-ignore lint/performance/noAwaitInLoops: sequential for API rate limits
      const comments = await source.listComments(advisory.ghsa_id);
      status = await selectStatus(comments, source.canWrite);
    } catch {
      unavailable = true;
    }
    const findings = findProblems(advisory, status, options);
    rows.push({
      ghsaId: advisory.ghsa_id,
      state: advisory.state,
      severity: advisory.severity,
      summary: advisory.summary,
      updatedAt: advisory.updated_at,
      status,
      findings: unavailable
        ? [
            ...findings.filter((f) => f !== 'status-not-found'),
            'comments-unavailable',
          ]
        : findings,
    });
  }
  return { mayBeIncomplete, advisories: rows };
};

const execFileAsync = promisify(execFile);

const ghGet = async <T>(path: string, ...extra: string[]): Promise<T> => {
  const { stdout } = await execFileAsync(
    'gh',
    ['api', '-X', 'GET', path, ...extra],
    { maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(stdout) as T;
};

// --paginate follows the Link header, which covers cursor-paginated lists.
const ghGetAll = async <T>(path: string): Promise<T[]> =>
  (await ghGet<T[][]>(`${path}?per_page=100`, '--paginate', '--slurp')).flat();

const github: ReportSource = {
  listAdvisories: () => ghGetAll<Advisory>(`repos/${REPO}/security-advisories`),
  isRepoAdmin: async () => {
    const { permissions } = await ghGet<{
      permissions?: { admin?: boolean };
    }>(`repos/${REPO}`);
    return permissions?.admin === true;
  },
  listComments: (ghsaId) =>
    ghGetAll<Comment>(`repos/${REPO}/security-advisories/${ghsaId}/comments`),
  canWrite: async (login) => {
    const { permission } = await ghGet<{ permission: string }>(
      `repos/${REPO}/collaborators/${login}/permission`,
    );
    return hasWriteAccess(permission);
  },
};

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: { 'stale-days': { type: 'string', default: '14' } },
  });
  const staleDays = Number(values['stale-days']);
  if (!Number.isFinite(staleDays))
    throw new Error('--stale-days needs a number');

  const report = await buildReport(github, { now: new Date(), staleDays });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
};

if (
  process.argv[1] != null &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 2;
  });
}
