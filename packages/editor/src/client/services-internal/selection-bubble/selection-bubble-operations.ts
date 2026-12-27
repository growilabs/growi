export type BubbleOperationId = 'bold' | 'italic' | 'strikethrough' | 'code';

export interface BubbleOperation {
  readonly id: BubbleOperationId;
  readonly labelKey: `toolbar.${string}`;
  readonly icon: string;
  readonly prefix: string;
  readonly suffix: string;
}

export const BUBBLE_OPERATIONS: readonly BubbleOperation[] = [
  {
    id: 'bold',
    labelKey: 'toolbar.bold',
    icon: 'format_bold',
    prefix: '**',
    suffix: '**',
  },
  {
    id: 'italic',
    labelKey: 'toolbar.italic',
    icon: 'format_italic',
    prefix: '*',
    suffix: '*',
  },
  {
    // '~~' matches the Mod+Shift+X shortcut; the toolbar uses '~'.
    id: 'strikethrough',
    labelKey: 'toolbar.strikethrough',
    icon: 'format_strikethrough',
    prefix: '~~',
    suffix: '~~',
  },
  {
    id: 'code',
    labelKey: 'toolbar.code',
    icon: 'code',
    prefix: '`',
    suffix: '`',
  },
];
