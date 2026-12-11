import type { Db, Document, MongoClient, Timestamp } from 'mongodb';

/** Commands the harness itself and the driver's monitoring send; never the job's or the probe's. */
const NOT_COUNTED = new Set([
  'hello',
  'isMaster',
  'ismaster',
  'ping',
  'serverStatus',
  'collStats',
  'replSetGetStatus',
  'buildInfo',
  'endSessions',
  'saslStart',
  'saslContinue',
]);

const JOB_NAMESPACES = ['pagelinks', 'pagelinkbackfilljobs'];

export interface DbSnapshot {
  readonly takenAt: number;
  /** Server-wide: every client of this mongod is counted. */
  readonly commands: Readonly<Record<string, number>>;
  readonly pagelinks: {
    readonly count: number;
    readonly size: number;
    readonly totalIndexSize: number;
  };
  readonly lastOplogTs: Timestamp | null;
}

export interface DbDelta {
  readonly seconds: number;
  readonly commands: Readonly<Record<string, number>>;
  readonly totalCommands: number;
  readonly pagelinks: {
    readonly rowsAdded: number;
    readonly dataBytesAdded: number;
    readonly indexBytesAdded: number;
  };
  /** Oplog entries for the job's collections; null when the oplog no longer reaches back. */
  readonly oplog: {
    readonly entries: number;
    readonly bytes: number;
    readonly byNamespace: Readonly<
      Record<string, { entries: number; bytes: number }>
    >;
  } | null;
}

const flattenCommandTotals = (
  commands: Document | undefined,
): Record<string, number> => {
  const totals: Record<string, number> = {};
  for (const [name, value] of Object.entries(commands ?? {})) {
    if (NOT_COUNTED.has(name)) continue;
    const total = (value as { total?: unknown })?.total;
    if (total != null) totals[name] = Number(total);
  }
  return totals;
};

const oplog = (client: MongoClient) =>
  client.db('local').collection('oplog.rs');

const oplogEdgeTs = async (
  client: MongoClient,
  direction: 1 | -1,
): Promise<Timestamp | null> => {
  const entry = await oplog(client)
    .find({}, { projection: { ts: 1 } })
    .sort({ $natural: direction })
    .limit(1)
    .next();
  return (entry?.ts as Timestamp | undefined) ?? null;
};

export const snapshotDb = async (
  db: Db,
  client: MongoClient,
): Promise<DbSnapshot> => {
  const [status, stats, lastOplogTs] = await Promise.all([
    db.admin().command({ serverStatus: 1 }),
    db.command({ collStats: 'pagelinks' }),
    oplogEdgeTs(client, -1),
  ]);
  return {
    takenAt: Date.now(),
    commands: flattenCommandTotals(status.metrics?.commands),
    pagelinks: {
      count: stats.count,
      size: stats.size,
      totalIndexSize: stats.totalIndexSize,
    },
    lastOplogTs,
  };
};

const oplogSince = async (
  db: Db,
  client: MongoClient,
  since: Timestamp,
): Promise<DbDelta['oplog']> => {
  const first = await oplogEdgeTs(client, 1);
  if (first == null || first.greaterThan(since)) return null;
  const rows = await oplog(client)
    .aggregate<{ _id: string; entries: number; bytes: number }>([
      {
        $match: {
          ts: { $gt: since },
          ns: { $in: JOB_NAMESPACES.map((c) => `${db.databaseName}.${c}`) },
        },
      },
      {
        $group: {
          _id: '$ns',
          entries: { $sum: 1 },
          bytes: { $sum: { $bsonSize: '$$ROOT' } },
        },
      },
    ])
    .toArray();
  return {
    entries: rows.reduce((acc, r) => acc + r.entries, 0),
    bytes: rows.reduce((acc, r) => acc + r.bytes, 0),
    byNamespace: Object.fromEntries(
      rows.map((r) => [r._id, { entries: r.entries, bytes: r.bytes }]),
    ),
  };
};

export const diffDb = async (
  db: Db,
  client: MongoClient,
  before: DbSnapshot,
  after: DbSnapshot,
): Promise<DbDelta> => {
  const commands = Object.fromEntries(
    Object.entries(after.commands)
      .map(([name, n]) => [name, n - (before.commands[name] ?? 0)] as const)
      .filter(([, n]) => n > 0),
  );
  return {
    seconds: (after.takenAt - before.takenAt) / 1000,
    commands,
    totalCommands: Object.values(commands).reduce((acc, n) => acc + n, 0),
    pagelinks: {
      rowsAdded: after.pagelinks.count - before.pagelinks.count,
      dataBytesAdded: after.pagelinks.size - before.pagelinks.size,
      indexBytesAdded:
        after.pagelinks.totalIndexSize - before.pagelinks.totalIndexSize,
    },
    oplog:
      before.lastOplogTs == null
        ? null
        : await oplogSince(db, client, before.lastOplogTs),
  };
};

/** Counted commands per window, for the peak rate a run reaches (not only its average). */
export const startCommandRateSampler = (
  db: Db,
  intervalMs: number,
): { stop: () => Promise<number[]> } => {
  const totals: { at: number; total: number }[] = [];
  const sample = async () => {
    const status = await db.admin().command({ serverStatus: 1 });
    const total = Object.values(
      flattenCommandTotals(status.metrics?.commands),
    ).reduce((acc, n) => acc + n, 0);
    totals.push({ at: Date.now(), total });
  };
  const initial = sample();
  const timer = setInterval(() => void sample(), intervalMs);
  return {
    stop: async () => {
      clearInterval(timer);
      await initial;
      await sample();
      // The window cut short by stop() divides by a short span and reads as a false peak.
      return totals.slice(1).flatMap((s, k) => {
        const spanMs = s.at - totals[k].at;
        return spanMs < intervalMs / 2
          ? []
          : [(s.total - totals[k].total) / (spanMs / 1000)];
      });
    },
  };
};
