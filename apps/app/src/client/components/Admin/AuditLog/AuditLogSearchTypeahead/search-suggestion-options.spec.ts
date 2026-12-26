import type { SuggestionOption } from './search-suggestion-options';
import {
  buildSuggestionGroups,
  isFreshForText,
  isSameSuggestion,
  shouldShowSuggestionOption,
  toSuggestionQuery,
} from './search-suggestion-options';

const alice: SuggestionOption = {
  kind: 'username',
  value: 'alice',
  status: 'active',
};
const bob: SuggestionOption = {
  kind: 'username',
  value: 'bob',
  status: 'inactive',
};
const pageEndpoint: SuggestionOption = {
  kind: 'endpoint',
  value: '/_api/v3/page',
};

describe('toSuggestionQuery', () => {
  it.each([
    ['empty', ''],
    ['whitespace only', '   '],
    ['one character', 'a'],
    ['one character surrounded by spaces', '  a  '],
    ['a query string only', '?abc'],
    ['one character before the query string', 'a?bc'],
  ])('returns empty for %s', (_label, text) => {
    expect(toSuggestionQuery(text)).toBe('');
  });

  it('returns a two-character keyword as is', () => {
    expect(toSuggestionQuery('ab')).toBe('ab');
  });

  it('drops everything from the first "?"', () => {
    expect(toSuggestionQuery('/_api/v3/page?x=1?y=2')).toBe('/_api/v3/page');
  });

  it('trims whitespace around the path part, including before the "?"', () => {
    expect(toSuggestionQuery('  /_api/v3/page  ?x=1')).toBe('/_api/v3/page');
  });

  it('cuts a keyword longer than 100 characters to its first 100', () => {
    const keyword = 'a'.repeat(101);
    expect(toSuggestionQuery(keyword)).toBe('a'.repeat(100));
  });

  it('trims leading whitespace before cutting to 100 characters', () => {
    const keyword = `   ${'b'.repeat(100)}c`;
    expect(toSuggestionQuery(keyword)).toBe('b'.repeat(100));
  });

  it('keeps the whole path part when only the query string pushes the input past 100 characters', () => {
    const path = `/${'p'.repeat(98)}`; // 99 characters
    const text = `${path}?${'q'.repeat(50)}`;
    expect(text.length).toBeGreaterThan(100);
    expect(toSuggestionQuery(text)).toBe(path);
  });
});

describe('isFreshForText', () => {
  it('is stale when the current text differs from the fetched keyword', () => {
    expect(
      isFreshForText({ currentText: 'ali', fetchedForKeyword: 'al' }),
    ).toBe(false);
  });

  it('stays fresh while typing past 100 characters with the same first 100', () => {
    const fetched = 'a'.repeat(100);
    expect(
      isFreshForText({
        currentText: `${fetched}more`,
        fetchedForKeyword: fetched,
      }),
    ).toBe(true);
  });

  it('stays fresh when only the part after "?" is rewritten', () => {
    expect(
      isFreshForText({
        currentText: '/_api/v3/page?y=2',
        fetchedForKeyword: '/_api/v3/page?x=1',
      }),
    ).toBe(true);
  });
});

describe('isSameSuggestion', () => {
  it('matches on kind and value', () => {
    expect(isSameSuggestion(alice, { ...alice, status: 'inactive' })).toBe(
      true,
    );
    expect(isSameSuggestion(alice, bob)).toBe(false);
    expect(
      isSameSuggestion(
        { kind: 'username', value: 'x', status: 'active' },
        { kind: 'endpoint', value: 'x' },
      ),
    ).toBe(false);
  });
});

