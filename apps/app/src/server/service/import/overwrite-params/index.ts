import type { GrowiArchiveImportOption } from '~/models/admin/growi-archive-import-option';
import { isImportOptionForPages } from '~/models/admin/import-option-for-pages';

import type { OverwriteParams } from '../import-settings';
import { overwriteParams as overwriteParamsForAttachmentFilesChunks } from './attachmentFiles.chunks';
import { generateOverwriteParams as generateForCommentReactions } from './comment-reactions';
import { generateOverwriteParams as generateForPages } from './pages';
import { generateOverwriteParams as generateForRevisions } from './revisions';
import { overwriteParams as overwriteParamsForSearchHistories } from './searchhistories';

/**
 * generate overwrite params with overwrite-params/* modules
 */
export const generateOverwriteParams = <OPT extends GrowiArchiveImportOption>(
  collectionName: string,
  operatorUserId: string,
  option: OPT,
): OverwriteParams => {
  switch (collectionName) {
    case 'pages':
      if (!isImportOptionForPages(option)) {
        throw new Error('Invalid option for pages');
      }
      return generateForPages(operatorUserId, option);
    case 'revisions':
      if (!isImportOptionForPages(option)) {
        throw new Error('Invalid option for revisions');
      }
      return generateForRevisions(operatorUserId, option);
    case 'attachmentFiles.chunks':
      return overwriteParamsForAttachmentFilesChunks;
    case 'commentreactions':
      return generateForCommentReactions();
    case 'searchhistories':
      return overwriteParamsForSearchHistories;
    default:
      return {};
  }
};
