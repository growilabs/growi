import { type RefObject, useCallback, useEffect, useRef } from 'react';
import type { GlobalCodeMirrorEditorKey } from '@growi/editor';
import { useCodeMirrorEditorIsolated } from '@growi/editor/dist/client/stores/codemirror-editor';

import { computeTargetScrollTop } from './compute-target-scroll-top';
import { measureSnapshot } from './measure';
import {
  createPreviewMarkerReader,
  type PreviewMarkerReader,
} from './preview-marker-reader';
import type { ScrollSide } from './types';

const INPUT_EVENTS = ['pointerdown', 'wheel', 'touchstart', 'keydown'] as const;

export const useScrollSync = (
  codeMirrorKey: GlobalCodeMirrorEditorKey,
  previewRef: RefObject<HTMLDivElement | null>,
): { scrollEditorHandler: () => void; scrollPreviewHandler: () => void } => {
  const { data: codeMirrorEditor } = useCodeMirrorEditorIsolated(codeMirrorKey);
  const view = codeMirrorEditor?.view;

  // A scroll event does not tell what caused it, so only the pane the user
  // operated last drives the other one (research.md Decision 「最後に操作したペイン」).
  const lastOperatedRef = useRef<ScrollSide>('editor');
  const markerReaderRef = useRef<PreviewMarkerReader | null>(null);

  useEffect(() => {
    const markerReader = createPreviewMarkerReader();
    markerReaderRef.current = markerReader;
    return () => {
      markerReaderRef.current = null;
      markerReader.dispose();
    };
  }, []);

  useEffect(() => {
    // The preview element may be attached or replaced after this effect runs,
    // so listen on window and look the element up at event time.
    const onInput = (event: Event) => {
      // Clicking the preview leaves the focus on body, so a key there goes on
      // with the last operation.
      if (event.target === document.body) return;
      const isInPreview =
        event.target instanceof Node &&
        previewRef.current?.contains(event.target);
      lastOperatedRef.current = isInPreview ? 'preview' : 'editor';
    };
    // An input over an iframe goes to its own document, so entering it is all
    // this window can see of a wheel or a touch there.
    const onPointerOver = (event: Event) => {
      if (event.target instanceof HTMLIFrameElement) onInput(event);
    };

    const options = { capture: true, passive: true };
    for (const type of INPUT_EVENTS) {
      window.addEventListener(type, onInput, options);
    }
    window.addEventListener('pointerover', onPointerOver, options);
    return () => {
      for (const type of INPUT_EVENTS) {
        window.removeEventListener(type, onInput, options);
      }
      window.removeEventListener('pointerover', onPointerOver, options);
    };
  }, [previewRef]);

  const syncFrom = useCallback(
    (source: ScrollSide) => {
      const previewEl = previewRef.current;
      const markerReader = markerReaderRef.current;
      if (
        source !== lastOperatedRef.current ||
        view == null ||
        previewEl == null ||
        markerReader == null
      ) {
        return;
      }
      const markers = markerReader.read(previewEl);
      const snapshot = measureSnapshot(view, previewEl, markers);
      if (snapshot == null) return;

      const targetEl = source === 'editor' ? previewEl : view.scrollDOM;
      const targetScrollTop = computeTargetScrollTop(snapshot, source);
      if (Math.abs(targetEl.scrollTop - targetScrollTop) >= 1) {
        targetEl.scrollTop = targetScrollTop;
      }
    },
    [view, previewRef],
  );

  const scrollEditorHandler = useCallback(() => syncFrom('editor'), [syncFrom]);
  const scrollPreviewHandler = useCallback(
    () => syncFrom('preview'),
    [syncFrom],
  );

  return { scrollEditorHandler, scrollPreviewHandler };
};
