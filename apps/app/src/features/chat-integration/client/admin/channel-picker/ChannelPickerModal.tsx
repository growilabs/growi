import { type JSX, useCallback, useId, useState } from 'react';
import { useTranslation } from 'next-i18next';
import { Modal, ModalBody, ModalFooter, ModalHeader } from 'reactstrap';

import { buildPickerRows, type PickerChannel } from './channel-picker-rows';
import { useDescribeChannel } from './use-describe-channel';

export interface ChannelPickerModalProps {
  readonly isOpen: boolean;
  readonly title: string;
  readonly channels: readonly PickerChannel[];
  readonly selectedIds: readonly string[];
  readonly onConfirm: (selectedIds: readonly string[]) => void;
  readonly onCancel: () => void;
}

/** Generic checkbox list with a filter; the selection is a draft until "Decide". */
export const ChannelPickerModal = ({
  isOpen,
  title,
  channels,
  selectedIds,
  onConfirm,
  onCancel,
}: ChannelPickerModalProps): JSX.Element => {
  const { t } = useTranslation('admin');
  const describeChannel = useDescribeChannel();
  const filterId = useId();

  const [draft, setDraft] = useState<readonly string[]>(selectedIds);
  const [filter, setFilter] = useState('');
  const [wasOpen, setWasOpen] = useState(isOpen);

  // Rebuild the draft on every open (state adjustment during render, so the
  // stale draft is never painted).
  if (isOpen !== wasOpen) {
    setWasOpen(isOpen);
    if (isOpen) {
      setDraft(selectedIds);
      setFilter('');
    }
  }

  const toggle = useCallback((channelId: string) => {
    setDraft((prev) =>
      prev.includes(channelId)
        ? prev.filter((id) => id !== channelId)
        : [...prev, channelId],
    );
  }, []);

  const handleConfirm = useCallback(() => onConfirm(draft), [onConfirm, draft]);

  // Rows come from the opening selection plus the draft so that an unchecked
  // `missing` row stays on screen (unchecked) instead of vanishing; whether a
  // row is checked is read from the draft alone.
  const draftSet = new Set(draft);
  const rows = buildPickerRows(
    channels,
    [...new Set([...selectedIds, ...draft])],
    filter,
  );

  return (
    <Modal isOpen={isOpen} toggle={onCancel} scrollable>
      <ModalHeader toggle={onCancel}>{title}</ModalHeader>
      <ModalBody>
        <label className="form-label" htmlFor={filterId}>
          {t('chat_integration.channel_picker.filter_label')}
        </label>
        <input
          id={filterId}
          type="text"
          className="form-control mb-2"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <p className="text-muted small mb-2" aria-live="polite">
          {t('chat_integration.channel_picker.selected_count', {
            count: draft.length,
          })}
        </p>
        <ul className="list-group">
          {rows.map((row) => {
            const channelId =
              row.kind === 'missing' ? row.channelId : row.channel.channelId;
            return (
              <li key={channelId} className="list-group-item">
                <label className="form-check mb-0">
                  <input
                    type="checkbox"
                    className="form-check-input"
                    checked={draftSet.has(channelId)}
                    onChange={() => toggle(channelId)}
                  />
                  <span className="form-check-label">
                    {row.kind === 'missing' ? (
                      <>
                        {channelId}{' '}
                        <span className="badge text-bg-warning">
                          {t('chat_integration.channel.not_in_list_mark')}
                        </span>
                      </>
                    ) : (
                      describeChannel(row.channel)
                    )}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </ModalBody>
      <ModalFooter>
        <button
          type="button"
          className="btn btn-outline-secondary"
          onClick={onCancel}
        >
          {t('chat_integration.channel_picker.cancel')}
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={handleConfirm}
        >
          {t('chat_integration.channel_picker.confirm')}
        </button>
      </ModalFooter>
    </Modal>
  );
};
