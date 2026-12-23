import { EditorView } from '@codemirror/view';

/**
 * Test helper: locates the live EditorView of the PageMentionInput mounted
 * inside `container`. Lives here so specs outside this directory do not have
 * to import CodeMirror themselves.
 */
export const findEditorView = (container: HTMLElement): EditorView => {
  const dom = container.querySelector<HTMLElement>('.cm-editor');
  if (dom == null) {
    throw new Error('EditorView DOM (.cm-editor) not found');
  }
  const view = EditorView.findFromDOM(dom);
  if (view == null) {
    throw new Error('EditorView instance not found from DOM');
  }
  return view;
};
