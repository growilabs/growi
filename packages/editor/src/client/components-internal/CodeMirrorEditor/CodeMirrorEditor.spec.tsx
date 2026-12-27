// @vitest-environment jsdom
import type { EditorView } from '@codemirror/view';
import { AcceptedUploadFileType } from '@growi/core';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react';
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import { useCodeMirrorEditorIsolated } from '../../stores/codemirror-editor.js';
import { CodeMirrorEditor } from './CodeMirrorEditor.js';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string): string => key }),
}));

// jsdom lacks the layout and CSS APIs which CodeMirror and the toolbar use
const originalGetClientRects = Range.prototype.getClientRects;
beforeAll(() => {
  Range.prototype.getClientRects = (): DOMRectList =>
    document.createElement('div').getClientRects();
  vi.stubGlobal('CSS', {
    escape: (value: string): string =>
      value.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`),
  });
});
afterAll(() => {
  Range.prototype.getClientRects = originalGetClientRects;
  vi.unstubAllGlobals();
});
afterEach(() => {
  cleanup();
});

describe('CodeMirrorEditor: isInputLocked', () => {
  let keySeq = 0;

  const setup = async (isInputLocked: boolean) => {
    const editorKey = `input-lock-spec-${keySeq++}`;
    const onUpload = vi.fn();
    let view: EditorView | undefined;
    const Probe = (): null => {
      view = useCodeMirrorEditorIsolated(editorKey).data?.view;
      return null;
    };
    const ui = (isLocked: boolean) => (
      <>
        <CodeMirrorEditor
          editorKey={editorKey}
          acceptedUploadFileType={AcceptedUploadFileType.ALL}
          onUpload={onUpload}
          isInputLocked={isLocked}
        />
        <Probe />
      </>
    );
    const { container, rerender } = render(ui(isInputLocked));
    await waitFor(() => expect(view).toBeDefined());
    const content = (view as EditorView).contentDOM;

    const paste = (data: { text?: string; files?: File[] }) =>
      act(() => {
        fireEvent.paste(content, {
          clipboardData: {
            types: data.files != null ? ['Files'] : ['text/plain'],
            getData: () => data.text ?? '',
            files: data.files ?? [],
          },
        });
      });

    return {
      content,
      paste,
      onUpload,
      text: () => view?.state.doc.toString(),
      toolbarButtons: () => [
        ...container.querySelectorAll('.btn-toolbar-button'),
      ],
      unlock: () => rerender(ui(false)),
    };
  };

  it('refuses typing, pasting, uploading and the toolbar, but keeps the focus', async () => {
    const editor = await setup(true);
    editor.content.focus();

    editor.paste({ text: 'pasted' });
    editor.paste({ files: [new File([''], 'a.png')] });

    expect(editor.text()).toBe('');
    expect(editor.onUpload).not.toHaveBeenCalled();
    // typing is up to CodeMirror, which announces it like this
    expect(editor.content.getAttribute('aria-readonly')).toBe('true');
    expect(document.activeElement).toBe(editor.content);
    expect(editor.toolbarButtons()).not.toHaveLength(0);
    for (const button of editor.toolbarButtons()) {
      expect(button.matches(':disabled')).toBe(true);
    }
  });

  it('accepts all of them once unlocked', async () => {
    const editor = await setup(true);

    editor.unlock();
    editor.paste({ text: 'pasted' });
    editor.paste({ files: [new File([''], 'a.png')] });

    expect(editor.text()).toBe('pasted');
    expect(editor.onUpload).toHaveBeenCalledOnce();
    expect(editor.content.getAttribute('aria-readonly')).toBeNull();
    for (const button of editor.toolbarButtons()) {
      expect(button.matches(':disabled')).toBe(false);
    }
  });
});
