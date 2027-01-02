import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { DateRangePicker } from './DateRangePicker';

const renderPicker = () => {
  const selected: { current: Array<Date | null> } = { current: [null, null] };

  const Picker = () => {
    const [[startDate, endDate], setDates] = useState<Array<Date | null>>([
      null,
      null,
    ]);
    selected.current = [startDate, endDate];
    return (
      <DateRangePicker
        startDate={startDate}
        endDate={endDate}
        onChange={setDates}
      />
    );
  };
  render(<Picker />);

  return { input: screen.getByRole('textbox'), selected };
};

describe('DateRangePicker', () => {
  it('selects the day typed into the input', async () => {
    const { input, selected } = renderPicker();

    await userEvent.type(input, '01/05/2026');

    expect(selected.current).toEqual([new Date(2026, 0, 5), null]);
  });

  it('keeps the day when one more digit is typed after the year', async () => {
    const { input, selected } = renderPicker();

    await userEvent.type(input, '01/05/20261');

    expect(selected.current).toEqual([new Date(2026, 0, 5), null]);
  });

  it('selects nothing when a day with a five-digit year is pasted', async () => {
    const { input, selected } = renderPicker();

    await userEvent.click(input);
    await userEvent.paste('01/05/20261');

    expect(selected.current).toEqual([null, null]);
  });
});
