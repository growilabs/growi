import type { Db, Document } from 'mongodb';
import { Types } from 'mongoose';

import {
  buildCapBody,
  buildProfileBody,
  type CapProfile,
  capProfilesFor,
  DATASET_MIXES,
  type DatasetName,
  type LinkTargets,
  mulberry32,
  pickProfile,
} from './perf-bodies.test-kit';

const PATH_ROOT = '/perf-bf';
export const HUB_PATH = `${PATH_ROOT}/hub`;

// Real paths are hierarchical, and one non-Latin-1 character makes V8 store a whole string
// two-byte, so a share of Japanese segments keeps the resolver's measured footprint honest.
const SECTIONS = [
  'engineering',
  'sales',
  'support',
  'projects',
  'meetings',
  '開発',
  '議事録',
  '営業部',
  '手順書',
  'お知らせ',
];
const SUBSECTIONS = [
  '2025',
  '2026',
  'design',
  'runbooks',
  'onboarding',
  '仕様',
  '定例',
  '障害報告',
  'ナレッジ',
];
const NAMES = [
  'notes',
  'overview',
  'plan',
  'retrospective',
  'メモ',
  '設計書',
  '議事メモ',
  'トラブルシュート',
];

/** Ascending and deterministic, so the walk's `_id` order is the seed's index order. */
const idAt = (prefix: string, index: number): Types.ObjectId =>
  new Types.ObjectId(`${prefix}${index.toString(16).padStart(16, '0')}`);
export const pageIdAt = (index: number): Types.ObjectId =>
  idAt('65000000', index);
const revisionIdAt = (index: number): Types.ObjectId => idAt('66000000', index);

const buildPaths = (count: number, seed: number): string[] => {
  const rand = mulberry32(seed ^ 0x5eed);
  const pick = (xs: readonly string[]) => xs[Math.floor(rand() * xs.length)];
  return Array.from({ length: count }, (_, i) => {
    if (i === 0) return HUB_PATH;
    const sub = rand() < 0.7 ? `/${pick(SUBSECTIONS)}` : '';
    return `${PATH_ROOT}/${pick(SECTIONS)}${sub}/${pick(NAMES)}-${i}`;
  });
};

/** Evenly spread over the walk, never page 0 (the hub). */
const capPlacements = (
  count: number,
  capKiB: number,
): Map<number, CapProfile> => {
  const profiles = capProfilesFor(capKiB).flatMap((p) =>
    Array.from({ length: p.count }, () => p),
  );
  return new Map(
    profiles.map((profile, k) => [
      Math.max(1, Math.floor(((k + 1) * count) / (profiles.length + 1))),
      profile,
    ]),
  );
};

const hubSources = (
  count: number,
  inbound: number,
  caps: ReadonlyMap<number, CapProfile>,
): Set<number> => {
  const stride = Math.max(1, Math.floor((count - 1) / inbound));
  const sources = new Set<number>();
  for (let i = 1; i < count && sources.size < inbound; i += stride) {
    sources.add(caps.has(i) ? i + 1 : i);
  }
  return sources;
};

export interface SeededDataset {
  readonly dataset: DatasetName;
  readonly pages: number;
  readonly totalBodyBytes: number;
  readonly avgBodyBytes: number;
  readonly profileCounts: Readonly<Record<string, number>>;
  readonly nearCapPages: number;
  /** Every page over the cap, mix pages included: the pages the run must skip. */
  readonly overCapPages: number;
  readonly hubId: Types.ObjectId;
  readonly hubInbound: number;
  readonly avgPathChars: number;
  /** Not reported: what the live-read probe and the per-page join need. */
  readonly paths: readonly string[];
  readonly profileByIndex: readonly string[];
}

const INSERT_BATCH = 500;

/**
 * Inserts `count` pages and their revisions straight into the collections, so the live listener
 * creates no `pagelinks` rows, then the hub's inbound rows only: those pages link to the hub, so
 * the walk rewrites the rows unchanged and the hub's read cost stays the same throughout a run.
 */
