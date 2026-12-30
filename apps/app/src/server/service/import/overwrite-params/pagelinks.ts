import type { OverwriteParams } from '../import-settings';
import { restoreObjectId } from './restore-object-id';

// No Mongoose model backs this collection; the keys are the stored Mongo field names, not
// the Prisma field names.
export const generateOverwriteParams = (): OverwriteParams => ({
  fromPage: restoreObjectId,
  toPage: restoreObjectId,
});
