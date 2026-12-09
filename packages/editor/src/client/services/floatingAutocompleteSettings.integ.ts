// @vitest-environment jsdom
import {
  autocompletion,
  type CompletionSource,
  startCompletion,
} from '@codemirror/autocomplete';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createFloatingAutocompleteSettings } from './floatingAutocompleteSettings';

const source: CompletionSource = (context) => ({
  from: context.pos,
  options: [{ label: 'candidate' }],
});

describe('createFloatingAutocompleteSettings', () => {
  let parent: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    parent = document.createElement('div');
    document.body.appendChild(parent);
  });
  afterEach(() => {
    vi.useRealTimers();
    parent.remove();
  });

  type Popup = { readonly insideEditor: boolean; readonly zIndex: string };

  const openPopup = async (withSettings: boolean): Promise<Popup> => {
    const view = new EditorView({
      parent,
      state: EditorState.create({
        selection: EditorSelection.cursor(0),
        extensions: [
          autocompletion({ override: [source] }),
          ...(withSettings ? [createFloatingAutocompleteSettings()] : []),
        ],
      }),
    });
    startCompletion(view);
    await vi.advanceTimersByTimeAsync(100);
    const popup = document.querySelector<HTMLElement>(
      '.cm-tooltip-autocomplete',
    );
    if (popup == null) {
      throw new Error('autocompletion popup not rendered');
    }
    const result = {
      insideEditor: view.dom.contains(popup),
      zIndex: getComputedStyle(popup).zIndex,
    };
    view.destroy();
    return result;
  };

  it('renders the popup outside the editor, so the editor cannot clip it', async () => {
    expect((await openPopup(true)).insideEditor).toBe(false);
  });

  it('raises the popup to Bootstrap tooltip level, above a popover or modal', async () => {
    expect((await openPopup(true)).zIndex).toBe('1080');
  });

  // Negative control: without the settings the popup stays inside the editor.
  it('leaves the popup inside the editor without the settings', async () => {
    expect((await openPopup(false)).insideEditor).toBe(true);
  });
});
