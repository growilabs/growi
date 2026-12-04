import { Types } from 'mongoose';

import type { OverwriteFunction } from '../overwrite-function';

const { ObjectId } = Types;

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

// The archive stores ObjectIds as hex strings, and convertDocuments casts nothing but `_id`
// for a collection without a Mongoose model. ObjectId.isValid() also accepts any
// 12-character string, which would silently turn a corrupted value into an unrelated
// ObjectId.
export const restoreObjectId: OverwriteFunction = (value) => {
  if (value instanceof ObjectId) {
    return value;
  }
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return new ObjectId(value);
  }
  return value;
};
