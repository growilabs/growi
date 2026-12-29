import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { atom, useAtomValue, useSetAtom } from 'jotai';

type WaitingText = { pageId: string; text: string };

const waitingTextsAtom = atom<WaitingText[]>([]);

const takeTextsAtom = atom(null, (get, set, pageId: string) => {
  const waitingTexts = get(waitingTextsAtom);
  set(
    waitingTextsAtom,
    waitingTexts.filter((waiting) => waiting.pageId !== pageId),
  );
  return waitingTexts.filter((waiting) => waiting.pageId === pageId);
});

type Editing = { insertText: (text: string) => void };

/**
 * For a text which gets ready some time after the user has asked for it, such as
 * the link to an uploaded file. It goes to the caret if the user has kept editing
 * the page since then. Otherwise the caret is no longer where the text was meant
 * for: it goes to the end, as soon as the editor accepts input for its page.
 *
 * @param acceptingPageId the page for which the editor accepts input now
 * @param insertText puts a text at the caret
 * @param appendParagraph puts a text at the end
 * @returns to be called when the user asks for the text. What it returns takes
 *   the text when it is ready
 */
export const useInsertIntoPageEditor = (
  acceptingPageId: string | undefined,
  insertText: ((text: string) => void) | undefined,
  appendParagraph: ((text: string) => void) | undefined,
): ((pageId: string) => (text: string) => void) => {
  const waitingTexts = useAtomValue(waitingTextsAtom);
  const setWaitingTexts = useSetAtom(waitingTextsAtom);
  const takeTexts = useSetAtom(takeTextsAtom);

  // A new object each time the editor starts to accept input
  const editingRef = useRef<Editing | undefined>(undefined);
  useLayoutEffect(() => {
    if (acceptingPageId == null || insertText == null) {
      return;
    }
    editingRef.current = { insertText };
    return () => {
      editingRef.current = undefined;
    };
  }, [acceptingPageId, insertText]);

  useEffect(() => {
    if (
      acceptingPageId == null ||
      appendParagraph == null ||
      !waitingTexts.some(({ pageId }) => pageId === acceptingPageId)
    ) {
      return;
    }
    const texts = takeTexts(acceptingPageId).map(({ text }) => text);
    appendParagraph(texts.join(''));
  }, [acceptingPageId, appendParagraph, waitingTexts, takeTexts]);

  return useCallback(
    (pageId) => {
      const editing = editingRef.current;
      return (text) => {
        if (editing != null && editing === editingRef.current) {
          editing.insertText(text);
        } else {
          setWaitingTexts((prev) => [...prev, { pageId, text }]);
        }
      };
    },
    [setWaitingTexts],
  );
};
