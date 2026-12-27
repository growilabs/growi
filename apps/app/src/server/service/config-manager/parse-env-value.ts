import type { EnvVarType } from '@growi/core/dist/interfaces';
import { toBoolean } from '@growi/core/dist/utils/env-utils';

export type ParseEnvValueResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly reason: string };

// Non-negative integers only, i.e. exactly the values the former parseInt read
// unchanged: rejects decimals (8.11 would no longer read as 8), hex (0x1F),
// exponents (1e3), signs, surrounding whitespace and trailing garbage (12abc).
const NUMBER_PATTERN = /^\d+$/;
const TRUE_PATTERN = /^(true|1)$/i;
const FALSE_PATTERN = /^(false|0)$/i;

const parseNumber = (value: string): ParseEnvValueResult =>
  NUMBER_PATTERN.test(value)
    ? { ok: true, value: Number(value) }
    : { ok: false, reason: 'expected a non-negative integer such as 4' };

const parseBoolean = (value: string): ParseEnvValueResult => {
  if (TRUE_PATTERN.test(value)) return { ok: true, value: true };
  if (FALSE_PATTERN.test(value)) return { ok: true, value: false };
  return { ok: false, reason: 'expected one of true, false, 1, 0' };
};

const parseObject = (value: string): ParseEnvValueResult => {
  try {
    return { ok: true, value: JSON.parse(value) };
  } catch {
    return { ok: false, reason: 'expected valid JSON' };
  }
};

export const parseEnvValue = (
  value: string,
  type: EnvVarType,
): ParseEnvValueResult => {
  switch (type) {
    case 'number':
      return parseNumber(value);
    case 'boolean':
      return parseBoolean(value);
    case 'object':
      return parseObject(value);
    case 'string':
      return { ok: true, value };
  }
};

/**
 * Reads a value the way the loader did before strict parsing: by the type of
 * defaultValue, leniently. Non-strict mode uses it for rejected values so that
 * turning strict mode off never changes an effective value.
 */
export const parseEnvValueAsBefore = (
  value: string,
  defaultValue: unknown,
): unknown => {
  switch (typeof defaultValue) {
    case 'number':
      return parseInt(value, 10);
    case 'boolean':
      return toBoolean(value);
    case 'object':
      try {
        return JSON.parse(value);
      } catch {
        return null;
      }
    default:
      return value;
  }
};
