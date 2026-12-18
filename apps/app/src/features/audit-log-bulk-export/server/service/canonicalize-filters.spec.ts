import { canonicalizeFilters } from './canonicalize-filters';

describe('canonicalizeFilters', () => {
  const baseFilters = {
    users: ['6561a1a1a1a1a1a1a1a1a1a2', '6561a1a1a1a1a1a1a1a1a1a1'],
    actions: ['PAGE_VIEW' as const, 'PAGE_CREATE' as const],
    dateFrom: new Date('2023-01-01T00:00:00.000Z'),
    dateTo: new Date('2023-12-31T00:00:00.000Z'),
  };

  it('serializes filters without endpoints exactly as before endpoints existed', () => {
    expect(JSON.stringify(canonicalizeFilters(baseFilters))).toBe(
      '{"users":["6561a1a1a1a1a1a1a1a1a1a1","6561a1a1a1a1a1a1a1a1a1a2"],' +
        '"actions":["PAGE_CREATE","PAGE_VIEW"],' +
        '"dateFrom":"2023-01-01T00:00:00.000Z",' +
        '"dateTo":"2023-12-31T00:00:00.000Z"}',
    );
  });

  it('treats an empty endpoints array the same as omitted endpoints', () => {
    expect(
      JSON.stringify(canonicalizeFilters({ ...baseFilters, endpoints: [] })),
    ).toBe(JSON.stringify(canonicalizeFilters(baseFilters)));
  });

  it('does not depend on the order of endpoints', () => {
    const a = canonicalizeFilters({
      ...baseFilters,
      endpoints: ['/_api/v3/page', '/_api/v3/users'],
    });
    const b = canonicalizeFilters({
      ...baseFilters,
      endpoints: ['/_api/v3/users', '/_api/v3/page'],
    });

    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('treats duplicated endpoints the same as a single occurrence', () => {
    const a = canonicalizeFilters({
      ...baseFilters,
      endpoints: ['/_api/v3/page', '/_api/v3/page'],
    });
    const b = canonicalizeFilters({
      ...baseFilters,
      endpoints: ['/_api/v3/page'],
    });

    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('differs when only the endpoints differ', () => {
    const a = canonicalizeFilters({
      ...baseFilters,
      endpoints: ['/_api/v3/page'],
    });
    const b = canonicalizeFilters({
      ...baseFilters,
      endpoints: ['/_api/v3/pages'],
    });

    expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
    expect(JSON.stringify(a)).not.toBe(
      JSON.stringify(canonicalizeFilters(baseFilters)),
    );
  });
});