export const seedDataset = async (
  db: Db,
  params: {
    readonly dataset: DatasetName;
    readonly count: number;
    readonly siteUrl: string;
    readonly seed: number;
    readonly hubInbound: number;
    /** The run's body cap: the near-cap and over-cap pages are sized from it. */
    readonly capKiB: number;
  },
): Promise<SeededDataset> => {
  const { dataset, count, siteUrl, seed } = params;
  const mix = DATASET_MIXES[dataset];
  const rand = mulberry32(seed);
  const ids = Array.from({ length: count }, (_, i) => pageIdAt(i));
  const paths = buildPaths(count, seed);
  const targets: LinkTargets = {
    siteUrl,
    missingPrefix: PATH_ROOT,
    paths: paths.slice(1),
    ids: ids.slice(1).map(String),
  };
  const caps = capPlacements(count, params.capKiB);
  const sources = hubSources(count, params.hubInbound, caps);

  const author = new Types.ObjectId();
  const rootId = new Types.ObjectId();
  const now = new Date();
  const profileCounts: Record<string, number> = {};
  const profileByIndex: string[] = [];
  let totalBodyBytes = 0;
  let overCapPages = 0;

  const bodyAt = (i: number): string => {
    const cap = caps.get(i);
    if (cap != null) {
      profileByIndex.push(cap.name);
      return buildCapBody(rand, cap, targets, i);
    }
    if (i === 0) {
      profileByIndex.push('hub');
      return 'The page every hub source links to.\n';
    }
    const profile = pickProfile(rand, mix);
    profileByIndex.push(profile.name);
    const body = buildProfileBody(rand, profile, targets, i);
    return sources.has(i) ? `${body}\n- [hub](${HUB_PATH})\n` : body;
  };

  for (let from = 0; from < count; from += INSERT_BATCH) {
    const revisionDocs: Document[] = [];
    const pageDocs: Document[] = [];
    for (let i = from; i < Math.min(from + INSERT_BATCH, count); i++) {
      const body = bodyAt(i);
      const bodyBytes = Buffer.byteLength(body, 'utf8');
      const name = profileByIndex[i];
      profileCounts[name] = (profileCounts[name] ?? 0) + 1;
      totalBodyBytes += bodyBytes;
      if (bodyBytes > params.capKiB * 1024) overCapPages += 1;
      revisionDocs.push({
        _id: revisionIdAt(i),
        pageId: ids[i],
        body,
        author,
        format: 'markdown',
        hasDiffToPrev: false,
        createdAt: now,
        __v: 0,
      });
      pageDocs.push({
        _id: ids[i],
        path: paths[i],
        grant: 1,
        status: 'published',
        grantedUsers: [],
        grantedGroups: [],
        parent: rootId,
        descendantCount: 0,
        revision: revisionIdAt(i),
        latestRevisionBodyLength: body.length,
        creator: author,
        lastUpdateUser: author,
        liker: [],
        seenUsers: [author],
        commentCount: 0,
        isEmpty: false,
        createdAt: now,
        updatedAt: now,
        __v: 0,
      });
    }
    // biome-ignore lint/performance/noAwaitInLoops: batched sequentially to bound memory
    await db
      .collection('revisions')
      .insertMany(revisionDocs, { ordered: false });
    await db.collection('pages').insertMany(pageDocs, { ordered: false });
  }

  await db.collection('pagelinks').insertMany(
    [...sources].map((i) => ({
      fromPage: ids[i],
      toPath: HUB_PATH,
      toPage: ids[0],
    })),
  );

  const capCounts = [...caps.values()];
  return {
    dataset,
    pages: count,
    totalBodyBytes,
    avgBodyBytes: Math.round(totalBodyBytes / count),
    profileCounts,
    nearCapPages: capCounts.filter((p) => !p.overCap).length,
    overCapPages,
    hubId: ids[0],
    hubInbound: sources.size,
    avgPathChars: Math.round(
      paths.reduce((acc, p) => acc + p.length, 0) / count,
    ),
    paths,
    profileByIndex,
  };
};
