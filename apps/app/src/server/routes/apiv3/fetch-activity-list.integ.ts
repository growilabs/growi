/**
 * Endpoint filtering of the audit-log list against a real MongoDB: the `where`
 * that both list routes build via `resolveActivityListWhere` must select
 * activities whose endpoint path part equals a selected endpoint exactly.
 */

import { Types } from 'mongoose';

import { prisma } from '~/utils/prisma';

import { resolveActivityListWhere } from './fetch-activity-list';

const TEST_IP = '10.0.0.94';

// Every seeded endpoint lives under this prefix, so rows other integ files
// leave in the same worker DB never match.
const P = '/__fetch-activity-list-integ';

const AVAILABLE_ACTIONS = ['PAGE_CREATE'] as const;

function makeActivityData(endpoint: string) {
  return {
    id: new Types.ObjectId().toHexString(),
    v: 0,
    action: 'PAGE_CREATE',
    createdAt: new Date(),
    endpoint,
    ip: TEST_IP,
    snapshot: { id: new Types.ObjectId().toHexString() },
    userId: new Types.ObjectId().toHexString(),
  };
}

async function seed(endpoints: readonly string[]): Promise<void> {
  await prisma.activities.createMany({ data: endpoints.map(makeActivityData) });
}

async function findEndpointsMatching(
  selectedEndpoints: string[],
): Promise<string[]> {
  const where = resolveActivityListWhere(AVAILABLE_ACTIONS, {
    endpoints: selectedEndpoints,
  });
  const docs = await prisma.activities.findMany({
    where: { AND: [where, { ip: TEST_IP }] },
    select: { endpoint: true },
  });
  return docs.map((doc) => doc.endpoint ?? '').sort();
}

describe('resolveActivityListWhere endpoint filter (real MongoDB)', () => {
  beforeEach(async () => {
    await prisma.activities.deleteMany({ where: { ip: TEST_IP } });
  });

  afterAll(async () => {
    await prisma.activities.deleteMany({ where: { ip: TEST_IP } });
  });

  it('matches the path part exactly, ignoring the query string and respecting case', async () => {
    await seed([
      `${P}/_api/v3/page`,
      `${P}/_api/v3/page?x=1`,
      `${P}/_api/v3/pages`,
      `${P}/_api/v3/pages?x=1`,
      `${P}/_API/v3/page`,
    ]);

    const result = await findEndpointsMatching([`${P}/_api/v3/page`]);

    expect(result).toEqual([`${P}/_api/v3/page`, `${P}/_api/v3/page?x=1`]);
  });

  it('treats regex metacharacters in the selected path literally', async () => {
    await seed([
      `${P}/_api/v3/file(1).json`,
      `${P}/_api/v3/file(1).json?x=1`,
      // would match if `(`, `)` or `.` reached MongoDB as regex syntax
      `${P}/_api/v3/file1Xjson?x=1`,
    ]);

    const result = await findEndpointsMatching([`${P}/_api/v3/file(1).json`]);

    expect(result).toEqual([
      `${P}/_api/v3/file(1).json`,
      `${P}/_api/v3/file(1).json?x=1`,
    ]);
  });

  it('returns activities matching any of several selected endpoints', async () => {
    await seed([
      `${P}/_api/v3/page`,
      `${P}/_api/v3/users?limit=5`,
      `${P}/_api/v3/pages`,
    ]);

    const result = await findEndpointsMatching([
      `${P}/_api/v3/page`,
      `${P}/_api/v3/users`,
    ]);

    expect(result).toEqual([`${P}/_api/v3/page`, `${P}/_api/v3/users?limit=5`]);
  });
});
