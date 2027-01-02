/**
 * Unit tests for buildActivitySearchFilter (pure function).
 *
 * Contract: given the selected/available actions plus days and usernames,
 * produce the ISearchFilter the audit-log list request sends. The key behaviour
 * under test is the `actions` omission: when every available action is selected
 * the filter must NOT carry `actions` (server matches everything, request stays
 * small); a strict subset must carry exactly the selected actions.
 */

import type { SupportedActionType } from '~/interfaces/activity';

import {
  buildActivitySearchFilter,
  buildDateFilter,
} from './build-search-filter';

const AVAILABLE = [
  'PAGE_CREATE',
  'PAGE_UPDATE',
  'PAGE_DELETE',
] as SupportedActionType[];

describe('buildActivitySearchFilter', () => {
  describe('actions omission', () => {
    it('omits actions when every available action is selected', () => {
      const filter = buildActivitySearchFilter({
        selectedActions: [...AVAILABLE],
        availableActions: AVAILABLE,
        startDate: null,
        endDate: null,
        usernames: [],
      });

      expect(filter).not.toHaveProperty('actions');
    });

    it('omits actions regardless of selection order', () => {
      const filter = buildActivitySearchFilter({
        selectedActions: ['PAGE_DELETE', 'PAGE_CREATE', 'PAGE_UPDATE'],
        availableActions: AVAILABLE,
        startDate: null,
        endDate: null,
        usernames: [],
      });

      expect(filter).not.toHaveProperty('actions');
    });

    it('includes exactly the selected actions when a strict subset is selected', () => {
      const filter = buildActivitySearchFilter({
        selectedActions: ['PAGE_CREATE', 'PAGE_UPDATE'],
        availableActions: AVAILABLE,
        startDate: null,
        endDate: null,
        usernames: [],
      });

      expect(filter.actions).toEqual(['PAGE_CREATE', 'PAGE_UPDATE']);
    });

    it('includes actions:[] when nothing is selected (→ server returns zero rows)', () => {
      // Unchecking every action must stay observable as "zero results", not
      // collapse into the all-selected "match everything" case.
      const filter = buildActivitySearchFilter({
        selectedActions: [],
        availableActions: AVAILABLE,
        startDate: null,
        endDate: null,
        usernames: [],
      });

      expect(filter.actions).toEqual([]);
    });

    it('does not treat an empty available list as all-selected', () => {
      // Guard against `0 === 0` false positives: with no available actions there
      // is nothing to match, so `actions` must still be sent (as []).
      const filter = buildActivitySearchFilter({
        selectedActions: [],
        availableActions: [],
        startDate: null,
        endDate: null,
        usernames: [],
      });

      expect(filter.actions).toEqual([]);
    });
  });

  it('carries the usernames', () => {
    const filter = buildActivitySearchFilter({
      selectedActions: [...AVAILABLE],
      availableActions: AVAILABLE,
      startDate: null,
      endDate: null,
      usernames: ['alice', 'bob'],
    });

    expect(filter.usernames).toEqual(['alice', 'bob']);
  });

  it('carries no date condition when no day is selected', () => {
    const filter = buildActivitySearchFilter({
      selectedActions: [...AVAILABLE],
      availableActions: AVAILABLE,
      startDate: null,
      endDate: null,
      usernames: [],
    });

    expect(filter).toEqual({ usernames: [] });
  });
});

describe('buildDateFilter', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    {
      name: 'a start date alone covers that single day',
      tz: 'Asia/Tokyo',
      januaryOffset: -540,
      start: [2026, 12, 1],
      dateFrom: '2026-11-30T15:00:00.000Z',
      dateTo: '2026-12-01T14:59:59.999Z',
    },
    {
      name: 'a range covers its last day to the end',
      tz: 'Asia/Tokyo',
      januaryOffset: -540,
      start: [2026, 12, 1],
      end: [2026, 12, 3],
      dateFrom: '2026-11-30T15:00:00.000Z',
      dateTo: '2026-12-03T14:59:59.999Z',
    },
    {
      name: 'the day daylight saving time starts has 23 hours',
      tz: 'America/New_York',
      januaryOffset: 300,
      start: [2026, 3, 8],
      dateFrom: '2026-03-08T05:00:00.000Z',
      dateTo: '2026-03-09T03:59:59.999Z',
    },
    {
      name: 'the day daylight saving time ends has 25 hours',
      tz: 'America/New_York',
      januaryOffset: 300,
      start: [2026, 11, 1],
      dateFrom: '2026-11-01T04:00:00.000Z',
      dateTo: '2026-11-02T04:59:59.999Z',
    },
    {
      name: 'the day before daylight saving time starts at midnight',
      tz: 'America/Santiago',
      januaryOffset: 180,
      start: [2026, 9, 5],
      dateFrom: '2026-09-05T04:00:00.000Z',
      dateTo: '2026-09-06T03:59:59.999Z',
    },
    {
      name: 'the day daylight saving time starts at midnight begins at 1:00',
      tz: 'America/Santiago',
      januaryOffset: 180,
      start: [2026, 9, 6],
      dateFrom: '2026-09-06T04:00:00.000Z',
      dateTo: '2026-09-07T02:59:59.999Z',
    },
  ])('$tz: $name', ({ tz, januaryOffset, start, end, dateFrom, dateTo }) => {
    vi.stubEnv('TZ', tz);
    // Proves that the stubbed time zone is in effect.
    expect(new Date(2026, 0, 1).getTimezoneOffset()).toBe(januaryOffset);

    // The date picker can hand over a time other than midnight.
    const noon = ([year, month, day]: number[]) =>
      new Date(year, month - 1, day, 12, 34, 56);
    const filter = buildDateFilter(noon(start), end != null ? noon(end) : null);

    expect(filter).toEqual({
      dateFrom: new Date(dateFrom),
      dateTo: new Date(dateTo),
    });
  });
});
