/**
 * Unit tests for buildActivityListWhere pure function.
 *
 * Tests observable contract: given filter inputs, the function produces the
 * expected Prisma `where` object (or omits clauses when filters are absent).
 * No database access — this is a pure function.
 *
 * Requirements: 2.2 (filter conversion), design.md "apiv3/activity.ts" section.
 */

import { buildActivityListWhere } from './build-activity-list-where';

describe('buildActivityListWhere', () => {
  describe('username filter', () => {
    it('includes snapshot.is.username.in when usernames array is non-empty', () => {
      const where = buildActivityListWhere({
        usernames: ['alice', 'bob'],
        actions: undefined,
        createdAt: undefined,
      });

      expect(where).toMatchObject({
        snapshot: { is: { username: { in: ['alice', 'bob'] } } },
      });
    });

    it('omits snapshot clause when usernames is undefined', () => {
      const where = buildActivityListWhere({
        usernames: undefined,
        actions: undefined,
        createdAt: undefined,
      });

      expect(where).not.toHaveProperty('snapshot');
    });

    it('omits snapshot clause when usernames is empty array', () => {
      const where = buildActivityListWhere({
        usernames: [],
        actions: undefined,
        createdAt: undefined,
      });

      expect(where).not.toHaveProperty('snapshot');
    });
  });

  describe('action filter', () => {
    it('includes action.in when searchableActions is non-empty', () => {
      const where = buildActivityListWhere({
        usernames: undefined,
        actions: ['PAGE_CREATE', 'PAGE_UPDATE'],
        createdAt: undefined,
      });

      expect(where).toMatchObject({
        action: { in: ['PAGE_CREATE', 'PAGE_UPDATE'] },
      });
    });

    it('omits action clause when actions is undefined (filter absent → all results)', () => {
      const where = buildActivityListWhere({
        usernames: undefined,
        actions: undefined,
        createdAt: undefined,
      });

      expect(where).not.toHaveProperty('action');
    });

    // req 2.2 regression guard: the original Mongoose handler added the action
    // clause whenever `parsedSearchFilter.actions != null`, even when every
    // submitted action was filtered out by getAvailableActions (searchableActions
    // === []). Mongoose treated `{ action: [] }` as `{ action: { $in: [] } }`,
    // which returns ZERO results. Omitting the clause on empty would instead
    // return ALL results — an observable divergence (e.g. a bookmarked filter
    // URL whose action names are all now disabled must return zero rows).
    it('includes action.in:[] when actions is present but empty (all invalid → zero results)', () => {
      const where = buildActivityListWhere({
        usernames: undefined,
        actions: [],
        createdAt: undefined,
      });

      expect(where).toMatchObject({ action: { in: [] } });
    });

    it('distinguishes actions-absent from actions-present-but-empty (different where objects)', () => {
      const whereAbsent = buildActivityListWhere({
        usernames: undefined,
        actions: undefined,
        createdAt: undefined,
      });
      const whereEmpty = buildActivityListWhere({
        usernames: undefined,
        actions: [],
        createdAt: undefined,
      });

      // absent → no clause (all results); empty → in:[] (zero results)
      expect(whereAbsent).not.toEqual(whereEmpty);
      expect(whereAbsent).not.toHaveProperty('action');
      expect(whereEmpty).toHaveProperty('action');
    });
  });

  describe('createdAt filter', () => {
    it('uses the given period as it is', () => {
      const createdAt = {
        gte: new Date('2025-01-01T00:00:00.000Z'),
        lte: new Date('2025-01-31T23:59:59.999Z'),
      };

      const where = buildActivityListWhere({
        usernames: undefined,
        actions: undefined,
        createdAt,
      });

      expect(where).toEqual({ createdAt });
    });
  });

  describe('combined filters', () => {
    it('combines all clauses when all filters are present', () => {
      const createdAt = { gte: new Date('2025-01-01T00:00:00.000Z') };

      const where = buildActivityListWhere({
        usernames: ['alice'],
        actions: ['PAGE_CREATE'],
        createdAt,
      });

      expect(where).toMatchObject({
        snapshot: { is: { username: { in: ['alice'] } } },
        action: { in: ['PAGE_CREATE'] },
        createdAt,
      });
    });

    it('produces empty where object when no filters are present', () => {
      const where = buildActivityListWhere({
        usernames: undefined,
        actions: undefined,
        createdAt: undefined,
      });

      expect(where).toEqual({});
    });
  });
});
