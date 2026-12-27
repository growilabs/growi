import {
  VAULT_PLACEMENT_BATCH_SIZE,
  type VaultInstruction,
  type VaultReconcileRunFailure,
  type VaultReconcileScope,
} from '@growi/core/dist/interfaces/vault';

import { PageModel } from '../../models/page.js';
import { VaultPagePlacementModel } from '../../models/vault-page-placement.js';
import {
  VaultReconcileRunModel,
  type VaultReconcileRunRecord,
} from '../../models/vault-reconcile-run.js';
import {
  type PageRecord,
  type PlacementRecord,
  placeLoadedPages,
} from '../placement/index.js';
import { loadFormatState } from '../vault-format-gate.js';
import { wipeVault } from '../vault-namespace-builder.js';
import { selectChunk } from './chunk-selection.js';

export type StepResult =
  | { readonly kind: 'continue' }
  | { readonly kind: 'finished' };

type ReconcilePayload = Extract<
  VaultInstruction,
  { op: 'reconcile' }
>['payload'];
type RebuildPayload = Extract<VaultInstruction, { op: 'rebuild' }>['payload'];

/** An instruction that drives a run. */
export type RunInstruction = Extract<
  VaultInstruction,
  { op: 'reconcile' | 'rebuild' }
>;

const CONTINUE: StepResult = { kind: 'continue' };
const FINISHED: StepResult = { kind: 'finished' };

const ALL: VaultReconcileScope = { kind: 'all' };

/** Creates the instruction's run, or reads it as it is when it already exists. */
function startOrLoadRun(
  instruction: RunInstruction,
): Promise<VaultReconcileRunRecord> {
  const { runId } = instruction.payload;
  return instruction.op === 'reconcile'
    ? VaultReconcileRunModel.startOrLoad(
        runId,
        instruction.payload.scope,
        false,
        instruction.payload.maxPages,
      )
    : VaultReconcileRunModel.startOrLoad(runId, ALL, true, null);
}

/**
 * Whether more pages than `maxPages` are in scope, counting the non-empty pages in the page
 * tree as descendantCount does, which apps/app counted when it accepted the request. A page
 * deleted from the DB, left only in the placement list, is not counted. Checked once,
 * before the first chunk, so a failed run places nothing.
 */
async function exceedsMaxPages(
  scope: VaultReconcileScope,
  maxPages: number,
): Promise<boolean> {
  return (await PageModel.countNonEmptyInScope(scope, maxPages + 1)) > maxPages;
}

/**
 * The current DB record and placement record of each page of the chunk. A page read only
 * from the list may still exist outside the scope (moved out of a subtree), and a page read
 * only from `pages` may have a record placed outside it (moved in), so both are read again.
 */
async function loadChunk(
  ids: readonly string[],
  pagesRead: readonly PageRecord[],
  recordsRead: readonly PlacementRecord[],
): Promise<{
  pages: ReadonlyMap<string, PageRecord | null>;
  records: ReadonlyMap<string, PlacementRecord>;
}> {
  const pageById = new Map(pagesRead.map((page) => [page._id, page]));
  const recordById = new Map(
    recordsRead.map((record) => [record.pageId, record]),
  );
  const [pagesFound, recordsFound] = await Promise.all([
    PageModel.findRecordsByIds(ids.filter((id) => !pageById.has(id))),
    VaultPagePlacementModel.findByPageIds(
      ids.filter((id) => !recordById.has(id)),
    ),
  ]);
  for (const page of pagesFound) {
    pageById.set(page._id, page);
  }
  for (const [id, record] of recordsFound) {
    recordById.set(id, record);
  }

  const records = new Map<string, PlacementRecord>();
  for (const id of ids) {
    const record = recordById.get(id);
    if (record != null) {
      records.set(id, record);
    }
  }
  return {
    pages: new Map(ids.map((id) => [id, pageById.get(id) ?? null])),
    records,
  };
}

/**
 * Places the next chunk of the run and moves its cursor past it, or ends the run when
 * nothing is left. The cursor moves only after the chunk is placed, so a step that throws
 * is redone from the same position.
 */
async function placeNextChunk(
  run: VaultReconcileRunRecord,
): Promise<StepResult> {
  const [pagesRead, recordsRead] = await Promise.all([
    PageModel.findRecordsAfter(
      run.scope,
      run.afterId,
      VAULT_PLACEMENT_BATCH_SIZE,
    ),
    VaultPagePlacementModel.findAfter(
      run.scope,
      run.afterId,
      VAULT_PLACEMENT_BATCH_SIZE,
    ),
  ]);
  const chunk = selectChunk(
    pagesRead.map((page) => page._id),
    recordsRead.map((record) => record.pageId),
    VAULT_PLACEMENT_BATCH_SIZE,
  );

  const lastId = chunk.ids.at(-1);
  if (lastId != null) {
    const { pages, records } = await loadChunk(
      chunk.ids,
      pagesRead,
      recordsRead,
    );
    const { placedPageCount } = await placeLoadedPages(pages, records);
    await VaultReconcileRunModel.advance(run.runId, lastId, placedPageCount);
  }

  if (!chunk.isLast) {
    return CONTINUE;
  }
  await VaultReconcileRunModel.finish(run.runId, {
    status: 'done',
    completedAt: new Date(),
  });
  return FINISHED;
}

/** Advances a reconcile by one chunk, creating its run on the first step. */
export async function runReconcileStep(
  payload: ReconcilePayload,
): Promise<StepResult> {
  const run = await startOrLoadRun({ op: 'reconcile', payload });
  if (run.status !== 'running') {
    return FINISHED;
  }
  if (
    run.afterId == null &&
    run.maxPages != null &&
    (await exceedsMaxPages(run.scope, run.maxPages))
  ) {
    await VaultReconcileRunModel.finish(run.runId, {
      status: 'failed',
      completedAt: new Date(),
      failure: { kind: 'limit-exceeded' },
    });
    return FINISHED;
  }
  return placeNextChunk(run);
}

/**
 * Advances a rebuild by one chunk: a full reconcile that first wipes the vault, once per
 * run. A step that stops between the wipe and recording it wipes again, before anything
 * has been placed.
 */
export async function runRebuildStep(
  payload: RebuildPayload,
): Promise<StepResult> {
  const run = await startOrLoadRun({ op: 'rebuild', payload });
  if (run.status !== 'running') {
    return FINISHED;
  }
  if (!run.wiped) {
    await wipeVault();
    // The wipe wrote the content format version; refresh the cached judgment.
    await loadFormatState();
    await VaultReconcileRunModel.markWiped(run.runId);
  }
  return placeNextChunk(run);
}

/**
 * Ends a run as failed, so whoever waits for it stops waiting; a run that has
 * ended keeps its outcome. Given its instruction, creates the run first when
 * it never started. Given only a run id, as for an instruction whose payload
 * cannot be read, ends a running run but creates none: a run is not recorded
 * without the scope it covers.
 */
export async function failRun(
  target: RunInstruction | { readonly runId: string },
  failure: VaultReconcileRunFailure,
): Promise<void> {
  if ('op' in target) {
    await startOrLoadRun(target);
  }
  const runId = 'op' in target ? target.payload.runId : target.runId;
  await VaultReconcileRunModel.finish(runId, {
    status: 'failed',
    completedAt: new Date(),
    failure,
  });
}
