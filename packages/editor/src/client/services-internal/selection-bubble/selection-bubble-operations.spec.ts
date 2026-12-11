import { BUBBLE_OPERATIONS } from './selection-bubble-operations.js';

describe('BUBBLE_OPERATIONS', () => {
  it('declares the four operations in display order', () => {
    expect(BUBBLE_OPERATIONS.map((op) => op.id)).toEqual([
      'bold',
      'italic',
      'strikethrough',
      'code',
    ]);
  });

  it('uses the same icons and i18n label keys as the toolbar', () => {
    expect(
      BUBBLE_OPERATIONS.map(({ id, icon, labelKey }) => ({
        id,
        icon,
        labelKey,
      })),
    ).toEqual([
      { id: 'bold', icon: 'format_bold', labelKey: 'toolbar.bold' },
      { id: 'italic', icon: 'format_italic', labelKey: 'toolbar.italic' },
      {
        id: 'strikethrough',
        icon: 'format_strikethrough',
        labelKey: 'toolbar.strikethrough',
      },
      { id: 'code', icon: 'code', labelKey: 'toolbar.code' },
    ]);
  });

  it('wraps with the same markdown symbols as the keyboard shortcuts', () => {
    const symbols = Object.fromEntries(
      BUBBLE_OPERATIONS.map((op) => [op.id, [op.prefix, op.suffix]]),
    );

    expect(symbols).toEqual({
      bold: ['**', '**'],
      italic: ['*', '*'],
      strikethrough: ['~~', '~~'],
      code: ['`', '`'],
    });
  });
});
