import type React from 'react';
import type { FC } from 'react';
import { useCallback, useRef, useState } from 'react';
import { LoadingSpinner } from '@growi/ui/dist/components';
import { format } from 'date-fns/format';
import { useAtomValue } from 'jotai';
import { useTranslation } from 'react-i18next';

import type { IClearable } from '~/client/interfaces/clearable';
import { toastError } from '~/client/util/toastr';
import type { SupportedActionType } from '~/interfaces/activity';
import { useGrowiAppIdForGrowiCloud, useGrowiCloudUri } from '~/states/global';
import {
  auditLogAvailableActionsAtom,
  auditLogEnabledAtom,
} from '~/states/server-configurations';
import { useSWRxActivity } from '~/stores/activity';

import PaginationWrapper from '../PaginationWrapper';
import { ActivityTable } from './AuditLog/ActivityTable';
import styles from './AuditLog/AuditLog.module.scss';
import { AuditLogDisableMode } from './AuditLog/AuditLogDisableMode';
import { AuditLogExportModal } from './AuditLog/AuditLogExportModal';
import type { AuditLogSearchSelection } from './AuditLog/AuditLogSearchTypeahead';
import { AuditLogSearchTypeahead } from './AuditLog/AuditLogSearchTypeahead';
import { AuditLogSettings } from './AuditLog/AuditLogSettings';
import { buildActivitySearchFilter } from './AuditLog/build-search-filter';
import { DateRangePicker } from './AuditLog/DateRangePicker';
import { SelectActionDropdown } from './AuditLog/SelectActionDropdown';

const formatDate = (date: Date | null) => {
  if (date == null) {
    return '';
  }
  return format(new Date(date), 'yyyy-MM-dd');
};

const PAGING_LIMIT = 10;

