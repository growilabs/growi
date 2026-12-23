import { useState } from 'react';
import { useTranslation } from 'next-i18next';

import {
  AttachmentRebuildOption,
  useAttachmentRebuild,
  useSWRxAttachmentSearchConfig,
} from '~/features/search-attachments/client';
import { SocketEventName } from '~/interfaces/websocket';

import { useIndexManagement } from '../hooks/useIndexManagement';
import { IndexManagementSection } from './IndexManagementSection';

export const PAGE_INDEX_REBUILD_SECTION_ID = 'page-index-rebuild';

const ElasticsearchManagement = (): JSX.Element => {
  const { t } = useTranslation('admin');

  const { data: attachmentSearchConfig } = useSWRxAttachmentSearchConfig();
  const isAttachmentSearchEnabled =
    attachmentSearchConfig?.isAttachmentFullTextSearchEnabled === true;
  // Both rebuild hooks stay mounted whatever the choice: the attachment one
  // must see progress of a rebuild started elsewhere.
  const attachmentRebuild = useAttachmentRebuild();
  const [includeAttachments, setIncludeAttachments] = useState(true);

  const {
    isInitialized,
    isConnected,
    isConfigured,
    isReconnectingProcessing,
    isNormalizingProcessing,
    isRebuildingProcessing,
    isRebuildingCompleted,
    isNormalized,
    indicesData,
    aliasesData,
    rebuildTotal,
    rebuildCurrent,
    isErrorOccuredOnSearchService,
    isReconnectBtnEnabled,
    isNormalizeEnabled,
    isRebuildEnabled,
    reconnect,
    normalizeIndices,
    rebuildIndices,
  } = useIndexManagement({
    statusEndpoint: '/search/indices',
    progressSocketEvent: SocketEventName.AddPageProgress,
    finishSocketEvent: SocketEventName.FinishAddPage,
    failedSocketEvent: SocketEventName.RebuildingFailed,
    normalizationTimeoutMessage: t(
      'page_data_index_management.rebuild_normalization_timeout',
    ),
  });

  const isRebuildButtonEnabled =
    isRebuildEnabled && !attachmentRebuild.isRunning;

  const requestRebuild = () => {
    // The option is hidden while the feature is disabled, so its default must not apply then
    if (isAttachmentSearchEnabled && includeAttachments) {
      return attachmentRebuild.start(
        t('attachment_full_text_search.rebuild.requested'),
      );
    }
    return rebuildIndices(t('page_data_index_management.rebuild_requested'));
  };

  return (
    <IndexManagementSection
      statusTable={{
        isInitialized,
        isErrorOccuredOnSearchService,
        isConnected,
        isConfigured,
        isNormalized,
        indicesData,
        aliasesData,
      }}
      reconnect={{
        label: t('page_data_index_management.reconnect'),
        isEnabled: isReconnectBtnEnabled,
        isProcessing: isReconnectingProcessing,
        onRequested: reconnect,
      }}
      normalize={{
        label: t('page_data_index_management.normalize'),
        buttonLabel: t('page_data_index_management.normalize_button'),
        description: t('page_data_index_management.normalize_description'),
        isEnabled: isNormalizeEnabled,
        isProcessing: isNormalizingProcessing,
        onRequested: () =>
          normalizeIndices(t('page_data_index_management.normalize_success')),
      }}
      rebuild={{
        id: PAGE_INDEX_REBUILD_SECTION_ID,
        label: t('page_data_index_management.rebuild'),
        buttonLabel: t('page_data_index_management.rebuild_button'),
        descriptionLines: [
          t('page_data_index_management.rebuild_description_1'),
          t('page_data_index_management.rebuild_description_2'),
        ],
        progressHeaderProcessing: t(
          'page_data_index_management.rebuild_progress_processing',
        ),
        progressHeaderCompleted: t(
          'page_data_index_management.rebuild_progress_completed',
        ),
        isEnabled: isRebuildButtonEnabled,
        isProcessing: isRebuildingProcessing,
        isCompleted: isRebuildingCompleted,
        currentCount: rebuildCurrent,
        totalCount: rebuildTotal,
        onRequested: requestRebuild,
      }}
      extraContent={
        isAttachmentSearchEnabled && (
          <AttachmentRebuildOption
            includeAttachments={includeAttachments}
            onChange={setIncludeAttachments}
            disabled={!isRebuildButtonEnabled}
            state={attachmentRebuild.state}
          />
        )
      }
    />
  );
};

ElasticsearchManagement.propTypes = {};

export default ElasticsearchManagement;
