import type { Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

import { MarkdownTable } from '../../../models/index.js';
import { isInTable, isTableLine } from './table-line.js';

// https://regex101.com/r/1UuWBJ/3
export const emptyLineOfTableRE = /^([^\r\n|]*)\|((\s*\|)+)$/;

const getCurPos = (editor: EditorView): number => {
  return editor.state.selection.main.head;
};

const getBot = (editor: EditorView): number => {
  if (!isInTable(editor)) {
    return getCurPos(editor);
  }

  const doc = editor.state.doc;
  const firstLine = 1;
  let line = doc.lineAt(getCurPos(editor)).number - 1;
  for (; line >= firstLine; line--) {
    if (!isTableLine(doc.line(line))) {
      break;
    }
  }
  const botLine = Math.max(firstLine, line + 1);
  return doc.line(botLine).from;
};

const getEot = (editor: EditorView): number => {
  if (!isInTable(editor)) {
    return getCurPos(editor);
  }

  const doc = editor.state.doc;
  const lastLine = doc.lines;

  let line = doc.lineAt(getCurPos(editor)).number + 1;

  for (; line <= lastLine; line++) {
    if (!isTableLine(doc.line(line))) {
      break;
    }
  }

  const eotLine = line - 1;

  return doc.line(eotLine).to;
};

const getStrFromBot = (editor: EditorView): string => {
  return editor.state.sliceDoc(getBot(editor), getCurPos(editor));
};

const getStrToEot = (editor: EditorView): string => {
  return editor.state.sliceDoc(getCurPos(editor), getEot(editor));
};

const addRowToMarkdownTable = (mdtable: MarkdownTable): any => {
  const numCol = mdtable.table.length > 0 ? mdtable.table[0].length : 1;
  const newRow: string[] = new Array(numCol);

  newRow.fill('');

  mdtable.table.push(newRow);
};

export const mergeMarkdownTable = (
  mdtableList: MarkdownTable[],
): MarkdownTable => {
  let newTable: any[] = [];
  const options = mdtableList[0].options;
  mdtableList.forEach((mdtable) => {
    newTable = newTable.concat(mdtable.table);
  });
  return new MarkdownTable(newTable, options);
};

/**
 * The caret has to go in the same transaction as the change, or it would move
 * even when the editor refuses the change.
 */
const replaceAndMoveCaret = (
  editor: EditorView,
  change: { from: number; to: number; insert?: string },
  getCaretPos: (newDoc: Text) => number,
): void => {
  const changes = editor.state.changes(change);
  const newDoc = changes.apply(editor.state.doc);
  editor.dispatch({
    changes,
    selection: { anchor: Math.min(getCaretPos(newDoc), newDoc.length) },
  });
};

const addRow = (editor: EditorView) => {
  const strFromBot = getStrFromBot(editor);

  let table = MarkdownTable.fromMarkdownString(strFromBot);

  addRowToMarkdownTable(table);

  const strToEot = getStrToEot(editor);

  const tableBottom = MarkdownTable.fromMarkdownString(strToEot);

  if (tableBottom.table.length > 0) {
    table = mergeMarkdownTable([table, tableBottom]);
  }

  const curPos = getCurPos(editor);

  const curLine = editor.state.doc.lineAt(curPos).number;
  const nextLine = curLine + 1;

  const botPos = getBot(editor);
  const eotPos = getEot(editor);

  replaceAndMoveCaret(
    editor,
    { from: botPos, to: eotPos, insert: table.toString() },
    (newDoc) => newDoc.line(nextLine).from + 2,
  );
};

const removeRow = (editor: EditorView) => {
  const curPos = getCurPos(editor);

  const curLine = editor.state.doc.lineAt(curPos).number;

  const bolPos = editor.state.doc.line(curLine).from;
  const eolPos = editor.state.doc.line(curLine).to;

  replaceAndMoveCaret(
    editor,
    { from: bolPos, to: eolPos },
    // the beginning of the line after the emptied one
    () => bolPos + 1,
  );
};

const reformTable = (editor: EditorView) => {
  const tableStr = getStrFromBot(editor) + getStrToEot(editor);
  const table = MarkdownTable.fromMarkdownString(tableStr);

  const curPos = getCurPos(editor);
  const botPos = getBot(editor);
  const eotPos = getEot(editor);

  const curLine = editor.state.doc.lineAt(curPos).number;
  const nextLine = curLine + 1;

  const eolPos = editor.state.doc.line(curLine).to;
  const strToEol = editor.state.sliceDoc(curPos, eolPos);

  const isLastRow = getStrToEot(editor) === strToEol;

  replaceAndMoveCaret(
    editor,
    { from: botPos, to: eotPos, insert: table.toString() },
    (newDoc) =>
      isLastRow ? newDoc.line(curLine).to : newDoc.line(nextLine).from + 2,
  );
};

export const insertNewRowToMarkdownTable = (editor: EditorView): void => {
  const curPos = getCurPos(editor);

  const curLine = editor.state.doc.lineAt(curPos).number;

  const bolPos = editor.state.doc.line(curLine).from;
  const eolPos = editor.state.doc.line(curLine).to;

  const strFromBol = editor.state.sliceDoc(bolPos, curPos);
  const strToEol = editor.state.sliceDoc(curPos, eolPos);

  const isLastRow = getStrToEot(editor) === strToEol;
  const isEndOfLine = curPos === eolPos;

  if (isEndOfLine) {
    addRow(editor);
  } else if (isLastRow && emptyLineOfTableRE.test(strFromBol + strToEol)) {
    removeRow(editor);
  } else {
    reformTable(editor);
  }
};
