import type { pagelinkbackfilljobs } from '~/generated/prisma/client';
import { normalizeAggregateRaw } from '~/server/util/prisma-raw-normalize';

/** The fields of the job document the admin state is built from. */
export type BackfillJobRow = Pick<
  pagelinkbackfilljobs,
  | 'status'
  | 'stopRequested'
  | 'processed'
  | 'runTotal'
  | 'skippedPages'
  | 'coverage'
  | 'coveredSince'
  | 'completedAt'
  | 'lastError'
  | 'failedAttempts'
  | 'retryAt'
>;

type Check<T> = (value: unknown) => value is T;

const isString: Check<string> = (value) => typeof value === 'string';
const isNumber: Check<number> = (value) => typeof value === 'number';
const isBoolean: Check<boolean> = (value) => typeof value === 'boolean';
const isDate: Check<Date> = (value) => value instanceof Date;

/**
 * Type the admin-state fields of a job document that a raw command returned as Extended JSON.
 * A missing nullable field reads as null, as Prisma reads it.
 *
 * @throws when the value is not a document, or a field is missing or of the wrong type
 */
export const parseBackfillJobRow = (raw: unknown): BackfillJobRow => {
  const doc = normalizeAggregateRaw(raw);
  if (doc == null || typeof doc !== 'object' || Array.isArray(doc)) {
    throw new Error('backfill job document is not an object');
  }

  const required = <T>(key: keyof BackfillJobRow, is: Check<T>): T => {
    const value: unknown = Reflect.get(doc, key);
    if (!is(value)) throw new Error(`backfill job field ${key} is invalid`);
    return value;
  };
  const nullable = <T>(key: keyof BackfillJobRow, is: Check<T>): T | null => {
    const value: unknown = Reflect.get(doc, key) ?? null;
    if (value === null) return null;
    if (!is(value)) throw new Error(`backfill job field ${key} is invalid`);
    return value;
  };

  return {
    status: required('status', isString),
    stopRequested: required('stopRequested', isBoolean),
    processed: required('processed', isNumber),
    runTotal: nullable('runTotal', isNumber),
    skippedPages: required('skippedPages', isNumber),
    coverage: required('coverage', isString),
    coveredSince: nullable('coveredSince', isDate),
    completedAt: nullable('completedAt', isDate),
    lastError: nullable('lastError', isString),
    failedAttempts: required('failedAttempts', isNumber),
    retryAt: nullable('retryAt', isDate),
  };
};
