import mongoose from 'mongoose';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---- Unit tests for RevisionModel static methods ----
// These tests do NOT connect to MongoDB; they test the static method logic
// by mocking the underlying Mongoose model's `find` method.

import { RevisionModel } from './revision';

/** A stand-in for the query find() returns, whose modifiers return itself. */
function chainableQuery(): object {
  const query = { lean: () => query, batchSize: () => query };
  return query;
}

describe('RevisionModel.bodyQueryByIds', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('returns { query } shape', () => {
    const mockQuery = chainableQuery();
    const findSpy = vi
      .spyOn(RevisionModel, 'find')
      .mockReturnValue(mockQuery as never);

    const validId = new mongoose.Types.ObjectId().toHexString();
    const result = RevisionModel.bodyQueryByIds([validId]);

    expect(result).toHaveProperty('query');
    findSpy.mockRestore();
  });

  it('leaves empty string and non-ObjectId IDs out of the query', () => {
    const mockQuery = chainableQuery();
    const findSpy = vi
      .spyOn(RevisionModel, 'find')
      .mockReturnValue(mockQuery as never);

    const validId = new mongoose.Types.ObjectId().toHexString();
    RevisionModel.bodyQueryByIds(['', 'not-an-oid', validId]);

    expect(findSpy).toHaveBeenCalledWith(
      { _id: { $in: [validId] } },
      { body: 1 },
    );
    findSpy.mockRestore();
  });

  it('handles empty array without throwing', () => {
    const mockQuery = chainableQuery();
    const findSpy = vi
      .spyOn(RevisionModel, 'find')
      .mockReturnValue(mockQuery as never);

    expect(() => RevisionModel.bodyQueryByIds([])).not.toThrow();
    expect(findSpy).toHaveBeenCalledWith({ _id: { $in: [] } }, { body: 1 });
    findSpy.mockRestore();
  });

  it('passes all IDs when all are valid ObjectIds', () => {
    const mockQuery = chainableQuery();
    const findSpy = vi
      .spyOn(RevisionModel, 'find')
      .mockReturnValue(mockQuery as never);

    const id1 = new mongoose.Types.ObjectId().toHexString();
    const id2 = new mongoose.Types.ObjectId().toHexString();
    RevisionModel.bodyQueryByIds([id1, id2]);

    expect(findSpy).toHaveBeenCalledWith(
      { _id: { $in: [id1, id2] } },
      { body: 1 },
    );
    findSpy.mockRestore();
  });
});
