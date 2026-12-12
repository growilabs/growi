import { pathUtils } from '@growi/core/dist/utils';
import { markdownSectionBlock } from '@growi/slack/dist/utils/block-kit-builder';
import { reshapeContentsBody } from '@growi/slack/dist/utils/reshape-contents-body';
import mongoose from 'mongoose';

import { SlackCommandHandlerError } from '~/server/models/vo/slack-command-handler-error';
import { generalXssFilter } from '~/services/general-xss-filter';
import loggerFactory from '~/utils/logger';

import { growiInfoService } from '../growi-info';
import { findUserPageWriteRefusal } from '../page/user-page-write-guard';

const _logger = loggerFactory('growi:service:CreatePageService');

class CreatePageService {
  /** @type {import('~/server/crowi').default} Crowi instance */
  crowi;

  /** @param {import('~/server/crowi').default} crowi Crowi instance */
  constructor(crowi) {
    this.crowi = crowi;
  }

  async createPageInGrowi(
    interactionPayloadAccessor,
    path,
    contentsBody,
    respondUtil,
    user,
  ) {
    const reshapedContentsBody = reshapeContentsBody(contentsBody);

    // sanitize path
    const sanitizedPath = generalXssFilter.process(path);
    const normalizedPath = pathUtils.normalizePath(sanitizedPath);

    // Slack create does not require the user home's owner to exist; only the setting refuses.
    const refusal = await findUserPageWriteRefusal({ newPath: normalizedPath });
    if (refusal === 'user-pages-disabled') {
      throw new SlackCommandHandlerError('User pages are disabled');
    }

    // Since an ObjectId is required for creating a page, if a user does not exist, a dummy user will be generated
    const userOrDummyUser =
      user != null ? user : { _id: new mongoose.Types.ObjectId() };

    const page = await this.crowi.pageService.create(
      normalizedPath,
      reshapedContentsBody,
      userOrDummyUser,
      {},
    );

    // Send a message when page creation is complete
    const growiUri = growiInfoService.getSiteUrl();
    await respondUtil.respond({
      text: 'Page has been created',
      blocks: [
        markdownSectionBlock(
          `The page <${decodeURI(`${growiUri}/${page._id} | ${decodeURI(growiUri + normalizedPath)}`)}> has been created.`,
        ),
      ],
    });
  }
}

export default CreatePageService;
