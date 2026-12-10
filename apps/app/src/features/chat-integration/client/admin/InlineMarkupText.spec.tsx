import { cleanup, render } from '@testing-library/react';

import { InlineMarkupText } from './InlineMarkupText';

describe('InlineMarkupText', () => {
  afterEach(cleanup);

  it('shows <code> in the string as a code element, not as literal tags', () => {
    const { container } = render(
      <InlineMarkupText text="Run <code>unregister</code> first." />,
    );

    expect(container.querySelector('code')?.textContent).toBe('unregister');
    expect(container.textContent).toBe('Run unregister first.');
  });
});
