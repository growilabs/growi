import { buildProposedDiff, fetchRevisionBody } from './proposed-diff';

const mocks = vi.hoisted(() => ({ apiv3Get: vi.fn() }));

vi.mock('~/client/util/apiv3-client', () => ({ apiv3Get: mocks.apiv3Get }));

const diffLines = (diff: string): string[] => diff.split('\n');

describe('buildProposedDiff', () => {
  it.each([
    { crlfSide: 'base', baseBody: 'a\r\nb\r\n', proposedBody: 'a\nb\n' },
    { crlfSide: 'proposed', baseBody: 'a\nb\n', proposedBody: 'a\r\nb\r\n' },
  ])('shows no changed line when only the $crlfSide body has CRLF', ({
    baseBody,
    proposedBody,
  }) => {
    const diff = buildProposedDiff({ label: '/p', baseBody, proposedBody });

    const changed = diffLines(diff).filter(
      (line) =>
        (line.startsWith('+') || line.startsWith('-')) &&
        !line.startsWith('+++') &&
        !line.startsWith('---'),
    );
    expect(changed).toEqual([]);
  });

  it('shows a changed line while keeping the unchanged one as context', () => {
    const diff = buildProposedDiff({
      label: '/p',
      baseBody: 'same\r\nold line\r\n',
      proposedBody: 'same\nnew line\n',
    });

    const lines = diffLines(diff);
    expect(lines).toContain(' same');
    expect(lines).toContain('-old line');
    expect(lines).toContain('+new line');
  });

  it('shows every line as added against an empty body', () => {
    const diff = buildProposedDiff({
      label: '/new',
      baseBody: '',
      proposedBody: 'one\ntwo\n',
    });

    const lines = diffLines(diff);
    expect(lines).toContain('+one');
    expect(lines).toContain('+two');
    expect(lines.filter((line) => /^-(?!--)/.test(line))).toEqual([]);
  });
});

describe('fetchRevisionBody', () => {
  beforeEach(() => {
    mocks.apiv3Get.mockReset();
  });

  it('returns the body of the revision', async () => {
    mocks.apiv3Get.mockResolvedValue({
      data: { revision: { body: 'hello\r\nworld' } },
    });

    const result = await fetchRevisionBody('rev-1', 'page-1');

    expect(mocks.apiv3Get).toHaveBeenCalledWith('/revisions/rev-1', {
      pageId: 'page-1',
    });
    expect(result).toEqual({ type: 'body', body: 'hello\r\nworld' });
  });

  it('returns unavailable instead of throwing when the request fails', async () => {
    mocks.apiv3Get.mockRejectedValue(new Error('gone'));

    await expect(fetchRevisionBody('rev-1', 'page-1')).resolves.toEqual({
      type: 'unavailable',
    });
  });

  it('returns unavailable when the response has no body', async () => {
    mocks.apiv3Get.mockResolvedValue({ data: { revision: {} } });

    await expect(fetchRevisionBody('rev-1', 'page-1')).resolves.toEqual({
      type: 'unavailable',
    });
  });
});
