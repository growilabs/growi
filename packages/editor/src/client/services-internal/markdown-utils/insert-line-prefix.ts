import {
  type ChangeSpec,
  EditorSelection,
  type Line,
  type Text,
} from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

// https://regex101.com/r/5ILXUX/1
const LEADING_SPACES = /^\s*/;
// https://regex101.com/r/ScAXzy/1
const createPrefixPattern = (prefix: string) =>
  new RegExp(`^\\s*(${prefix}+)\\s*`);

const removePrefix = (text: string, prefix: string): string => {
  if (text.startsWith(prefix)) {
    return text.slice(prefix.length).trimStart();
  }
  return text;
};

/**
 * Keep both ends of the line which stay the same out of the change, so that the
 * caret and the selection in them can be mapped through the change.
 */
const replaceChangedPart = (line: Line, newText: string): ChangeSpec => {
  const oldText = line.text;
  const minLength = Math.min(oldText.length, newText.length);

  let keptHead = 0;
  while (keptHead < minLength && oldText[keptHead] === newText[keptHead]) {
    keptHead++;
  }

  let keptTail = 0;
  while (
    keptTail < minLength - keptHead &&
    oldText[oldText.length - 1 - keptTail] ===
      newText[newText.length - 1 - keptTail]
  ) {
    keptTail++;
  }

  return {
    from: line.from + keptHead,
    to: line.to - keptTail,
    insert: newText.slice(keptHead, newText.length - keptTail),
  };
};

const allLinesEmpty = (doc: Text, startLine: Line, endLine: Line): boolean => {
  for (let i = startLine.number; i <= endLine.number; i++) {
    const line = doc.line(i);
    if (line.text.trim() !== '') {
      return false;
    }
  }
  return true;
};

const allLinesHavePrefix = (
  doc: Text,
  startLine: Line,
  endLine: Line,
  prefix: string,
): boolean => {
  let hasNonEmptyLine = false;

  for (let i = startLine.number; i <= endLine.number; i++) {
    const line = doc.line(i);
    const trimmedLine = line.text.trim();

    if (trimmedLine !== '') {
      hasNonEmptyLine = true;
      if (!trimmedLine.startsWith(prefix)) {
        return false;
      }
    }
  }

  return hasNonEmptyLine;
};

/**
 * Insert or toggle a prefix at the beginning of the current line(s).
 * Handles multi-line selections. Removes prefix if all lines already have it.
 */
export const insertLinePrefix = (
  view: EditorView,
  prefix: string,
  noSpaceIfPrefixExists = false,
): void => {
  const { from, to } = view.state.selection.main;
  const doc = view.state.doc;
  const startLine = doc.lineAt(from);
  const endLine = doc.lineAt(to);

  const changes: ChangeSpec[] = [];

  const isPrefixRemoval = allLinesHavePrefix(doc, startLine, endLine, prefix);

  if (allLinesEmpty(doc, startLine, endLine)) {
    let totalLengthChange = 0;
    for (let i = startLine.number; i <= endLine.number; i++) {
      const line = view.state.doc.line(i);
      const leadingSpaces = line.text.match(LEADING_SPACES)?.[0] || '';
      const insertText = `${leadingSpaces}${prefix} `;

      const change = {
        from: line.from,
        to: line.to,
        insert: insertText,
      };

      changes.push(change);
      totalLengthChange += insertText.length - (line.to - line.from);
    }

    view.dispatch({
      changes,
      selection: {
        anchor: from + totalLengthChange,
        head: to + totalLengthChange,
      },
    });
    view.focus();
    return;
  }

  for (let i = startLine.number; i <= endLine.number; i++) {
    const line = view.state.doc.line(i);
    const trimmedLine = line.text.trim();
    const leadingSpaces = line.text.match(LEADING_SPACES)?.[0] || '';
    const contentTrimmed = line.text.trimStart();

    if (trimmedLine === '') {
      continue;
    }

    let newLine = '';

    if (isPrefixRemoval) {
      const prefixPattern = createPrefixPattern(prefix);
      const contentStartMatch = line.text.match(prefixPattern);

      if (contentStartMatch) {
        if (noSpaceIfPrefixExists) {
          const existingPrefixes = contentStartMatch[1];
          const indentLevel = Math.floor(leadingSpaces.length / 2) * 2;
          const newIndent = ' '.repeat(indentLevel);
          newLine = `${newIndent}${existingPrefixes}${prefix} ${line.text.slice(contentStartMatch[0].length)}`;
        } else {
          const indentLevel = Math.floor(leadingSpaces.length / 2) * 2;
          const newIndent = ' '.repeat(indentLevel);
          const prefixRemovedText = removePrefix(contentTrimmed, prefix);
          newLine = `${newIndent}${prefixRemovedText}`;
        }

        changes.push(replaceChangedPart(line, newLine));
      }
    } else {
      if (noSpaceIfPrefixExists && contentTrimmed.startsWith(prefix)) {
        newLine = `${leadingSpaces}${prefix}${contentTrimmed}`;
      } else {
        newLine = `${leadingSpaces}${prefix} ${contentTrimmed}`;
      }

      changes.push(replaceChangedPart(line, newLine));
    }
  }

  if (changes.length > 0) {
    const { selection } = view.state;
    const changeSet = view.state.changes(changes);
    view.dispatch({
      changes: changeSet,
      // Not selection.map(): it maps the two ends of a range toward each other,
      // so they would swap when both are inside the replaced part
      selection: EditorSelection.create(
        selection.ranges.map(({ anchor, head }) =>
          EditorSelection.range(
            changeSet.mapPos(anchor, 1),
            changeSet.mapPos(head, 1),
          ),
        ),
        selection.mainIndex,
      ),
    });
    view.focus();
  }
};
