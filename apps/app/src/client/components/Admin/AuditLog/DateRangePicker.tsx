import type { FC } from 'react';
import { forwardRef, useCallback } from 'react';
import DatePicker from 'react-datepicker';
import { useTranslation } from 'react-i18next';

import './DateRangePicker.vendor-styles.prebuilt';

type CustomInputProps = {
  value?: string;
  onChange?: () => void;
  onFocus?: () => void;
  withAddon: boolean;
};

const CustomInput = forwardRef<HTMLInputElement, CustomInputProps>(
  (props: CustomInputProps, ref) => {
    const { t } = useTranslation('admin');

    return (
      <div className="input-group admin-audit-log">
        {props.withAddon && (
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
          placeholder={t('audit_log_management.all_period')}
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
  // false where the caller draws its own calendar icon beside the input
  withAddon?: boolean;
};

export const DateRangePicker: FC<DateRangePickerProps> = (
  props: DateRangePickerProps,
) => {
  const { startDate, endDate, onChange, withAddon = true } = props;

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
    <div>
      <DatePicker
        selectsRange
        startDate={startDate}
        endDate={endDate}
        onChange={changeHandler}
        customInput={<CustomInput withAddon={withAddon} />}
      />
    </div>
  );
};
