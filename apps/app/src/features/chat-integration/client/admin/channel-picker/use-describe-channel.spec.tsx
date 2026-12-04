import { renderHook } from '@testing-library/react';

import type { PickerChannel } from './channel-picker-rows';
import { useDescribeChannel } from './use-describe-channel';

const translate = vi.fn((key: string) => key);

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: translate }),
}));

const PRIVATE_MARK_KEY = 'chat_integration.channel.private_mark';

const channel = (overrides: Partial<PickerChannel> = {}): PickerChannel => ({
  channelId: 'C0123ABCDEF',
  channelName: 'general',
  isPrivate: false,
  ...overrides,
});

const renderDescribe = () =>
  renderHook(() => useDescribeChannel()).result.current;

describe('useDescribeChannel', () => {
  beforeEach(() => {
    translate.mockClear();
  });

  it('shows a public channel as "#name (id)" with no private mark', () => {
    expect(renderDescribe()(channel())).toBe('#general (C0123ABCDEF)');
    expect(translate).not.toHaveBeenCalledWith(PRIVATE_MARK_KEY);
  });

  it('appends the private mark after "#name (id)" for a private channel', () => {
    expect(renderDescribe()(channel({ isPrivate: true }))).toBe(
      `#general (C0123ABCDEF) ${PRIVATE_MARK_KEY}`,
    );
  });

  it('never translates the name or the id', () => {
    renderDescribe()(
      channel({
        channelId: 'G999',
        channelName: 'secret-team',
        isPrivate: true,
      }),
    );
    const translatedKeys = translate.mock.calls.map(([key]) => key);
    expect(translatedKeys).toEqual([PRIVATE_MARK_KEY]);
  });
});
