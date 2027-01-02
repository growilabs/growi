/**
 * Unit tests for resolveActivityListWhere (pure function).
 *
 * Contract: given the actions available under the current audit-log config and
 * a parsed search filter, produce the Prisma `where` object — intersecting the
 * submitted actions with the available ones and parsing the date range. No DB
 * access.
 *
 * The action-intersection and date-parsing logic used to live inline in the GET
 * route handler; extracting it here lets both the GET and the new POST route
 * share one implementation, and makes the intersection behaviour testable.
 */

import { addMinutes } from 'date-fns/addMinutes';
import { parseISO } from 'date-fns/parseISO';

import type { ISearchFilter } from '~/interfaces/activity';

import { resolveActivityListWhere } from './fetch-activity-list';

const AVAILABLE = ['PAGE_CREATE', 'PAGE_UPDATE', 'PAGE_DELETE'] as const;

describe('resolveActivityListWhere', () => {
  describe('action intersection', () => {
    it('omits the action clause when actions is absent (→ all results)', () => {
      const where = resolveActivityListWhere(AVAILABLE, {});

      expect(where).not.toHaveProperty('action');
    });

    it('keeps every action when all submitted actions are available', () => {
      const where = resolveActivityListWhere(AVAILABLE, {
        actions: ['PAGE_CREATE', 'PAGE_UPDATE'],
      });

      expect(where).toMatchObject({
        action: { in: ['PAGE_CREATE', 'PAGE_UPDATE'] },
      });
    });

    it('drops submitted actions that are not currently available', () => {
      const where = resolveActivityListWhere(AVAILABLE, {
        // PAGE_CREATE is available; ADMIN_APP_SETTING_UPDATE is not
        actions: ['PAGE_CREATE', 'ADMIN_APP_SETTING_UPDATE'],
      });

      expect(where).toMatchObject({ action: { in: ['PAGE_CREATE'] } });
    });

    it('emits action.in:[] when every submitted action is unavailable (→ zero results)', () => {
      const where = resolveActivityListWhere(AVAILABLE, {
        actions: ['ADMIN_APP_SETTING_UPDATE'],
      });

      // present-but-all-invalid must be distinguishable from absent: in:[] means
      // zero results, matching the original Mongoose { action: { $in: [] } }.
      expect(where).toMatchObject({ action: { in: [] } });
    });
  });

  describe('date range parsing', () => {
    it('builds a createdAt clause from a valid ISO start/end range', () => {
      const startDate = '2025-01-01T00:00:00.000Z';
      const endDate = '2025-01-31T00:00:00.000Z';

      const where = resolveActivityListWhere(AVAILABLE, {
        dates: { startDate, endDate },
      });

      expect(where).toMatchObject({
        createdAt: {
          gte: parseISO(startDate),
          lt: addMinutes(parseISO(endDate), 1439),
        },
      });
    });

    it('covers the day of startDate alone when endDate is blank', () => {
      const startDate = '2025-03-15T00:00:00.000Z';

      const where = resolveActivityListWhere(AVAILABLE, {
        dates: { startDate, endDate: '' },
      });

      expect(where.createdAt).toEqual({
        gte: parseISO(startDate),
        lt: addMinutes(parseISO(startDate), 1439),
      });
    });

    it('covers one day when startDate and endDate are the same', () => {
      const day = '2025-06-01T00:00:00.000Z';

      const where = resolveActivityListWhere(AVAILABLE, {
        dates: { startDate: day, endDate: day },
      });

      expect(where.createdAt).toEqual({
        gte: parseISO(day),
        lt: addMinutes(parseISO(day), 1439),
      });
    });

    it('omits the createdAt clause when only endDate is given', () => {
      const where = resolveActivityListWhere(AVAILABLE, {
        dates: { startDate: null, endDate: '2025-01-31T00:00:00.000Z' },
      });

      expect(where).not.toHaveProperty('createdAt');
    });

    it('omits the createdAt clause when the dates are empty strings', () => {
      const where = resolveActivityListWhere(AVAILABLE, {
        dates: { startDate: '', endDate: '' },
      });

      expect(where).not.toHaveProperty('createdAt');
    });

    it('omits the createdAt clause when dates is absent', () => {
      const where = resolveActivityListWhere(AVAILABLE, {});

      expect(where).not.toHaveProperty('createdAt');
    });
  });

  describe('dateFrom and dateTo', () => {
    it('matches from dateFrom to dateTo, both included, without adding time', () => {
      const where = resolveActivityListWhere(AVAILABLE, {
        dateFrom: '2026-12-01T00:00:00.000+09:00',
        dateTo: '2026-12-01T14:59:59.999Z',
      });

      expect(where.createdAt).toEqual({
        gte: new Date('2026-11-30T15:00:00.000Z'),
        lte: new Date('2026-12-01T14:59:59.999Z'),
      });
    });

    it('leaves the other end open when only one is given', () => {
      const instant = '2026-12-01T00:00:00Z';

      expect(
        resolveActivityListWhere(AVAILABLE, { dateFrom: instant }).createdAt,
      ).toEqual({ gte: new Date(instant) });
      expect(
        resolveActivityListWhere(AVAILABLE, { dateTo: instant }).createdAt,
      ).toEqual({ lte: new Date(instant) });
    });

    it('omits the createdAt clause when both are null', () => {
      const where = resolveActivityListWhere(AVAILABLE, {
        dateFrom: null,
        dateTo: null,
      });

      expect(where).not.toHaveProperty('createdAt');
    });

    it.each([
      { name: 'a date without a time', value: '2026-12-01' },
      { name: 'a time without an offset', value: '2026-12-01T00:00:00' },
      { name: 'a day not on the calendar', value: '2026-02-30T00:00:00Z' },
      { name: 'free text', value: 'yesterday' },
      { name: 'a week date', value: '2026-W49-2T00:00:00Z' },
      {
        name: 'a year of more than four digits',
        value: '+020261-01-01T00:00:00.000Z',
      },
      // The database cannot compare with these two.
      {
        name: 'a time after the year 9999 in UTC',
        value: '9999-12-31T23:59:59-12:00',
      },
      {
        name: 'a time before the year 0 in UTC',
        value: '0000-01-01T00:00:00+12:00',
      },
      { name: 'an empty string', value: '' },
      { name: 'a number', value: 1764547200000 },
      { name: 'an array', value: ['2026-12-01T00:00:00Z'] },
      { name: 'an object', value: { $gt: '' } },
    ])('rejects $name', ({ value }) => {
      for (const key of ['dateFrom', 'dateTo']) {
        // Parsed from a request, so the value can be of any type.
        const filter: ISearchFilter = JSON.parse(
          JSON.stringify({ [key]: value }),
        );

        expect(() => resolveActivityListWhere(AVAILABLE, filter)).toThrow(key);
      }
    });

    it('rejects a request that also has a day in dates', () => {
      expect(() =>
        resolveActivityListWhere(AVAILABLE, {
          dateFrom: '2026-12-01T00:00:00Z',
          dates: { startDate: '2026-12-01', endDate: '' },
        }),
      ).toThrow('dates');
    });

    it('accepts blank dates next to dateFrom', () => {
      const where = resolveActivityListWhere(AVAILABLE, {
        dateFrom: '2026-12-01T00:00:00Z',
        dates: { startDate: '', endDate: null },
      });

      expect(where.createdAt).toEqual({
        gte: new Date('2026-12-01T00:00:00Z'),
      });
    });
  });

  describe('usernames', () => {
    it('passes usernames through to the snapshot composite filter', () => {
      const where = resolveActivityListWhere(AVAILABLE, {
        usernames: ['alice'],
      });

      expect(where).toMatchObject({
        snapshot: { is: { username: { in: ['alice'] } } },
      });
    });
  });
});
