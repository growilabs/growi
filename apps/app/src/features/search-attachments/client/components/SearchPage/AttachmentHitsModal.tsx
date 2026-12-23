import { type JSX, useCallback } from 'react';
import Link from 'next/link';
import { DevidedPagePath } from '@growi/core/dist/models';
import { pathUtils } from '@growi/core/dist/utils';
import { useAtom } from 'jotai';
import { useTranslation } from 'next-i18next';
import { Modal, ModalBody, ModalHeader } from 'reactstrap';

import { PagePathHierarchicalLink } from '~/components/Common/PagePathHierarchicalLink';
import { LinkedPagePath } from '~/models/linked-page-path';

import { ATTACHMENT_HITS_PER_PAGE } from '../../../interfaces/attachment-search';
import { useAttachmentHits } from '../../hooks/use-attachment-hits';
import type { AttachmentHitsContext } from '../../interfaces';
import {
  type AttachmentHitsModalState,
  attachmentHitsModalAtom,
} from '../../states/attachment-hits-modal';
import { attachmentMatchCountText } from '../../utils/attachment-match-count-text';
import { summarizeAttachmentHits } from '../../utils/summarize-attachment-hits';
import { AttachmentHitsPanel } from './AttachmentHitsPanel';

const { returnPathForURL } = pathUtils;

type AttachmentHitsModalProps = {
  readonly context: AttachmentHitsContext;
};

type ModalContentProps = AttachmentHitsModalProps & {
  readonly modal: AttachmentHitsModalState;
  readonly onClose: () => void;
};

// The hits hook needs a page id, so it runs only while the modal has a page.
const ModalContent = ({
  context,
  modal,
  onClose,
}: ModalContentProps): JSX.Element => {
  const { page, pinned } = modal;
  const { _id: pageId, path } = page.data;
  const { t } = useTranslation();
  const state = useAttachmentHits(context, pageId);

  const summary = summarizeAttachmentHits(
    state.status === 'loaded' ? state.hits : [],
    { perPageLimit: ATTACHMENT_HITS_PER_PAGE, pinned },
  );

  const heading =
    state.status === 'loaded'
      ? t('search_result.attachment_search.tab_title_with_count', {
          countText: attachmentMatchCountText(summary, t),
        })
      : t('search_result.attachment_search.tab_title');

  const dividedPath = new DevidedPagePath(path, false);

  return (
    <>
      <ModalHeader tag="h5" toggle={onClose}>
        {heading}
      </ModalHeader>
      <ModalBody>
        <div className="text-break mb-3">
          <div className="small">
            <PagePathHierarchicalLink
              linkedPagePath={new LinkedPagePath(dividedPath.former)}
            />
          </div>
          <Link
            href={returnPathForURL(path, pageId)}
            prefetch={false}
            className="h5 mb-0"
          >
            {new LinkedPagePath(dividedPath.latter).pathName}
          </Link>
        </div>
        <AttachmentHitsPanel state={state} pinned={pinned} />
      </ModalBody>
    </>
  );
};

export const AttachmentHitsModal = ({
  context,
}: AttachmentHitsModalProps): JSX.Element => {
  const [modal, setModal] = useAtom(attachmentHitsModalAtom);
  const close = useCallback(() => setModal(null), [setModal]);

  return (
    <Modal isOpen={modal != null} toggle={close} size="lg" scrollable>
      {modal != null && (
        <ModalContent context={context} modal={modal} onClose={close} />
      )}
    </Modal>
  );
};
