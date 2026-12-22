import { Types } from 'mongoose';

import { resolveRevisionId } from './resolve-revision-id';

describe('resolveRevisionId', () => {
  it('returns the id of a revision held as an ObjectId', () => {
    const revision = new Types.ObjectId();

    expect(resolveRevisionId(revision)).toBe(revision.toString());
  });

  it('returns the id of a populated revision document', () => {
    const revision = { _id: new Types.ObjectId(), body: '# body' };

    expect(resolveRevisionId(revision)).toBe(revision._id.toString());
  });

  it.each([
    null,
    undefined,
  ])('returns undefined for a page without a revision (%s)', (revision) => {
    expect(resolveRevisionId(revision)).toBeUndefined();
  });
});
