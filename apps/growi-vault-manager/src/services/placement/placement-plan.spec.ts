import { describe, expect, it } from 'vitest';

import { pickOwner, planPlacement } from './placement-plan.js';
import type {
  DesiredPlacement,
  PlacementRecord,
  PlacementTarget,
  PlanInput,
} from './types.js';

// Page ids are lowercase 24-digit hex strings, as ObjectIds are stored.
const P1 = '000000000000000000000001';
const P2 = '000000000000000000000002';
const P3 = '00000000000000000000000a';

const target = (namespace: string, filePath: string): PlacementTarget => ({
  namespace,
  filePath,
});

const placed = (
  revisionId: string,
  blobOid: string,
  targets: readonly PlacementTarget[],
): DesiredPlacement => ({
  kind: 'placed',
  pagePath: '/unused',
  revisionId,
  blobOid,
  targets,
});

const NONE: DesiredPlacement = { kind: 'none' };

const record = (
  pageId: string,
  revisionId: string | null,
  blobOid: string | null,
  targets: readonly PlacementTarget[],
): PlacementRecord => ({
  pageId,
  pagePath: '/unused',
  revisionId,
  blobOid,
  targets,
});

const buildInput = ({
  desired,
  records = [],
  otherClaimants = [],
}: {
  desired: ReadonlyArray<readonly [string, DesiredPlacement]>;
  records?: readonly PlacementRecord[];
  otherClaimants?: readonly PlacementRecord[];
}): PlanInput => ({
  desired: new Map(desired),
  records: new Map(records.map((r) => [r.pageId, r])),
  otherClaimants,
});

// Entries in iteration order, so the order of namespaces and changes is part of the comparison.
const plan = (input: PlanInput) => [...planPlacement(input).entries()];

describe('pickOwner', () => {
  it('picks the smallest page id whatever the order of the claimants', () => {
    expect(pickOwner([P3, P1, P2])).toBe(P1);
    expect(pickOwner([P2, P3, P1])).toBe(P1);
  });

  it('compares ids as hex strings, which is ObjectId order', () => {
    // 'a' (0x61) sorts after '9' (0x39), as the ObjectId bytes do
    expect(
      pickOwner(['00000000000000000000000a', '000000000000000000000009']),
    ).toBe('000000000000000000000009');
  });

  it('rejects an empty list of claimants', () => {
    expect(() => pickOwner([])).toThrow(/at least one claimant/);
  });
});

describe('planPlacement: one page', () => {
  it('moves the file to the new namespace when the grant changes', () => {
    const input = buildInput({
      desired: [[P1, placed('r1', 'b1', [target('group-g1', 'a.md')])]],
      records: [record(P1, 'r1', 'b1', [target('public', 'a.md')])],
    });

    expect(plan(input)).toEqual([
      ['group-g1', [{ kind: 'write', filePath: 'a.md', blobOid: 'b1' }]],
      ['public', [{ kind: 'delete', filePath: 'a.md' }]],
    ]);
  });

  it('removes the old path and writes the new one when the page is renamed', () => {
    const input = buildInput({
      desired: [[P1, placed('r1', 'b1', [target('public', 'new.md')])]],
      records: [record(P1, 'r1', 'b1', [target('public', 'old.md')])],
    });

    expect(plan(input)).toEqual([
      [
        'public',
        [
          { kind: 'write', filePath: 'new.md', blobOid: 'b1' },
          { kind: 'delete', filePath: 'old.md' },
        ],
      ],
    ]);
  });

  it('writes the new blob when only the revision changes', () => {
    const input = buildInput({
      desired: [[P1, placed('r2', 'b2', [target('public', 'a.md')])]],
      records: [record(P1, 'r1', 'b1', [target('public', 'a.md')])],
    });

    expect(plan(input)).toEqual([
      ['public', [{ kind: 'write', filePath: 'a.md', blobOid: 'b2' }]],
    ]);
  });

  // A trashed page and a completely deleted one both reach the plan as no placement
  // (resolvePlacement tells them apart).
  it('removes the file from every recorded target when the page is trashed or deleted completely', () => {
    const input = buildInput({
      desired: [[P1, NONE]],
      records: [
        record(P1, 'r1', 'b1', [
          target('group-g1', 'a.md'),
          target('group-g2', 'a.md'),
        ]),
      ],
    });

    expect(plan(input)).toEqual([
      ['group-g1', [{ kind: 'delete', filePath: 'a.md' }]],
      ['group-g2', [{ kind: 'delete', filePath: 'a.md' }]],
    ]);
  });

  it('places a page that has no record yet', () => {
    const input = buildInput({
      desired: [[P1, placed('r1', 'b1', [target('public', 'a.md')])]],
    });

    expect(plan(input)).toEqual([
      ['public', [{ kind: 'write', filePath: 'a.md', blobOid: 'b1' }]],
    ]);
  });

  it('removes every target of a widened record, old and new, that the page no longer has', () => {
    // A rename stopped after widen: the record holds old and new paths and still the old revision.
    const input = buildInput({
      desired: [[P1, placed('r2', 'b2', [target('group-g1', 'c.md')])]],
      records: [
        record(P1, 'r1', 'b1', [
          target('public', 'a.md'),
          target('public', 'b.md'),
          target('group-g1', 'c.md'),
        ]),
      ],
    });

    expect(plan(input)).toEqual([
      ['group-g1', [{ kind: 'write', filePath: 'c.md', blobOid: 'b2' }]],
      [
        'public',
        [
          { kind: 'delete', filePath: 'a.md' },
          { kind: 'delete', filePath: 'b.md' },
        ],
      ],
    ]);
  });

  it('writes every desired target when the record does not know which blob was placed', () => {
    const input = buildInput({
      desired: [[P1, placed('r1', 'b1', [target('public', 'a.md')])]],
      records: [record(P1, null, null, [target('public', 'a.md')])],
    });

    expect(plan(input)).toEqual([
      ['public', [{ kind: 'write', filePath: 'a.md', blobOid: 'b1' }]],
    ]);
  });

  it('writes the target again when the record names another revision with the same blob', () => {
    // The recorded blob may predate a write that was committed before the record was narrowed.
    const input = buildInput({
      desired: [[P1, placed('r3', 'b1', [target('public', 'a.md')])]],
      records: [record(P1, 'r1', 'b1', [target('public', 'a.md')])],
    });

    expect(plan(input)).toEqual([
      ['public', [{ kind: 'write', filePath: 'a.md', blobOid: 'b1' }]],
    ]);
  });
});

