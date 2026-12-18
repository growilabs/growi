import { type RefObject, useCallback, useEffect, useRef } from 'react';
import type { EditorView, GlobalCodeMirrorEditorKey } from '@growi/editor';
import { useCodeMirrorEditorIsolated } from '@growi/editor/dist/client/stores/codemirror-editor';

import { computeTargetScrollTop } from './compute-target-scroll-top';
import { measureSnapshot } from './measure';
import {
  isPreviewOperating,
  NO_PREVIEW_GESTURE,
  type PreviewGesture,
  type PreviewInput,
  receivePreviewInput,
  receivePreviewScroll,
} from './preview-gesture';
import {
  createPreviewMarkerCache,
  type PreviewMarkerCache,
} from './preview-marker-cache';
import type { ScrollSide } from './types';

/** Returns false when the sync has to wait for the markers to be re-read. */
const syncTarget = (
  source: ScrollSide,
  view: EditorView,
  previewEl: HTMLElement,
  markerCache: PreviewMarkerCache,
): boolean => {
  const markers = markerCache.get(previewEl);
  if (markers == null) {
    return false;
  }
  const snapshot = measureSnapshot(view, previewEl, markers);
  if (snapshot == null) {
    return true;
  }
  const targetScrollTop = computeTargetScrollTop(snapshot, source);
  const targetEl = source === 'editor' ? previewEl : view.scrollDOM;
  if (Math.abs(targetEl.scrollTop - targetScrollTop) >= 1) {
    targetEl.scrollTop = targetScrollTop;
  }
  return true;
};

export const useScrollSync = (
  codeMirrorKey: GlobalCodeMirrorEditorKey,
  previewRef: RefObject<HTMLDivElement | null>,
): { scrollEditorHandler: () => void; scrollPreviewHandler: () => void } => {
  const { data: codeMirrorEditor } = useCodeMirrorEditorIsolated(codeMirrorKey);
  const view = codeMirrorEditor?.view;

  // The deferred sync runs from the marker cache callback, outside render.
  const viewRef = useRef<EditorView | undefined>(view);
  useEffect(() => {
    viewRef.current = view;
  }, [view]);

  const gestureRef = useRef<PreviewGesture>(NO_PREVIEW_GESTURE);
  const markerCacheRef = useRef<PreviewMarkerCache | null>(null);
  const deferredSourceRef = useRef<ScrollSide | null>(null);

  const syncOrDefer = useCallback(
    (source: ScrollSide) => {
      const markerCache = markerCacheRef.current;
      const editorView = viewRef.current;
      const previewEl = previewRef.current;
      // No cache outside the mounted lifetime: nothing would ever run a deferred sync.
      if (markerCache == null || editorView == null || previewEl == null) {
        return;
      }
      // A preview source already passed its per-scroll-event check in receivePreviewScroll.
      if (
        source === 'editor' &&
        isPreviewOperating(gestureRef.current, performance.now())
      ) {
        return;
      }
      if (!syncTarget(source, editorView, previewEl, markerCache)) {
        deferredSourceRef.current = source;
      }
    },
    [previewRef],
  );

  const scrollEditorHandler = useCallback(() => {
    syncOrDefer('editor');
  }, [syncOrDefer]);

  const scrollPreviewHandler = useCallback(() => {
    const { byUser, next } = receivePreviewScroll(
      gestureRef.current,
      performance.now(),
    );
    gestureRef.current = next;
    if (byUser) {
      syncOrDefer('preview');
    }
  }, [syncOrDefer]);

  useEffect(() => {
    const runDeferredSync = () => {
      const source = deferredSourceRef.current;
      deferredSourceRef.current = null;
      if (source != null) {
        syncOrDefer(source);
      }
    };

    const markerCache = createPreviewMarkerCache(runDeferredSync);
    markerCacheRef.current = markerCache;

    const receive = (input: PreviewInput) => {
      gestureRef.current = receivePreviewInput(
        gestureRef.current,
        input,
        performance.now(),
      );
    };
    // The preview element may be absent when this effect runs or be replaced later,
    // so the target is checked against it at event time (design.md System Flows).
    const isInPreview = (event: Event) =>
      event.target instanceof Node &&
      (previewRef.current?.contains(event.target) ?? false);

    // Only the primary button holds: a context menu can swallow the pointerup of a secondary one.
    const onPointerDown = (event: PointerEvent) => {
      if (event.button === 0 && isInPreview(event)) receive('pointer-down');
    };
    const onPointerUp = () => receive('pointer-up');
    const onWheel = (event: WheelEvent) => {
      if (isInPreview(event)) receive('wheel');
    };
    const onTouch = (event: TouchEvent) => {
      if (isInPreview(event)) receive('touch');
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target === document.body || isInPreview(event)) receive('key');
    };

    const captureOnly = { capture: true };
    const capturePassive = { capture: true, passive: true };
    window.addEventListener('pointerdown', onPointerDown, captureOnly);
    window.addEventListener('wheel', onWheel, capturePassive);
    window.addEventListener('touchstart', onTouch, capturePassive);
    window.addEventListener('touchmove', onTouch, capturePassive);
    window.addEventListener('keydown', onKeyDown, captureOnly);
    window.addEventListener('pointerup', onPointerUp, captureOnly);
    window.addEventListener('pointercancel', onPointerUp, captureOnly);
    window.addEventListener('blur', onPointerUp);

    return () => {
      window.removeEventListener('pointerdown', onPointerDown, captureOnly);
      window.removeEventListener('wheel', onWheel, capturePassive);
      window.removeEventListener('touchstart', onTouch, capturePassive);
      window.removeEventListener('touchmove', onTouch, capturePassive);
      window.removeEventListener('keydown', onKeyDown, captureOnly);
      window.removeEventListener('pointerup', onPointerUp, captureOnly);
      window.removeEventListener('pointercancel', onPointerUp, captureOnly);
      window.removeEventListener('blur', onPointerUp);
      markerCache.dispose();
      markerCacheRef.current = null;
    };
  }, [previewRef, syncOrDefer]);

  return { scrollEditorHandler, scrollPreviewHandler };
};
