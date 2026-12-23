import { render } from '@testing-library/react';

import type { ISnippetSegment } from '../../../interfaces/attachment-search';
import { SnippetSegments } from './SnippetSegments';

describe('SnippetSegments', () => {
  it('wraps only the highlighted segments in <mark>', () => {
    const segments: ISnippetSegment[] = [
      { text: 'before ', highlighted: false },
      { text: 'hit', highlighted: true },
      { text: ' after', highlighted: false },
    ];

    const { container } = render(<SnippetSegments segments={segments} />);

    const marks = container.querySelectorAll('mark');
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent).toBe('hit');
    expect(container.textContent).toBe('before hit after');
  });

  it.each([
    '<script>alert(1)</script>',
    '<img src=x onerror="alert(1)">',
  ])('shows %s literally and does not turn it into an element', (payload) => {
    const segments: ISnippetSegment[] = [
      { text: payload, highlighted: false },
      { text: payload, highlighted: true },
    ];

    const { container } = render(<SnippetSegments segments={segments} />);

    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toBe(`${payload}${payload}`);
  });
});
