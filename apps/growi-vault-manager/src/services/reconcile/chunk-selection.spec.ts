import { describe, expect, it } from 'vitest';

import { selectChunk } from './chunk-selection.js';

/** A page id in the same lowercase 24-digit hex form as an ObjectId; ids order by `n`. */
const id = (n: number): string => n.toString(16).padStart(24, '0');
const ids = (...ns: readonly number[]): string[] => ns.map(id);

describe('selectChunk', () => {
  it('ends the run when neither source has an id left', () => {
    expect(selectChunk([], [], 3)).toEqual({ ids: [], isLast: true });
  });

  it('takes every id of both short reads, in order and once each, as the last chunk', () => {
    expect(selectChunk(ids(1, 4), ids(2, 4), 3)).toEqual({
      ids: ids(1, 2, 4),
      isLast: true,
    });
  });

  it('takes the smallest ids when two short reads hold more than one chunk', () => {
    expect(selectChunk(ids(1, 3), ids(2, 4), 3)).toEqual({
      ids: ids(1, 2, 3),
      isLast: false,
    });
  });

  it('does not pass the last id of a full read, as that source may have ids right after it', () => {
    expect(selectChunk(ids(1, 2, 3), ids(4), 3)).toEqual({
      ids: ids(1, 2, 3),
      isLast: false,
    });
    expect(selectChunk(ids(5), ids(1, 2, 3), 3)).toEqual({
      ids: ids(1, 2, 3),
      isLast: false,
    });
  });

  it('places the ids between the reads of interleaved sources before going past either', () => {
    // Placements read up to 6; pages are short, so every page id is known.
    expect(selectChunk(ids(1, 5), ids(2, 4, 6), 3)).toEqual({
      ids: ids(1, 2, 4),
      isLast: false,
    });
    expect(selectChunk(ids(1, 3, 5), ids(2, 4, 6), 3)).toEqual({
      ids: ids(1, 2, 3),
      isLast: false,
    });
  });

  it('keeps reading after a full chunk even if it happens to be the end', () => {
    expect(selectChunk(ids(1, 2, 3), [], 3)).toEqual({
      ids: ids(1, 2, 3),
      isLast: false,
    });
  });
});
