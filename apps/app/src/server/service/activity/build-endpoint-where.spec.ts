import { buildEndpointWhere } from './build-endpoint-where';

describe('buildEndpointWhere', () => {
  it('matches a value equal to the path, or a value of the path followed by "?"', () => {
    expect(buildEndpointWhere(['/_api/v3/page'])).toEqual({
      OR: [
        { endpoint: { in: ['/_api/v3/page'] } },
        { endpoint: { startsWith: '/_api/v3/page\\?' } },
      ],
    });
  });

  it('matches any of multiple paths', () => {
    expect(buildEndpointWhere(['/a', '/b'])).toEqual({
      OR: [
        { endpoint: { in: ['/a', '/b'] } },
        { endpoint: { startsWith: '/a\\?' } },
        { endpoint: { startsWith: '/b\\?' } },
      ],
    });
  });

  it('escapes regex metacharacters in the prefix value but not in the exact-match value', () => {
    const where = buildEndpointWhere(['/a.b/(x)+']);

    expect(where.OR).toContainEqual({ endpoint: { in: ['/a.b/(x)+'] } });
    expect(where.OR).toContainEqual({
      endpoint: { startsWith: '/a\\.b/\\(x\\)\\+\\?' },
    });
  });

  it('passes non-ASCII characters through literally, never as \\u escapes', () => {
    const where = buildEndpointWhere(['/ページ　名']);

    expect(JSON.stringify(where)).not.toContain('\\\\u');
    expect(where.OR).toContainEqual({
      endpoint: { startsWith: '/ページ　名\\?' },
    });
  });

  it('is case-sensitive', () => {
    const serialized = JSON.stringify(buildEndpointWhere(['/Api']));

    expect(serialized).not.toContain('insensitive');
    expect(serialized).toContain('/Api');
  });
});
