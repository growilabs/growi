import { parseBackfillJobRow } from './parse-backfill-job-row';

/** A stored job document as a raw command returns it, in Extended JSON. */
const rawJob = (overrides: Record<string, unknown> = {}) => ({
  _id: { $oid: '000000000000000000000001' },
  status: 'stopped',
  requestedScope: { kind: 'all', maxPages: null, since: null },
  requestedAt: { $date: '2026-03-01T09:00:00.000Z' },
  requestType: 'resume',
  stopRequested: false,
  runCutoff: null,
  runTotal: 100,
  coverage: 'partial',
  coveredSince: { $date: '2026-03-01T00:00:00.000Z' },
  progressMarker: { $oid: '0000000000000000000000aa' },
  processed: 40,
  skippedPages: 2,
  completedAt: { $date: { $numberLong: '1772445600000' } },
  lastError: 'boom',
  failedAttempts: 0,
  retryAt: null,
  claimedBy: null,
  leaseExpiresAt: null,
  ...overrides,
});

describe('parseBackfillJobRow', () => {
  it('reads the admin-state fields, with Extended JSON dates as Dates', () => {
    expect(parseBackfillJobRow(rawJob())).toEqual({
      status: 'stopped',
      stopRequested: false,
      processed: 40,
      runTotal: 100,
      skippedPages: 2,
      coverage: 'partial',
      coveredSince: new Date('2026-03-01T00:00:00.000Z'),
      completedAt: new Date(1772445600000),
      lastError: 'boom',
      failedAttempts: 0,
      retryAt: null,
    });
  });

  it('reads a nullable field missing from an older document as null', () => {
    const { retryAt: _missing, ...olderDocument } = rawJob();

    expect(parseBackfillJobRow(olderDocument)).toMatchObject({
      retryAt: null,
    });
  });

  it.each([
    ['a required field is missing', { status: undefined }, /status/],
    ['a field has the wrong type', { processed: '40' }, /processed/],
    ['a date field holds a string', { retryAt: '2026-03-02' }, /retryAt/],
  ])('throws when %s', (_case, overrides, message) => {
    expect(() => parseBackfillJobRow(rawJob(overrides))).toThrow(message);
  });

  it.each([
    ['null', null],
    ['an array', [rawJob()]],
  ])('throws when the value is %s rather than a document', (_case, raw) => {
    expect(() => parseBackfillJobRow(raw)).toThrow(/not an object/);
  });
});