describe('planPlacement: unchanged pages', () => {
  it('returns no change for a page whose record matches its desired placement', () => {
    const targets = [target('public', 'a.md'), target('group-g1', 'a.md')];
    const input = buildInput({
      desired: [[P1, placed('r1', 'b1', targets)]],
      records: [record(P1, 'r1', 'b1', targets)],
    });

    expect(planPlacement(input).size).toBe(0);
  });

  it('returns no change for a page with no record and no placement', () => {
    const input = buildInput({ desired: [[P1, NONE]] });

    expect(planPlacement(input).size).toBe(0);
  });

  it('leaves out the namespaces of an unchanged page while changing another page', () => {
    const input = buildInput({
      desired: [
        [P1, placed('r1', 'b1', [target('public', 'a.md')])],
        [P2, placed('r2', 'b2', [target('group-g1', 'b.md')])],
      ],
      records: [
        record(P1, 'r1', 'b1', [target('public', 'a.md')]),
        record(P2, 'r1', 'b1', [target('group-g1', 'b.md')]),
      ],
    });

    expect(plan(input)).toEqual([
      ['group-g1', [{ kind: 'write', filePath: 'b.md', blobOid: 'b2' }]],
    ]);
  });
});

describe('planPlacement: several pages claiming one target', () => {
  const shared = target('public', 'a.md');

  it('places the content of the smallest page id when pages claim a target together', () => {
    const input = buildInput({
      desired: [
        [P2, placed('r2', 'b2', [shared])],
        [P1, placed('r1', 'b1', [shared])],
      ],
    });

    expect(plan(input)).toEqual([
      ['public', [{ kind: 'write', filePath: 'a.md', blobOid: 'b1' }]],
    ]);
  });

  it('replaces the content when a page with a smaller id joins an occupied target', () => {
    const input = buildInput({
      desired: [[P1, placed('r1', 'b1', [shared])]],
      otherClaimants: [record(P2, 'r2', 'b2', [shared])],
    });

    expect(plan(input)).toEqual([
      ['public', [{ kind: 'write', filePath: 'a.md', blobOid: 'b1' }]],
    ]);
  });

  it('leaves the target alone when a page with a larger id joins it', () => {
    const input = buildInput({
      desired: [[P2, placed('r2', 'b2', [shared])]],
      otherClaimants: [record(P1, 'r1', 'b1', [shared])],
    });

    expect(planPlacement(input).size).toBe(0);
  });

  it('places the next owner when the owning page leaves and another still claims the target', () => {
    const input = buildInput({
      desired: [[P1, NONE]],
      records: [record(P1, 'r1', 'b1', [shared])],
      otherClaimants: [record(P2, 'r2', 'b2', [shared])],
    });

    expect(plan(input)).toEqual([
      ['public', [{ kind: 'write', filePath: 'a.md', blobOid: 'b2' }]],
    ]);
  });

  it('keeps the file unchanged when a page that does not own the target leaves', () => {
    const input = buildInput({
      desired: [[P2, NONE]],
      records: [record(P2, 'r2', 'b2', [shared])],
      otherClaimants: [record(P1, 'r1', 'b1', [shared])],
    });

    expect(planPlacement(input).size).toBe(0);
  });

  it('removes the file when the last claiming page leaves', () => {
    const input = buildInput({
      desired: [
        [P1, NONE],
        [P2, placed('r2', 'b2', [target('public', 'other.md')])],
      ],
      records: [
        record(P1, 'r1', 'b1', [shared]),
        record(P2, 'r2', 'b2', [shared]),
      ],
    });

    expect(plan(input)).toEqual([
      [
        'public',
        [
          { kind: 'delete', filePath: 'a.md' },
          { kind: 'write', filePath: 'other.md', blobOid: 'b2' },
        ],
      ],
    ]);
  });

  it('judges a page in the desired set by its desired placement even when it is also listed as another claimant', () => {
    const input = buildInput({
      desired: [[P1, NONE]],
      records: [record(P1, 'r1', 'b1', [shared])],
      otherClaimants: [record(P1, 'r1', 'b1', [shared])],
    });

    expect(plan(input)).toEqual([
      ['public', [{ kind: 'delete', filePath: 'a.md' }]],
    ]);
  });

  it('ignores the targets of another claimant that this plan does not touch', () => {
    const input = buildInput({
      desired: [[P2, placed('r2', 'b2', [shared])]],
      records: [record(P2, 'r2', 'b2', [shared])],
      otherClaimants: [
        record(P1, 'r1', 'b1', [shared, target('group-g1', 'z.md')]),
      ],
    });

    expect(planPlacement(input).size).toBe(0);
  });

  it('removes the file when the only claimant left has unknown content', () => {
    const input = buildInput({
      desired: [[P2, NONE]],
      records: [record(P2, 'r2', 'b2', [shared])],
      otherClaimants: [record(P1, null, null, [shared])],
    });

    expect(plan(input)).toEqual([
      ['public', [{ kind: 'delete', filePath: 'a.md' }]],
    ]);
  });

  it('places a claimant with known content even when one with unknown content has a smaller id', () => {
    const input = buildInput({
      desired: [[P2, NONE]],
      records: [record(P2, 'r2', 'b2', [shared])],
      otherClaimants: [
        record(P1, null, null, [shared]),
        record(P3, 'r3', 'b3', [shared]),
      ],
    });

    expect(plan(input)).toEqual([
      ['public', [{ kind: 'write', filePath: 'a.md', blobOid: 'b3' }]],
    ]);
  });
});

