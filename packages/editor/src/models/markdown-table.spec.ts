import { describe, expect, it } from 'vitest';

import { MarkdownTable } from './markdown-table.js';

describe('MarkdownTable.fromMarkdownString', () => {
  it('keeps escaped pipes in a cell when parsing and saving a table', () => {
    const source = [
      '| Room | Seats |',
      '| :--- | ---: |',
      String.raw`| north \| south | 12 |`,
    ].join('\n');
    const expected = [
      ['Room', 'Seats'],
      ['north | south', '12'],
    ];

    const table = MarkdownTable.fromMarkdownString(source);
    expect(table.table).toEqual(expected);
    expect(table.options.align).toEqual(['l', 'r']);
    expect(table.toString()).toContain(String.raw`north \| south`);
    expect(MarkdownTable.fromMarkdownString(table.toString()).table).toEqual(
      expected,
    );
  });

  it('preserves an escaped pipe at the end of a row', () => {
    const table = MarkdownTable.fromMarkdownString(
      ['Key | Value', '--- | ---', String.raw`row | ends with \|`].join('\n'),
    );

    expect(table.table[1]).toEqual(['row', 'ends with |']);
  });

  it('preserves an escaped pipe at the start of a row without outer pipes', () => {
    const table = MarkdownTable.fromMarkdownString(
      ['Key | Value', '--- | ---', String.raw`\| a | b`].join('\n'),
    );

    expect(table.table[1]).toEqual(['| a', 'b']);
  });

  it('treats an escaped pipe inside a code span as cell content', () => {
    const table = MarkdownTable.fromMarkdownString(
      ['| Code | Note |', '| --- | --- |', '| `a \\| b` | x |'].join('\n'),
    );

    expect(table.table[1]).toEqual(['`a | b`', 'x']);
  });

  it('keeps an empty cell in the middle of a row', () => {
    const table = MarkdownTable.fromMarkdownString(
      ['| A | B | C |', '| --- | --- | --- |', '| a | | c |'].join('\n'),
    );

    expect(table.table[1]).toEqual(['a', '', 'c']);
  });

  it('still treats a pipe after a pair of backslashes as a separator', () => {
    const table = MarkdownTable.fromMarkdownString(
      ['| Key | Value |', '| --- | --- |', String.raw`| row\\| value |`].join(
        '\n',
      ),
    );

    expect(table.table[1]).toEqual([String.raw`row\\`, 'value']);
  });

  it('reads alignments with trailing spaces after the last pipe', () => {
    const table = MarkdownTable.fromMarkdownString(
      ['| A | B |', '| :---: | ---: |   ', '| a | b |'].join('\n'),
    );

    expect(table.options.align).toEqual(['c', 'r']);
  });
});

describe('MarkdownTable#toString', () => {
  it('escapes a pipe typed into a cell so the column count is kept', () => {
    const table = new MarkdownTable(
      [
        ['A', 'B'],
        ['a|b', 'c'],
      ],
      {
        align: ['', ''],
      },
    );

    const reparsed = MarkdownTable.fromMarkdownString(table.toString());

    expect(reparsed.table).toEqual([
      ['A', 'B'],
      ['a|b', 'c'],
    ]);
  });
});

describe('MarkdownTable.fromDSV', () => {
  it('keeps a pipe and a backslash in a CSV cell inside that cell', () => {
    const table = MarkdownTable.fromDSV(
      ['name,path', String.raw`a|b,C:\dir`].join('\n'),
      ',',
    );

    expect(table.table).toEqual([
      ['name', 'path'],
      ['a|b', String.raw`C:\\dir`],
    ]);
  });
});
