import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import type { UseCodeMirrorEditor } from '../services/index.js';
import { selectionBubble } from '../services-internal/index.js';

export const useSelectionBubble = (
  codeMirrorEditor: UseCodeMirrorEditor | undefined,
  enabled: boolean,
): void => {
  const { t } = useTranslation('translation');

  const extension = useMemo(() => selectionBubble(t), [t]);

  // The editor object is recreated on every render; its appendExtensions is
  // stable per view, so depend on that to avoid re-registering each render.
  const appendExtensions = codeMirrorEditor?.appendExtensions;

  useEffect(() => {
    if (!enabled || appendExtensions == null) {
      return;
    }

    // Wrapped in a single-element array: appendExtensions shares one
    // Compartment across top-level elements, and selectionBubble() returns an array.
    return appendExtensions([extension]);
  }, [enabled, appendExtensions, extension]);
};
