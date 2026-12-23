import type { TargetFacts } from './classify-write-targets';
import { classifyWriteTargets } from './classify-write-targets';

const page = (id: string, path: string) => ({ id, path });
const idA = 'aaaaaaaaaaaaaaaaaaaaaaaa';

describe('classifyWriteTargets', () => {
  it('treats an edit of a specified page as user-specified', () => {
    const targets: TargetFacts[] = [{ type: 'edit', page: page(idA, '/a') }];
    expect(classifyWriteTargets(targets, ['fix /a'])).toEqual([
      { isAiSuggestion: false },
    ]);
  });

  it('treats an edit of a page specified by its page-ID link as user-specified', () => {
    const targets: TargetFacts[] = [{ type: 'edit', page: page(idA, '/a') }];
    expect(classifyWriteTargets(targets, [`fix /${idA}`])).toEqual([
      { isAiSuggestion: false },
    ]);
  });

  it('treats an edit of a page under a specified page as an AI suggestion', () => {
    const targets: TargetFacts[] = [{ type: 'edit', page: page(idA, '/a/b') }];
    expect(classifyWriteTargets(targets, ['fix /a'])).toEqual([
      { isAiSuggestion: true },
    ]);
  });

  it('treats a create under a specified page as user-specified', () => {
    const targets: TargetFacts[] = [{ type: 'create', path: '/a/new' }];
    expect(classifyWriteTargets(targets, ['add a page under /a'])).toEqual([
      { isAiSuggestion: false },
    ]);
  });

  it('treats a create whose only specified ancestor is the top page as an AI suggestion', () => {
    const targets: TargetFacts[] = [{ type: 'create', path: '/new' }];
    expect(classifyWriteTargets(targets, ['add a page under /'])).toEqual([
      { isAiSuggestion: true },
    ]);
  });

  it('requires both the source page and the destination of a move to be specified', () => {
    const move = (toPath: string): TargetFacts => ({
      type: 'move',
      page: page(idA, '/a'),
      toPath,
    });
    expect(
      classifyWriteTargets(
        [move('/b/a'), move('/c/a'), move('/b/a')],
        ['move /a under /b'],
      ),
    ).toEqual([
      { isAiSuggestion: false },
      { isAiSuggestion: true },
      { isAiSuggestion: false },
    ]);
    expect(classifyWriteTargets([move('/b/a')], ['put it under /b'])).toEqual([
      { isAiSuggestion: true },
    ]);
  });

  it('returns one result per target in the same order', () => {
    const targets: TargetFacts[] = [
      { type: 'edit', page: page(idA, '/x') },
      { type: 'create', path: '/a/new' },
      { type: 'edit', page: page(idA, '/a') },
    ];
    expect(classifyWriteTargets(targets, ['fix /a'])).toEqual([
      { isAiSuggestion: true },
      { isAiSuggestion: false },
      { isAiSuggestion: false },
    ]);
  });
});
