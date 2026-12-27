import type { EditorView } from '@codemirror/view';
import type { TFunction } from 'i18next';

import { toggleMarkdownSymbol } from '../markdown-utils/index.js';
import type { BubbleOperation } from './selection-bubble-operations.js';

import styles from './selection-bubble.module.scss';

const createButton = (
  view: EditorView,
  t: TFunction,
  operation: BubbleOperation,
): HTMLButtonElement => {
  const label = t(operation.labelKey);

  const icon = document.createElement('span');
  icon.className = 'material-symbols-outlined fs-6';
  icon.textContent = operation.icon;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = `btn btn-sm ${styles['selection-bubble-button']}`;
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(icon);
  button.addEventListener('click', () => {
    toggleMarkdownSymbol(view, operation.prefix, operation.suffix);
  });
  return button;
};

export const createBubbleDom = (
  view: EditorView,
  t: TFunction,
  operations: readonly BubbleOperation[],
): HTMLElement => {
  const root = document.createElement('div');
  root.className = `btn-group shadow-sm ${styles['selection-bubble']}`;
  // Keep the editor focus and selection when a button is pressed.
  root.addEventListener('mousedown', (event) => {
    event.preventDefault();
  });
  root.append(...operations.map((op) => createButton(view, t, op)));
  return root;
};
