import {
  type Advisory,
  buildReport,
  type Comment,
  findProblems,
  hasWriteAccess,
  parseStatus,
  type ReportSource,
} from './list-advisories.ts';

const advisory = (overrides: Partial<Advisory> = {}): Advisory => ({
  ghsa_id: 'GHSA-xxxx-xxxx-xxxx',
  state: 'draft',
  summary: 'fictional',
  severity: 'medium',
  cve_id: null,
  updated_at: '2030-01-09T00:00:00Z',
  vulnerabilities: [{ patched_versions: null }],
  ...overrides,
});

const status = (
  stage: string,
  next = '修正（期限 2030-01-31）',
  updatedAt = '2029-12-01T00:00:00Z',
) =>
  parseStatus({
    id: 1,
    updated_at: updatedAt,
    user: { login: 'someone' },
    body: `## 状況\r\n- 段階: ${stage}\r\n- 担当: someone\r\n- 次の作業と期限: ${next}\r\n`,
  });

const options = { now: new Date('2030-01-10T00:00:00Z'), staleDays: 14 };

describe('parseStatus', () => {
  it('reads stage, owner and due date', () => {
    expect(status('修正')).toMatchObject({
      stage: '修正',
      owner: 'someone',
      due: '2030-01-31',
    });
  });

  it('treats an unfilled stage line as unknown', () => {
    expect(status('受付 / 判定 / 修正').stage).toBeNull();
  });
});

describe('findProblems', () => {
  it('reports nothing for a consistent open case', () => {
    expect(findProblems(advisory(), status('修正'), options)).toEqual([]);
  });

  it('reports a passed due date and a long silence', () => {
    const old = advisory({ updated_at: '2029-12-01T00:00:00Z' });
    expect(
      findProblems(old, status('修正', '修正（期限 2030-01-09）'), options),
    ).toEqual(['overdue', 'stale']);
  });

  it('takes only the marked date as the deadline', () => {
    const next = '2030-01-01 に返信済み。判定（期限: 2030-01-20）';
    expect(status('判定', next).due).toBe('2030-01-20');
  });

  it('reports an unfinished case without a deadline', () => {
    expect(findProblems(advisory(), status('修正', '修正'), options)).toEqual([
      'no-due-date',
    ]);
  });

  it('judges deadlines by the date in Japan', () => {
    // 2030-01-10 00:00 in Japan is still 01-09 in UTC.
    const now = new Date('2030-01-09T15:00:00Z');
    expect(
      findProblems(advisory(), status('修正', '修正（期限 2030-01-09）'), {
        ...options,
        now,
      }),
    ).toEqual(['overdue']);
  });

  it('keeps watching a published case until it is complete', () => {
    const published = advisory({
      state: 'published',
      cve_id: 'CVE-2030-00000',
      updated_at: '2029-12-01T00:00:00Z',
      vulnerabilities: [{ patched_versions: '1.0.0' }],
    });
    expect(findProblems(published, status('公開済み'), options)).toEqual([
      'stale',
    ]);
    expect(findProblems(published, status('完了'), options)).toEqual([]);
  });

  it('reports only a missing fixed version for a case from before this flow', () => {
    const published = advisory({
      state: 'published',
      updated_at: '2029-01-01T00:00:00Z',
    });
    expect(findProblems(published, null, options)).toEqual([
      'published-without-fixed-version',
    ]);
  });

  it('counts an edit of the status comment as activity', () => {
    const old = advisory({ updated_at: '2029-12-01T00:00:00Z' });
    const edited = status('修正', undefined, '2030-01-09T00:00:00Z');
    expect(findProblems(old, edited, options)).toEqual([]);
  });

  it('reports a missing status comment only for open cases', () => {
    expect(findProblems(advisory(), null, options)).toEqual([
      'status-not-found',
    ]);
    expect(findProblems(advisory({ state: 'closed' }), null, options)).toEqual(
      [],
    );
  });

  it('reports a published case with an early stage and empty fields', () => {
    expect(
      findProblems(advisory({ state: 'published' }), status('修正'), options),
    ).toEqual([
      'state-stage-mismatch',
      'published-without-cve',
      'published-without-fixed-version',
    ]);
  });
});

describe('hasWriteAccess', () => {
  it('accepts only admin and write', () => {
    expect(['admin', 'write'].map(hasWriteAccess)).toEqual([true, true]);
    expect(['read', 'none'].map(hasWriteAccess)).toEqual([false, false]);
  });
});

describe('buildReport', () => {
  const comment = (login: string, body: string): Comment => ({
    id: 1,
    body,
    updated_at: '2030-01-09T00:00:00Z',
    user: { login },
  });
  const statusBody = (stage: string) =>
    `## 状況\n- 段階: ${stage}\n- 次の作業と期限: 作業（期限 2030-01-31）\n`;
  const source = (overrides: Partial<ReportSource> = {}): ReportSource => ({
    listAdvisories: async () => [advisory()],
    isRepoAdmin: async () => true,
    listComments: async () => [comment('maintainer', statusBody('修正'))],
    canWrite: async (login) => login === 'maintainer',
    ...overrides,
  });
  const firstRow = async (overrides: Partial<ReportSource>) =>
    (await buildReport(source(overrides), options)).advisories[0];

  it('ignores a look-alike from someone without write access', async () => {
    const row = await firstRow({
      listComments: async () => [
        comment('reporter', statusBody('完了')),
        comment('maintainer', statusBody('修正')),
      ],
    });
    expect(row.status?.stage).toBe('修正');
  });

  it('ignores other comments by maintainers', async () => {
    const row = await firstRow({
      listComments: async () => [
        comment(
          'maintainer',
          '## 報告の原文\n~~~~\n## 状況\n- 段階: 完了\n~~~~',
        ),
      ],
    });
    expect(row.status).toBeNull();
    expect(row.findings).toEqual(['status-not-found']);
  });

  it('says when the list may be incomplete', async () => {
    const report = await buildReport(
      source({ isRepoAdmin: async () => false }),
      options,
    );
    expect(report.mayBeIncomplete).toBe(true);
    expect((await buildReport(source(), options)).mayBeIncomplete).toBe(false);
  });

  it('reports unreadable comments instead of a missing status', async () => {
    const row = await firstRow({
      listComments: () => Promise.reject(new Error('HTTP 403')),
    });
    expect(row.findings).toEqual(['comments-unavailable']);
  });
});
