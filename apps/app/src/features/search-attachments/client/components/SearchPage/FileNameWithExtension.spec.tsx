import { render, screen } from '@testing-library/react';

import { FileNameWithExtension } from './FileNameWithExtension';

describe('FileNameWithExtension', () => {
  it('shows the stem and the extension, with the full name as the title', () => {
    render(<FileNameWithExtension originalName="quarterly report.pdf" />);

    expect(screen.getByText('quarterly report')).toBeInTheDocument();
    expect(screen.getByText('.pdf')).toBeInTheDocument();
    expect(screen.getByTitle('quarterly report.pdf')).toBeInTheDocument();
  });

  it('splits only at the last dot', () => {
    render(<FileNameWithExtension originalName="a.b.tar.gz" />);

    expect(screen.getByText('a.b.tar')).toBeInTheDocument();
    expect(screen.getByText('.gz')).toBeInTheDocument();
  });

  it('shows a name without an extension as it is', () => {
    const { container } = render(
      <FileNameWithExtension originalName="README" />,
    );

    expect(screen.getByText('README')).toBeInTheDocument();
    expect(screen.getByTitle('README')).toBeInTheDocument();
    expect(container.textContent).toBe('README');
  });
});