describe('planPlacement: order of the input', () => {
  const pageA = [P1, placed('r1', 'b1', [target('public', 'a.md')])] as const;
  const pageB = [
    P2,
    placed('r2', 'b2', [target('public', 'a.md'), target('group-g1', 'b.md')]),
  ] as const;
  const pageC = [P3, NONE] as const;
  const records = [
    record(P2, 'r1', 'b0', [target('restricted-link', 'b.md')]),
    record(P3, 'r3', 'b3', [
      target('group-g2', 'c.md'),
      target('public', 'c.md'),
    ]),
  ];
  const others = [
    record('00000000000000000000000c', 'r5', 'b5', [target('public', 'c.md')]),
    record('00000000000000000000000b', 'r4', 'b4', [target('public', 'c.md')]),
  ];

  it('returns the same namespaces and changes in the same order for any order of pages and claimants', () => {
    const expected = plan(
      buildInput({
        desired: [pageA, pageB, pageC],
        records,
        otherClaimants: others,
      }),
    );

    expect(expected).toEqual([
      ['group-g1', [{ kind: 'write', filePath: 'b.md', blobOid: 'b2' }]],
      ['group-g2', [{ kind: 'delete', filePath: 'c.md' }]],
      [
        'public',
        [
          { kind: 'write', filePath: 'a.md', blobOid: 'b1' },
          { kind: 'write', filePath: 'c.md', blobOid: 'b4' },
        ],
      ],
      ['restricted-link', [{ kind: 'delete', filePath: 'b.md' }]],
    ]);
    expect(
      plan(
        buildInput({
          desired: [pageC, pageB, pageA],
          records: [...records].reverse(),
          otherClaimants: [...others].reverse(),
        }),
      ),
    ).toEqual(expected);
    expect(
      plan(
        buildInput({
          desired: [pageB, pageC, pageA],
          records,
          otherClaimants: [...others].reverse(),
        }),
      ),
    ).toEqual(expected);
  });
});
