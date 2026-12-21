import { useCallback, useState } from 'react';
import { LoadingSpinner } from '@growi/ui/dist/components';
import { useAtomValue } from 'jotai';
import { useTranslation } from 'react-i18next';
import { Modal, ModalBody, ModalFooter, ModalHeader } from 'reactstrap';

import type { IAuditLogBulkExportRequestFilters } from '~/features/audit-log-bulk-export/interfaces/audit-log-bulk-export';
import type { SupportedActionType } from '~/interfaces/activity';
import { auditLogAvailableActionsAtom } from '~/states/server-configurations';

import { AuditLogUsernameTypeahead } from './AuditLogUsernameTypeahead';
import { DateRangePicker } from './DateRangePicker';
import { DuplicateExportConfirmModal } from './DuplicateExportConfirmModal';
import { SelectActionDropdown } from './SelectActionDropdown';
import { useAuditLogExport } from './useAuditLogExport';

import styles from './AuditLog.module.scss';

type Props = {
  isOpen: boolean;
  onClose: () => void;
  initialStartDate?: Date | null;
  initialEndDate?: Date | null;
  initialSelectedUsernames?: string[];
  initialSelectedEndpoints?: string[];
  initialActionMap?: Map<SupportedActionType, boolean>;
};

const AuditLogExportModalSubstance = ({
  onClose,
  initialStartDate,
  initialEndDate,
  initialSelectedUsernames,
  initialSelectedEndpoints,
  initialActionMap,
}: Omit<Props, 'isOpen'>): JSX.Element => {
  const { t } = useTranslation('admin');

  const auditLogAvailableActionsData = useAtomValue(
    auditLogAvailableActionsAtom,
  );

  const [startDate, setStartDate] = useState<Date | null>(
    initialStartDate ?? null,
  );
  const [endDate, setEndDate] = useState<Date | null>(initialEndDate ?? null);
  const [selectedUsernames, setSelectedUsernames] = useState<string[]>(
    initialSelectedUsernames ?? [],
  );
  const [selectedEndpoints, setSelectedEndpoints] = useState<string[]>(
    initialSelectedEndpoints ?? [],
  );
  const [actionMap, setActionMap] = useState(() =>
    initialActionMap != null
      ? new Map(initialActionMap)
      : new Map<SupportedActionType, boolean>(
          auditLogAvailableActionsData?.map((action) => [action, true]) ?? [],
        ),
  );

  const datePickerChangedHandler = useCallback((dateList: Date[] | null[]) => {
    setStartDate(dateList[0]);
    setEndDate(dateList[1]);
  }, []);

  const actionCheckboxChangedHandler = useCallback(
    (action: SupportedActionType) => {
      setActionMap((prev) => {
        const next = new Map(prev);
        next.set(action, !next.get(action));
        return next;
      });
    },
    [],
  );

  const multipleActionCheckboxChangedHandler = useCallback(
    (actions: SupportedActionType[], isChecked: boolean) => {
      setActionMap((prev) => {
        const next = new Map(prev);
        actions.forEach((action) => {
          next.set(action, isChecked);
        });
        return next;
      });
    },
    [],
  );

  const setUsernamesHandler = useCallback((usernames: string[]) => {
    setSelectedUsernames(usernames);
  }, []);

  const removeEndpointHandler = useCallback((endpoint: string) => {
    setSelectedEndpoints((prev) => prev.filter((e) => e !== endpoint));
  }, []);

  const buildFilters = useCallback(() => {
    const selectedActionList = Array.from(actionMap.entries())
      .filter((v) => v[1])
      .map((v) => v[0]);

    const filters: IAuditLogBulkExportRequestFilters = {};

    if (selectedUsernames.length > 0) {
      filters.usernames = selectedUsernames;
    }
    if (selectedEndpoints.length > 0) {
      filters.endpoints = selectedEndpoints;
    }
    if (selectedActionList.length > 0) {
      filters.actions = selectedActionList;
    }
    if (startDate != null) {
      filters.dateFrom = startDate;
    }
    if (endDate != null) {
      const endOfDay = new Date(endDate);
      endOfDay.setHours(23, 59, 59, 999);
      filters.dateTo = endOfDay;
    }

    return filters;
  }, [actionMap, selectedUsernames, selectedEndpoints, startDate, endDate]);

  const {
    isExporting,
    isDuplicateConfirmOpen,
    exportHandler,
    restartExportHandler,
    closeDuplicateConfirm,
  } = useAuditLogExport(buildFilters, onClose);

  return (
    <>
      <ModalHeader tag="h4" toggle={onClose}>
        {t('audit_log_management.export_audit_log')}
      </ModalHeader>

      <ModalBody>
        <div className={styles.field}>
          <div className={styles['field-label']}>
            {t('audit_log_management.username')}
          </div>
          <div className={styles['search-input']}>
            <span
              className={`material-symbols-outlined ${styles['bare-icon']}`}
              aria-hidden="true"
            >
              search
            </span>
            <AuditLogUsernameTypeahead
              onChange={setUsernamesHandler}
              initialUsernames={initialSelectedUsernames}
            />
          </div>
        </div>

        {selectedEndpoints.length > 0 && (
          <div className={styles.field}>
            <div className={styles['field-label']}>
              {t('audit_log_management.export_endpoints.label')}
            </div>
            <div className="d-flex flex-wrap gap-2">
              {selectedEndpoints.map((endpoint) => (
                <span
                  key={endpoint}
                  className="badge bg-secondary d-inline-flex align-items-center"
                >
                  {endpoint}
                  <button
                    type="button"
                    className="btn-close btn-close-white ms-2"
                    aria-label={t(
                      'audit_log_management.export_endpoints.remove',
                    )}
                    onClick={() => removeEndpointHandler(endpoint)}
                  />
                </span>
              ))}
            </div>
          </div>
        )}

        <div className={styles.field}>
          <div className={styles['field-label']}>
            {t('audit_log_management.date')}
          </div>
          <div className="d-flex">
            <span className={styles['period-addon']} aria-hidden="true">
              <span
                className={`material-symbols-outlined ${styles['bare-icon']}`}
              >
                calendar_month
              </span>
            </span>
            <DateRangePicker
              startDate={startDate}
              endDate={endDate}
              onChange={datePickerChangedHandler}
            />
          </div>
        </div>

        <div className={styles.field}>
          <div className={styles['field-label']}>
            {t('audit_log_management.action')}
          </div>
          <SelectActionDropdown
            actionMap={actionMap}
            availableActions={auditLogAvailableActionsData || []}
            onChangeAction={actionCheckboxChangedHandler}
            onChangeMultipleAction={multipleActionCheckboxChangedHandler}
          />
        </div>
      </ModalBody>

      <ModalFooter>
        <button
          type="button"
          className={`btn ${styles['footer-btn']} ${styles['cancel-btn']}`}
          onClick={onClose}
        >
          {t('export_management.cancel')}
        </button>
        <button
          type="button"
          className={`btn btn-primary ${styles['footer-btn']}`}
          onClick={exportHandler}
          disabled={isExporting}
        >
          {isExporting ? (
            <LoadingSpinner />
          ) : (
            <span className="material-symbols-outlined">download</span>
          )}
          {t('audit_log_management.export')}
        </button>
      </ModalFooter>

      <DuplicateExportConfirmModal
        isOpen={isDuplicateConfirmOpen}
        onClose={closeDuplicateConfirm}
        onRestart={restartExportHandler}
      />
    </>
  );
};

export const AuditLogExportModal = ({
  isOpen,
  onClose,
  initialStartDate,
  initialEndDate,
  initialSelectedUsernames,
  initialSelectedEndpoints,
  initialActionMap,
}: Props): JSX.Element => {
  return (
    <Modal isOpen={isOpen} toggle={onClose} className={styles['export-modal']}>
      {isOpen && (
        <AuditLogExportModalSubstance
          onClose={onClose}
          initialStartDate={initialStartDate}
          initialEndDate={initialEndDate}
          initialSelectedUsernames={initialSelectedUsernames}
          initialSelectedEndpoints={initialSelectedEndpoints}
          initialActionMap={initialActionMap}
        />
      )}
    </Modal>
  );
};
