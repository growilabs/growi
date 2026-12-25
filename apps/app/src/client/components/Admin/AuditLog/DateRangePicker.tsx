import type { FC } from 'react';
import { forwardRef, useCallback } from 'react';
import { addDays } from 'date-fns/addDays';
import { format } from 'date-fns/format';
import DatePicker from 'react-datepicker';
import { useTranslation } from 'react-i18next';

import './DateRangePicker.vendor-styles.prebuilt';

type CustomInputProps = {
  value?: string;
  onChange?: () => void;
  onFocus?: () => void;
  isToolbar: boolean;
};

const defaultPlaceholder = (): string => {
  const dateFormat = 'MM/dd/yyyy';
  const date = new Date();
  return `${format(date, dateFormat)} - ${format(addDays(date, 1), dateFormat)}`;
};

const CustomInput = forwardRef<HTMLInputElement, CustomInputProps>(
  (props: CustomInputProps, ref) => {
    const { t } = useTranslation('admin');

    const placeholder = props.isToolbar
      ? t('audit_log_management.all_period')
      : defaultPlaceholder();

    return (
      <div className="input-group admin-audit-log">
        {!props.isToolbar && (
          <span className="input-group-text">
            <span className="material-symbols-outlined me-1">
              calendar_month
            </span>
          </span>
        )}
        <input
          ref={ref}
          type="text"
          value={props?.value}
          onFocus={props?.onFocus}
          onChange={props?.onChange}
          placeholder={placeholder}
          className="form-control date-range-picker"
          aria-describedby="basic-addon1"
        />
      </div>
    );
  },
);

CustomInput.displayName = 'CustomInput';

type DateRangePickerProps = {
  startDate: Date | null;
  endDate: Date | null;
  onChange: (dateList: Date[] | null[]) => void;
  // 'toolbar' is the audit log list's look: the caller draws its own calendar
  // icon and spacing, and the empty input reads as "all periods".
  variant?: 'toolbar';
};

export const DateRangePicker: FC<DateRangePickerProps> = (
  props: DateRangePickerProps,
) => {
  const { startDate, endDate, onChange, variant } = props;
  const isToolbar = variant === 'toolbar';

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
    <div className={isToolbar ? undefined : 'me-2'}>
      <DatePicker
        selectsRange
        startDate={startDate}
        endDate={endDate}
        onChange={changeHandler}
        customInput={<CustomInput isToolbar={isToolbar} />}
      />
    </div>
  );
};
