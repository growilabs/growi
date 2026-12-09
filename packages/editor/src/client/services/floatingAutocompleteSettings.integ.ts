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

  const openPopup = async (withSettings: boolean): Promise<HTMLElement> => {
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
    expect(view.dom.contains(popup)).toBe(!withSettings);
    view.destroy();
    return popup;
  };

  it('renders the popup outside the editor, so the editor cannot clip it', async () => {
    await openPopup(true);
  });

  // Negative control: without the settings the popup stays inside the editor.
  it('leaves the popup inside the editor without the settings', async () => {
    await openPopup(false);
  });
});
