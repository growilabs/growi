import { useCallback, useEffect } from 'react';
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

/**
 * For a text which gets ready at any time, such as the link to an uploaded file.
 * It waits until the editor accepts input for the page it belongs to.
 *
 * @param acceptingPageId the page for which the editor accepts input now
 * @param insertText puts a text at the caret, where the user is writing
 * @param appendParagraph puts the texts which had to wait, in the order they got
 *   ready. The caret is no longer where they were meant for
 */
export const useInsertIntoPageEditor = (
  acceptingPageId: string | undefined,
  insertText: ((text: string) => void) | undefined,
  appendParagraph: ((text: string) => void) | undefined,
): ((pageId: string, text: string) => void) => {
  const waitingTexts = useAtomValue(waitingTextsAtom);
  const setWaitingTexts = useSetAtom(waitingTextsAtom);
  const takeTexts = useSetAtom(takeTextsAtom);

  // Before the effect below, which takes what gets ready from then on
  useEffect(() => {
    if (acceptingPageId == null || appendParagraph == null) {
      return;
    }
    const texts = takeTexts(acceptingPageId).map(({ text }) => text);
    if (texts.length > 0) {
      appendParagraph(texts.join(''));
    }
  }, [acceptingPageId, appendParagraph, takeTexts]);

  useEffect(() => {
    if (
      acceptingPageId == null ||
      insertText == null ||
      !waitingTexts.some(({ pageId }) => pageId === acceptingPageId)
    ) {
      return;
    }
    for (const { text } of takeTexts(acceptingPageId)) {
      insertText(text);
    }
  }, [acceptingPageId, insertText, waitingTexts, takeTexts]);

  return useCallback(
    (pageId, text) => setWaitingTexts((prev) => [...prev, { pageId, text }]),
    [setWaitingTexts],
  );
};
