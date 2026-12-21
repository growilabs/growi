import type { FC } from 'react';
import { forwardRef, useCallback } from 'react';
import DatePicker from 'react-datepicker';
import { useTranslation } from 'react-i18next';

import styles from './AuditLog.module.scss';

import './DateRangePicker.vendor-styles.prebuilt';

type CustomInputProps = {
  value?: string;
  onClick?: () => void;
};

const CustomInput = forwardRef<HTMLButtonElement, CustomInputProps>(
  (props: CustomInputProps, ref) => {
    const { t } = useTranslation('admin');
    const { value, onClick } = props;

    return (
      <button
        ref={ref}
        type="button"
        className={`dropdown-toggle ${styles['period-btn']}`}
        onClick={onClick}
      >
        <span className={styles['period-value']}>
          {value != null && value !== ''
            ? value
            : t('audit_log_management.all_period')}
        </span>
      </button>
    );
  },
);

CustomInput.displayName = 'CustomInput';

type DateRangePickerProps = {
  startDate: Date | null;
  endDate: Date | null;
  onChange: (dateList: Date[] | null[]) => void;
};

export const DateRangePicker: FC<DateRangePickerProps> = (
  props: DateRangePickerProps,
) => {
  const { startDate, endDate, onChange } = props;

  const changeHandler = useCallback(
    (dateList: Date[] | null[]) => {
      if (onChange != null) {
        const [start, end] = dateList;
        const isSameTime =
          start != null && end != null && start.getTime() === end.getTime();
        if (isSameTime) {
          onChange([null, null]);
        } else {
          onChange(dateList);
        }
      }
    },
    [onChange],
  );

  return (
    <DatePicker
      selectsRange
      startDate={startDate}
      endDate={endDate}
      onChange={changeHandler}
      customInput={<CustomInput />}
    />
  );
};
