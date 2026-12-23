import { splitFileName } from './split-file-name';

describe('splitFileName', () => {
  test('splits at the last dot', () => {
    expect(splitFileName('report.pdf')).toEqual({
      stem: 'report',
      ext: '.pdf',
    });
    expect(splitFileName('archive.tar.gz')).toEqual({
      stem: 'archive.tar',
      ext: '.gz',
    });
  });

  test('returns an empty extension when the name has no dot', () => {
    expect(splitFileName('README')).toEqual({ stem: 'README', ext: '' });
  });

  test('treats a leading dot as part of the stem', () => {
    expect(splitFileName('.gitignore')).toEqual({
      stem: '.gitignore',
      ext: '',
    });
    expect(splitFileName('.config.json')).toEqual({
      stem: '.config',
      ext: '.json',
    });
  });

  test('keeps a trailing dot in the stem', () => {
    expect(splitFileName('name.')).toEqual({ stem: 'name.', ext: '' });
  });
});
