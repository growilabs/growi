/** Seeded PRNG, so two runs of the harness measure byte-identical datasets. */
export const mulberry32 = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

export interface BodyProfile {
  readonly name: string;
  readonly weight: number;
  readonly targetBytes: number;
  readonly links: number;
  /** Rows of a four-column GFM table to embed. */
  readonly tableRows?: number;
}

/**
 * ASSUMED size/link mixes, not measured on real wikis (the prototype's, frozen before B3.4 measured
 * anything). Replace the weights with a real `latestRevisionBodyLength` histogram before
 * treating a duration as an estimate for a particular wiki.
 */
export const DATASET_MIXES = {
  typical: [
    { name: 'small', weight: 0.6, targetBytes: 1_000, links: 3 },
    { name: 'medium', weight: 0.25, targetBytes: 5_000, links: 10 },
    { name: 'large', weight: 0.1, targetBytes: 30_000, links: 40 },
    {
      name: 'table-heavy',
      weight: 0.04,
      targetBytes: 20_000,
      links: 15,
      tableRows: 300,
    },
    { name: 'huge', weight: 0.01, targetBytes: 200_000, links: 150 },
  ],
  // Many near-empty pages: the case the page-rate floor exists for.
  tiny: [{ name: 'tiny', weight: 1, targetBytes: 120, links: 1 }],
} as const satisfies Readonly<Record<string, readonly BodyProfile[]>>;

export type DatasetName = keyof typeof DATASET_MIXES;

export const isDatasetName = (name: string): name is DatasetName =>
  name in DATASET_MIXES;

export interface CapProfile {
  readonly name: string;
  readonly count: number;
  readonly bytes: number;
  readonly shape: 'giant' | 'many';
  readonly overCap: boolean;
}

/** Table-dense bodies at and over the run's body cap, placed at fixed points of every dataset. */
export const capProfilesFor = (capKiB: number): readonly CapProfile[] => {
  const cap = capKiB * 1024;
  return [
    {
      name: 'cap-giant-table',
      count: 10,
      bytes: cap - 64,
      shape: 'giant',
      overCap: false,
    },
    {
      name: 'cap-many-tables',
      count: 10,
      bytes: cap - 64,
      shape: 'many',
      overCap: false,
    },
    {
      name: 'over-cap-1x',
      count: 2,
      bytes: cap + 1024,
      shape: 'many',
      overCap: true,
    },
    {
      name: 'over-cap-2x',
      count: 2,
      bytes: 2 * cap,
      shape: 'many',
      overCap: true,
    },
    {
      name: 'over-cap-4x',
      count: 2,
      bytes: 4 * cap,
      shape: 'many',
      overCap: true,
    },
  ];
};

const FILLER =
  'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore magna aliqua. ';

export interface LinkTargets {
  readonly siteUrl: string;
  readonly missingPrefix: string;
  readonly paths: readonly string[];
  readonly ids: readonly string[];
}

/** Mix of every link shape the extractor and the resolver handle. */
const pickHref = (
  rand: () => number,
  targets: LinkTargets,
  missingSeq: number,
): string => {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
  const r = rand();
  if (r < 0.55) return pick(targets.paths);
  if (r < 0.65) return `/${pick(targets.ids)}`;
  if (r < 0.75) return `${targets.siteUrl}${pick(targets.paths)}`;
  if (r < 0.85) return `${targets.missingPrefix}/missing-${missingSeq}`;
  return `https://example.org/external-${missingSeq}`;
};

const tableBlock = (rows: number): string => {
  const lines = ['| a | b | c | d |', '| --- | --- | --- | --- |'];
  for (let i = 0; i < rows; i++) {
    lines.push(`| row ${i} | cell | cell | value ${i} |`);
  }
  return `${lines.join('\n')}\n`;
};

const fillerOf = (bytes: number): string =>
  FILLER.repeat(Math.ceil(bytes / FILLER.length)).slice(0, Math.max(0, bytes));

export const buildProfileBody = (
  rand: () => number,
  profile: BodyProfile,
  targets: LinkTargets,
  missingSeq: number,
): string => {
  const linkLines = Array.from(
    { length: profile.links },
    (_, k) =>
      `- [link ${k}](${pickHref(rand, targets, missingSeq * 1000 + k)})\n`,
  );
  const table = profile.tableRows != null ? tableBlock(profile.tableRows) : '';
  const fixedBytes = linkLines.join('').length + table.length;
  const gapBytes = Math.floor(
    Math.max(0, profile.targetBytes - fixedBytes) / (linkLines.length + 1),
  );
  const gap = `${fillerOf(gapBytes)}\n\n`;

  const parts: string[] = [gap];
  linkLines.forEach((line, k) => {
    parts.push(line, gap);
    if (k === Math.floor(linkLines.length / 2)) parts.push(table);
  });
  if (linkLines.length === 0) parts.push(table);
  return parts.join('');
};

/** Table-dense markdown of exactly `bytes` UTF-8 bytes, with a link every few rows. */
export const buildCapBody = (
  rand: () => number,
  profile: CapProfile,
  targets: LinkTargets,
  missingSeq: number,
): string => {
  const parts: string[] = [];
  let size = 0;
  const push = (text: string) => {
    parts.push(text);
    size += Buffer.byteLength(text, 'utf8');
  };
  const reserve = 256;
  let row = 0;
  if (profile.shape === 'giant')
    push('| a | b | c | d |\n| --- | --- | --- | --- |\n');
  while (size < profile.bytes - reserve) {
    if (profile.shape === 'many' && row % 10 === 0) {
      push(
        `\nSection ${row / 10} see [ref](${pickHref(rand, targets, missingSeq * 100_000 + row)}).\n\n| a | b | c | d |\n| --- | --- | --- | --- |\n`,
      );
    }
    const cell =
      row % 25 === 0
        ? `[r${row}](${pickHref(rand, targets, missingSeq * 100_000 + row)})`
        : 'cell';
    push(`| row ${row} | ${cell} | cell | value ${row} |\n`);
    row += 1;
  }
  push(`\n${fillerOf(profile.bytes - size - 2)}\n`);
  return parts.join('');
};

export const pickProfile = (
  rand: () => number,
  mix: readonly BodyProfile[],
): BodyProfile => {
  let r = rand();
  for (const profile of mix) {
    if (r < profile.weight) return profile;
    r -= profile.weight;
  }
  return mix[mix.length - 1];
};
