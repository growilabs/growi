import { type JSX, useCallback } from 'react';
import { useAtom } from 'jotai';
import { useTranslation } from 'next-i18next';
import { Modal, ModalBody, ModalHeader } from 'reactstrap';

import { ATTACHMENT_HITS_PER_PAGE } from '../../../interfaces/attachment-search';
import { useAttachmentHits } from '../../hooks/use-attachment-hits';
import type { AttachmentHitsContext } from '../../interfaces';
import {
  type AttachmentHitsModalState,
  attachmentHitsModalAtom,
} from '../../states/attachment-hits-modal';
import { attachmentMatchCountText } from '../../utils/attachment-match-count-text';
import { summarizeAttachmentHits } from '../../utils/summarize-attachment-hits';
import { AttachedPageLink } from './AttachedPageLink';
import { AttachmentHitsPanel } from './AttachmentHitsPanel';
import { AttachmentMatchCountBadge } from './AttachmentMatchCountBadge';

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

  return (
    <>
      <ModalHeader tag="h5" toggle={onClose}>
        {t('search_result.attachment_search.tab_title')}
        {state.status === 'loaded' && (
          <AttachmentMatchCountBadge
            countText={attachmentMatchCountText(summary, t)}
          />
        )}
      </ModalHeader>
      <ModalBody>
        <div className="text-break mb-3">
          <AttachedPageLink
            path={path}
            pageId={pageId}
            formerWrapperClassName="small"
            latterClassName="h5 mb-0"
          />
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
