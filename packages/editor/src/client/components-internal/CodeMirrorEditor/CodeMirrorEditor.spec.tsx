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

import type { UseCodeMirrorEditor } from '../../services/index.js';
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

  const setup = async (isInputLocked: boolean, body = 'body') => {
    const editorKey = `input-lock-spec-${keySeq++}`;
    const onUpload = vi.fn();
    let codeMirrorEditor: UseCodeMirrorEditor | undefined;
    const Probe = (): null => {
      codeMirrorEditor = useCodeMirrorEditorIsolated(editorKey).data;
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
    const { container, rerender } = render(ui(false));
    await waitFor(() => expect(codeMirrorEditor?.view).toBeDefined());
    const content = (codeMirrorEditor?.view as EditorView).contentDOM;
    act(() => codeMirrorEditor?.initDoc(body));
    rerender(ui(isInputLocked));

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

    /** Drag a file over the text and drop it there */
    const dropFile = async () => {
      const files = [new File([''], 'a.png', { type: 'image/png' })];
      const dataTransfer = { files, types: ['Files'] };
      await act(async () => {
        fireEvent.dragEnter(content, { dataTransfer });
      });
      const isOverlayShown = container.querySelector('.overlay') != null;
      await act(async () => {
        fireEvent.drop(content, { dataTransfer });
      });
      return { isOverlayShown };
    };

    const isToolbarButtonDisabled = (icon: string) =>
      [...container.querySelectorAll('.btn-toolbar-button')]
        .find((button) => button.textContent === icon)
        ?.matches(':disabled');

    return {
      content,
      paste,
      dropFile,
      onUpload,
      /** @returns whether it was left to the browser */
      press: (key: object) => {
        let isLeft = false;
        act(() => {
          isLeft = fireEvent.keyDown(content, key);
        });
        return isLeft;
      },
      select: (anchor: number, head: number) =>
        act(() =>
          codeMirrorEditor?.view?.dispatch({ selection: { anchor, head } }),
        ),
      selection: () => {
        const main = codeMirrorEditor?.view?.state.selection.main;
        return [main?.anchor, main?.head];
      },
      text: () => codeMirrorEditor?.view?.state.doc.toString(),
      isToolbarButtonDisabled,
      unlock: () => rerender(ui(false)),
    };
  };

  it.each([
    ['Enter', { key: 'Enter', keyCode: 13 }],
    ['Ctrl+B', { key: 'b', keyCode: 66, ctrlKey: true }],
  ])('leaves the text as it is when %s is pressed', async (_name, key) => {
    const editor = await setup(true);

    editor.press(key);
    expect(editor.text()).toBe('body');

    editor.unlock();
    editor.press(key);
    expect(editor.text()).not.toBe('body');
  });

  const TABLE = '| a | b |\n| --- | --- |\n| 1 | 2 |\n';
  it.each([
    { name: 'bold', key: 'b', keyCode: 66 },
    { name: 'italic', key: 'I', keyCode: 73, shiftKey: true },
    { name: 'a quote', key: '(', keyCode: 57, shiftKey: true },
    { name: 'a list', key: '*', keyCode: 56, shiftKey: true },
  ])('takes the key for $name without moving the caret or the selection', async (key) => {
    const empty = await setup(true, '');
    expect(empty.press({ ...key, ctrlKey: true })).toBe(false);
    expect(empty.selection()).toEqual([0, 0]);
    cleanup();

    const editor = await setup(true, 'some words');
    for (const [anchor, head] of [
      [2, 2],
      [2, 7],
      [7, 2],
    ]) {
      editor.select(anchor, head);
      expect(editor.press({ ...key, ctrlKey: true })).toBe(false);
      expect(editor.text()).toBe('some words');
      expect(editor.selection()).toEqual([anchor, head]);
    }
  });

  it.each([
    ['a list', '- foo', { key: '*', keyCode: 56 }],
    ['a numbered list', '1. foo', { key: '&', keyCode: 55 }],
    ['a quote', '> foo', { key: '(', keyCode: 57 }],
  ])('takes the key to remove the mark of %s at the end of the text', async (_name, body, key) => {
    const press = { ...key, ctrlKey: true, shiftKey: true };
    const editor = await setup(true, body);
    editor.select(body.length, body.length);

    expect(editor.press(press)).toBe(false);
    expect(editor.text()).toBe(body);
    expect(editor.selection()).toEqual([body.length, body.length]);

    editor.unlock();
    expect(editor.press(press)).toBe(false);
    expect(editor.text()).toBe('foo');
  });

  it.each([
    ['in the middle of a cell', 26],
    ['at the end of a row', 33],
  ])('does not move the caret by Enter %s of a table', async (_name, pos) => {
    const editor = await setup(true, TABLE);
    editor.select(pos, pos);

    expect(editor.press({ key: 'Enter', keyCode: 13 })).toBe(false);

    expect(editor.text()).toBe(TABLE);
    expect(editor.selection()).toEqual([pos, pos]);
  });

  it('refuses pasting, uploading and the toolbar, but keeps the focus', async () => {
    const editor = await setup(true);
    editor.content.focus();

    editor.paste({ text: 'pasted' });
    editor.paste({ files: [new File([''], 'a.png')] });
    const { isOverlayShown } = await editor.dropFile();

    expect(editor.text()).toBe('body');
    expect(editor.onUpload).not.toHaveBeenCalled();
    // it would say that uploading is disabled, or that the file is accepted
    expect(isOverlayShown).toBe(false);
    expect(editor.content.getAttribute('aria-readonly')).toBe('true');
    expect(document.activeElement).toBe(editor.content);
    expect(editor.isToolbarButtonDisabled('emoji_emotions')).toBe(true);
    // does not change the text
    expect(editor.isToolbarButtonDisabled('editor_guide')).toBe(false);
  });

  it('accepts all of them once unlocked', async () => {
    const editor = await setup(true);

    editor.unlock();
    editor.paste({ text: 'pasted ' });
    editor.paste({ files: [new File([''], 'a.png')] });
    const { isOverlayShown } = await editor.dropFile();

    expect(editor.text()).toBe('pasted body');
    expect(editor.onUpload).toHaveBeenCalledTimes(2);
    expect(isOverlayShown).toBe(true);
    expect(editor.content.getAttribute('aria-readonly')).toBeNull();
    expect(editor.isToolbarButtonDisabled('emoji_emotions')).toBe(false);
  });
});
