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
      [String.raw`north \| south`, '12'],
    ];

    const table = MarkdownTable.fromMarkdownString(source);
    expect(table.table).toEqual(expected);
    expect(table.options.align).toEqual(['l', 'r']);
    expect(MarkdownTable.fromMarkdownString(table.toString()).table).toEqual(
      expected,
    );
  });

  it('preserves an escaped pipe at the end of a row', () => {
    const table = MarkdownTable.fromMarkdownString(
      ['Key | Value', '--- | ---', String.raw`row | ends with \|`].join('\n'),
    );

    expect(table.table[1]).toEqual(['row', String.raw`ends with \|`]);
  });

  it('still treats a pipe after a pair of backslashes as a separator', () => {
    const table = MarkdownTable.fromMarkdownString(
      ['| Key | Value |', '| --- | --- |', String.raw`| row\\| value |`].join(
        '\n',
      ),
    );

    expect(table.table[1]).toEqual([String.raw`row\\`, 'value']);
  });
});