describe('shouldShowSuggestionOption', () => {
  it('hides an option fetched for an older keyword', () => {
    expect(
      shouldShowSuggestionOption({
        option: alice,
        currentText: 'ali',
        fetchedForKeyword: 'al',
        selected: [],
      }),
    ).toBe(false);
  });

  it('shows an unselected option fetched for the current text', () => {
    expect(
      shouldShowSuggestionOption({
        option: alice,
        currentText: 'ali',
        fetchedForKeyword: 'ali',
        selected: [],
      }),
    ).toBe(true);
  });

  it('hides an option already selected', () => {
    expect(
      shouldShowSuggestionOption({
        option: alice,
        currentText: 'ali',
        fetchedForKeyword: 'ali',
        selected: [{ ...alice }],
      }),
    ).toBe(false);
  });

  it('shows an option whose value is selected under a different kind', () => {
    const endpointNamedAlice: SuggestionOption = {
      kind: 'endpoint',
      value: 'alice',
    };
    expect(
      shouldShowSuggestionOption({
        option: endpointNamedAlice,
        currentText: 'ali',
        fetchedForKeyword: 'ali',
        selected: [alice],
      }),
    ).toBe(true);
  });
});

describe('buildSuggestionGroups', () => {
  const fresh = { currentText: '/_', fetchedForKeyword: '/_' };
  const base = {
    ...fresh,
    fields: ['username', 'endpoint'] as const,
    error: false,
    isLoading: false,
  };

  it('groups visible options by field, in the given field order', () => {
    const groups = buildSuggestionGroups({
      ...base,
      visibleOptions: [pageEndpoint, alice, bob],
      fetchedOptionCount: 3,
    });

    expect(groups).toEqual([
      { state: 'options', field: 'username', options: [alice, bob] },
      { state: 'options', field: 'endpoint', options: [pageEndpoint] },
    ]);
  });

  it('omits a field that has no visible option', () => {
    const groups = buildSuggestionGroups({
      ...base,
      visibleOptions: [pageEndpoint],
      fetchedOptionCount: 1,
    });

    expect(groups).toEqual([
      { state: 'options', field: 'endpoint', options: [pageEndpoint] },
    ]);
  });

  it('returns only the error group when the fetch failed for the current text', () => {
    const groups = buildSuggestionGroups({
      ...base,
      visibleOptions: [alice],
      fetchedOptionCount: 1,
      error: true,
    });

    expect(groups).toEqual([{ state: 'error' }]);
  });

  it('does not return the error group for a failure on an older keyword', () => {
    const groups = buildSuggestionGroups({
      ...base,
      currentText: '/_api',
      fetchedForKeyword: '/_',
      visibleOptions: [],
      fetchedOptionCount: 0,
      error: true,
    });

    expect(groups).toEqual([]);
  });

  it('returns only the empty group when the API returned nothing for the current text', () => {
    const groups = buildSuggestionGroups({
      ...base,
      visibleOptions: [],
      fetchedOptionCount: 0,
    });

    expect(groups).toEqual([{ state: 'empty' }]);
  });

  it('does not return the empty group while the fetch is pending', () => {
    const groups = buildSuggestionGroups({
      ...base,
      visibleOptions: [],
      fetchedOptionCount: 0,
      isLoading: true,
    });

    expect(groups).toEqual([]);
  });

  it('does not return the empty group for results fetched for an older keyword', () => {
    const groups = buildSuggestionGroups({
      ...base,
      currentText: '/_api',
      fetchedForKeyword: '/_',
      visibleOptions: [],
      fetchedOptionCount: 0,
    });

    expect(groups).toEqual([]);
  });

  it('does not return the empty group for a keyword shorter than 2 characters', () => {
    const groups = buildSuggestionGroups({
      ...base,
      currentText: 'a',
      fetchedForKeyword: 'a',
      visibleOptions: [],
      fetchedOptionCount: 0,
    });

    expect(groups).toEqual([]);
  });

  it('does not return the empty group when every returned option is already selected', () => {
    const groups = buildSuggestionGroups({
      ...base,
      visibleOptions: [],
      fetchedOptionCount: 2,
    });

    expect(groups).toEqual([]);
  });
});
