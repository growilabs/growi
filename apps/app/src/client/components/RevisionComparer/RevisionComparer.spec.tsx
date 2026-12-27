// @vitest-environment happy-dom

import type { ComponentProps } from 'react';
import type { IRevisionHasId } from '@growi/core';
import { fireEvent, render, screen } from '@testing-library/react';
import { mock } from 'vitest-mock-extended';

import type { RevisionDiff } from '../PageHistory/RevisionDiff';
import { RevisionComparer } from './RevisionComparer';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('next/dynamic', () => ({
  default:
    () =>
    ({ isWordWrapEnabled }: ComponentProps<typeof RevisionDiff>) => (
      <div data-testid="revision-diff" data-word-wrap={isWordWrapEnabled} />
    ),
}));

const renderComparer = (sourceId = 'rev1', targetId = 'rev2') =>
  render(
    <RevisionComparer
      sourceRevision={mock<IRevisionHasId>({ _id: sourceId })}
      targetRevision={mock<IRevisionHasId>({ _id: targetId })}
      currentPageId="page-id"
      currentPagePath="/path"
      onClose={vi.fn()}
    />,
  );

const wordWrapButton = () =>
  screen.getByRole('button', { name: 'page_history.wrap_long_lines' });

const isDiffWrapped = () =>
  screen.getByTestId('revision-diff').getAttribute('data-word-wrap');

describe('RevisionComparer word wrap toggle', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('does not wrap the diff until the button is pressed', () => {
    renderComparer();

    expect(wordWrapButton()).toHaveAttribute('aria-pressed', 'false');
    expect(isDiffWrapped()).toBe('false');
  });

  it('wraps the diff when pressed and restores it when pressed again', () => {
    renderComparer();

    fireEvent.click(wordWrapButton());
    expect(wordWrapButton()).toHaveAttribute('aria-pressed', 'true');
    expect(isDiffWrapped()).toBe('true');

    fireEvent.click(wordWrapButton());
    expect(wordWrapButton()).toHaveAttribute('aria-pressed', 'false');
    expect(isDiffWrapped()).toBe('false');
  });

  it('keeps the choice the next time the comparer is opened', () => {
    const { unmount } = renderComparer();
    fireEvent.click(wordWrapButton());
    unmount();

    renderComparer();

    expect(wordWrapButton()).toHaveAttribute('aria-pressed', 'true');
    expect(isDiffWrapped()).toBe('true');
  });

  it('stays unwrapped the next time when the choice was turned back off', () => {
    const { unmount } = renderComparer();
    fireEvent.click(wordWrapButton());
    fireEvent.click(wordWrapButton());
    unmount();

    renderComparer();

    expect(wordWrapButton()).toHaveAttribute('aria-pressed', 'false');
    expect(isDiffWrapped()).toBe('false');
  });

  it('shows the diff unwrapped and still toggles when storage cannot be read', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });

    renderComparer();
    expect(isDiffWrapped()).toBe('false');

    fireEvent.click(wordWrapButton());
    expect(wordWrapButton()).toHaveAttribute('aria-pressed', 'true');
    expect(isDiffWrapped()).toBe('true');
  });

  it('still toggles when the choice cannot be saved', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    renderComparer();

    fireEvent.click(wordWrapButton());
    expect(isDiffWrapped()).toBe('true');

    fireEvent.click(wordWrapButton());
    expect(isDiffWrapped()).toBe('false');
  });

  it('offers no toggle when there is no diff to show', () => {
    renderComparer('rev1', 'rev1');

    expect(
      screen.queryByRole('button', { name: 'page_history.wrap_long_lines' }),
    ).not.toBeInTheDocument();
  });
});
