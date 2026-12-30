import { describe, expect, it } from 'vitest';

import type { AdminRelationListItem } from '../types';
import { sortRelations } from './sort-relations';

const relation = (
  relationId: string,
  state: AdminRelationListItem['state'],
): AdminRelationListItem => ({
  relationId,
  platform: 'slack',
  workspaceId: `T-${relationId}`,
  workspaceName: `workspace-${relationId}`,
  label: null,
  state,
  createdAt: '2026-01-01T00:00:00.000Z',
  unpairedAt: state === 'unpaired' ? '2026-02-01T00:00:00.000Z' : null,
});

const ids = (relations: readonly AdminRelationListItem[]): string[] =>
  relations.map((r) => r.relationId);

describe('sortRelations', () => {
  it('puts disconnected relations last', () => {
    const sorted = sortRelations([
      relation('a', 'unpaired'),
      relation('b', 'active'),
      relation('c', 'unpaired'),
      relation('d', 'active'),
    ]);

    expect(sorted.map((r) => r.state)).toEqual([
      'active',
      'active',
      'unpaired',
      'unpaired',
    ]);
  });

  it('keeps the original order within each state', () => {
    const sorted = sortRelations([
      relation('u1', 'unpaired'),
      relation('a1', 'active'),
      relation('u2', 'unpaired'),
      relation('a2', 'active'),
      relation('a3', 'active'),
      relation('u3', 'unpaired'),
      relation('a4', 'active'),
      relation('u4', 'unpaired'),
      relation('a5', 'active'),
      relation('a6', 'active'),
      relation('u5', 'unpaired'),
      relation('a7', 'active'),
    ]);

    expect(ids(sorted)).toEqual([
      'a1',
      'a2',
      'a3',
      'a4',
      'a5',
      'a6',
      'a7',
      'u1',
      'u2',
      'u3',
      'u4',
      'u5',
    ]);
  });

  it('does not change the input array', () => {
    const input: readonly AdminRelationListItem[] = [
      relation('u1', 'unpaired'),
      relation('a1', 'active'),
      relation('u2', 'unpaired'),
      relation('a2', 'active'),
    ];
    const snapshot = [...input];

    const sorted = sortRelations(input);

    expect(input).toEqual(snapshot);
    expect(ids(input)).toEqual(['u1', 'a1', 'u2', 'a2']);
    expect(sorted).not.toBe(input);
  });

  it('returns an empty list for no relations', () => {
    expect(sortRelations([])).toEqual([]);
  });
});