export const AuditLogManagement: FC = () => {
  const { t } = useTranslation('admin');

  const growiCloudUri = useGrowiCloudUri();
  const growiAppIdForGrowiCloud = useGrowiAppIdForGrowiCloud();

  const isCloud = growiCloudUri != null && growiAppIdForGrowiCloud != null;

  const typeaheadRef = useRef<IClearable>(null);

  const auditLogAvailableActionsData = useAtomValue(
    auditLogAvailableActionsAtom,
  );

  /*
   * State
   */
  const [isSettingPage, setIsSettingPage] = useState<boolean>(false);
  const [activePageNumber, setActivePageNumber] = useState<number>(1);
  const [jumpPageNumber, setJumpPageNumber] = useState<number>(1);
  const offset = (activePageNumber - 1) * PAGING_LIMIT;
  const [startDate, setStartDate] = useState<Date | null>(null);
  const [endDate, setEndDate] = useState<Date | null>(null);
  const [selectedUsernames, setSelectedUsernames] = useState<string[]>([]);
  const [selectedEndpoints, setSelectedEndpoints] = useState<string[]>([]);
  const [actionMap, setActionMap] = useState(
    new Map<SupportedActionType, boolean>(
      auditLogAvailableActionsData != null
        ? auditLogAvailableActionsData.map((action) => [action, true])
        : [],
    ),
  );

  /*
   * Fetch
   */
  const selectedDate = {
    startDate: formatDate(startDate),
    endDate: formatDate(endDate),
  };
  const selectedActionList = Array.from(actionMap.entries())
    .filter((v) => v[1])
    .map((v) => v[0]);
  const searchFilter = buildActivitySearchFilter({
    selectedActions: selectedActionList,
    availableActions: auditLogAvailableActionsData ?? [],
    dates: selectedDate,
    usernames: selectedUsernames,
    endpoints: selectedEndpoints,
  });

  const {
    data: activityData,
    mutate: mutateActivity,
    error,
  } = useSWRxActivity(PAGING_LIMIT, offset, searchFilter);
  const activityList = activityData?.docs != null ? activityData.docs : [];
  const totalActivityNum =
    activityData?.totalDocs != null ? activityData.totalDocs : 0;
  const totalPagingPages =
    activityData?.totalPages != null ? activityData.totalPages : 0;
  const isLoading = activityData === undefined && error == null;

  if (error != null) {
    toastError('Failed to get Audit Log');
  }

  const auditLogEnabled = useAtomValue(auditLogEnabledAtom);

  /*
   * Functions
   */
  const setActivePageHandler = useCallback((selectedPageNum: number) => {
    setActivePageNumber(selectedPageNum);
  }, []);

  const datePickerChangedHandler = useCallback((dateList: Date[] | null[]) => {
    setActivePageNumber(1);
    setStartDate(dateList[0]);
    setEndDate(dateList[1]);
  }, []);

  const actionCheckboxChangedHandler = useCallback(
    (action: SupportedActionType) => {
      setActivePageNumber(1);
      actionMap.set(action, !actionMap.get(action));
      setActionMap(new Map(actionMap.entries()));
    },
    [actionMap],
  );

  const multipleActionCheckboxChangedHandler = useCallback(
    (actions: SupportedActionType[], isChecked) => {
      setActivePageNumber(1);
      actions.forEach((action) => {
        actionMap.set(action, isChecked);
      });
      setActionMap(new Map(actionMap.entries()));
    },
    [actionMap],
  );

  const searchSelectionChangedHandler = useCallback(
    (selection: AuditLogSearchSelection) => {
      setActivePageNumber(1);
      setSelectedUsernames(selection.usernames);
      setSelectedEndpoints(selection.endpoints);
    },
    [],
  );

  const clearButtonPushedHandler = useCallback(() => {
    setActivePageNumber(1);
    setStartDate(null);
    setEndDate(null);
    setSelectedUsernames([]);
    setSelectedEndpoints([]);
    typeaheadRef.current?.clear();

    if (auditLogAvailableActionsData != null) {
      setActionMap(
        new Map<SupportedActionType, boolean>(
          auditLogAvailableActionsData.map((action) => [action, true]),
        ),
      );
    }
  }, [auditLogAvailableActionsData]);

  const reloadButtonPushedHandler = useCallback(() => {
    setActivePageNumber(1);
    mutateActivity();
  }, [mutateActivity]);

  const jumpPageInputChangeHandler = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const inputNumber = Number(e.target.value);
      const isNan = Number.isNaN(inputNumber);

      if (!isNan) {
        const jumpPageNumber =
          inputNumber > totalPagingPages
            ? totalPagingPages
            : inputNumber <= 0
              ? activePageNumber
              : inputNumber;
        setJumpPageNumber(jumpPageNumber);
      } else {
        setJumpPageNumber(activePageNumber);
      }
    },
    [totalPagingPages, activePageNumber],
  );

  const jumpPageInputKeyDownHandler = useCallback(
    (e) => {
      if (e.key === 'Enter') {
        setActivePageNumber(jumpPageNumber);
      }
    },
    [jumpPageNumber],
  );

  const jumpPageButtonPushedHandler = useCallback(() => {
    setActivePageNumber(jumpPageNumber);
  }, [jumpPageNumber]);

  const [isExportModalOpen, setIsExportModalOpen] = useState<boolean>(false);

  const startIndex = activityList.length === 0 ? 0 : offset + 1;
  const endIndex = activityList.length === 0 ? 0 : offset + activityList.length;

  if (!auditLogEnabled) {
    return <AuditLogDisableMode />;
  }

  return (
    <div data-testid="admin-auditlog" className={styles['audit-log']}>
      {isSettingPage && (
        <button
          type="button"
          className="btn btn-outline-secondary mb-4"
          onClick={() => setIsSettingPage(false)}
        >
          <span className="material-symbols-outlined">arrow_left_alt</span>
          {t('admin:audit_log_management.return')}
        </button>
      )}

      {isCloud && (
        <a
          href={`${growiCloudUri}/my/apps/${growiAppIdForGrowiCloud}`}
          className={`btn btn-outline-secondary mb-4 ${isSettingPage ? 'ms-2' : ''}`}
        >
          <span className="material-symbols-outlined me-1">share</span>
          {t('cloud_setting_management.to_cloud_settings')}
        </a>
      )}

      {isSettingPage ? (
        <>
          <h2 className="admin-setting-header mb-3">
            {t('audit_log_management.audit_log_settings')}
          </h2>
          <AuditLogSettings />
        </>
      ) : (
        <>
          <div className={styles['title-row']}>
            <h2 className="admin-setting-header mb-0">
              {t('audit_log_management.audit_log')}
            </h2>
            <button
              type="button"
              className={`btn btn-sm grw-btn-reload ${styles['icon-btn']}`}
              onClick={reloadButtonPushedHandler}
            >
              <span className="material-symbols-outlined">refresh</span>
            </button>
            <button
              type="button"
              className={`btn btn-sm ${styles['icon-btn']}`}
              onClick={() => setIsSettingPage(true)}
              aria-label={t('admin:audit_log_management.settings')}
              title={t('admin:audit_log_management.settings')}
            >
              <span className="material-symbols-outlined">settings</span>
            </button>
            <button
              type="button"
              className={`btn btn-sm ${styles['icon-btn']}`}
              onClick={() => setIsExportModalOpen(true)}
              aria-label={t('admin:audit_log_management.export')}
              title={t('admin:audit_log_management.export')}
            >
              <span className="material-symbols-outlined">download</span>
            </button>
          </div>

          <div className={styles.toolbar}>
            <div
              className={`${styles['toolbar-group']} ${styles['search-group']}`}
            >
              <span
                className={`material-symbols-outlined ${styles['bare-icon']}`}
                aria-hidden="true"
              >
                search
              </span>
              <AuditLogSearchTypeahead
                ref={typeaheadRef}
                onChange={searchSelectionChangedHandler}
              />
            </div>

            <div
              className={`${styles['toolbar-group']} ${styles['period-group']}`}
            >
              <span
                className={`material-symbols-outlined ${styles['bare-icon']}`}
                aria-hidden="true"
              >
                calendar_month
              </span>
              <DateRangePicker
                startDate={startDate}
                endDate={endDate}
                onChange={datePickerChangedHandler}
                variant="toolbar"
              />
            </div>

            <SelectActionDropdown
              actionMap={actionMap}
              availableActions={auditLogAvailableActionsData || []}
              onChangeAction={actionCheckboxChangedHandler}
              onChangeMultipleAction={multipleActionCheckboxChangedHandler}
              variant="toolbar"
            />

            <button
              type="button"
              className={`btn ${styles['outline-btn']}`}
              onClick={clearButtonPushedHandler}
            >
              {t('admin:audit_log_management.reset')}
            </button>
          </div>

          <p className="ms-2">
            <strong>{startIndex}</strong> - <strong>{endIndex}</strong> of{' '}
            <strong>{totalActivityNum}</strong>
          </p>

          {isLoading ? (
            <div className="text-muted text-center mb-5">
              <LoadingSpinner className="me-1 fs-3" />
            </div>
          ) : (
            <ActivityTable activityList={activityList} />
          )}

          <div className={styles['pagination-row']}>
            <PaginationWrapper
              activePage={activePageNumber}
              changePage={setActivePageHandler}
              totalItemsCount={totalActivityNum}
              pagingLimit={PAGING_LIMIT}
              align="center"
              size="sm"
            />

            <div className="admin-audit-log d-flex align-items-center gap-3">
              <label
                htmlFor="jumpPageInput"
                className="form-label mb-0 text-secondary"
              >
                Jump To Page
              </label>
              <input
                id="jumpPageInput"
                type="text"
                className={styles['jump-input']}
                onChange={jumpPageInputChangeHandler}
                onKeyDown={jumpPageInputKeyDownHandler}
              />
              <button
                className="btn btn-sm"
                type="button"
                onClick={jumpPageButtonPushedHandler}
              >
                <b>Go</b>
              </button>
            </div>
          </div>

          <AuditLogExportModal
            isOpen={isExportModalOpen}
            onClose={() => setIsExportModalOpen(false)}
            initialStartDate={startDate}
            initialEndDate={endDate}
            initialSelectedUsernames={selectedUsernames}
            initialSelectedEndpoints={selectedEndpoints}
            initialActionMap={actionMap}
          />
        </>
      )}
    </div>
  );
};
