// @vitest-environment happy-dom

import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import type { AttachmentRebuildState } from '../../utils/attachment-rebuild-state';
import { AttachmentRebuildOption } from './AttachmentRebuildOption';

// Render i18n keys verbatim so assertions target which message is shown, not its copy.
vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, values?: { processed?: number; total?: number }) =>
      values?.processed != null
        ? `${key}:${values.processed}/${values.total}`
        : key,
  }),
}));

const K = 'attachment_full_text_search.rebuild';

const renderOption = (
  state: AttachmentRebuildState,
  props: { includeAttachments?: boolean; disabled?: boolean } = {},
) => {
  const onChange = vi.fn();
  render(
    <AttachmentRebuildOption
      includeAttachments={props.includeAttachments ?? true}
      onChange={onChange}
      disabled={props.disabled ?? false}
      state={state}
    />,
  );
  return { onChange };
};

describe('AttachmentRebuildOption', () => {
  describe('state display', () => {
    const cases: {
      name: string;
      state: AttachmentRebuildState;
      shown: string[];
      hidden: string[];
    }[] = [
      {
        name: 'idle',
        state: { phase: 'idle' },
        shown: [],
        hidden: [
          `${K}.progress`,
          `${K}.completed`,
          `${K}.failed`,
          `${K}.in_progress`,
        ],
      },
      {
        name: 'requested',
        state: { phase: 'requested' },
        shown: [],
        hidden: [
          `${K}.progress`,
          `${K}.completed`,
          `${K}.failed`,
          `${K}.in_progress`,
        ],
      },
      {
        name: 'pagePhase',
        state: { phase: 'pagePhase' },
        shown: [],
        hidden: [
          `${K}.progress`,
          `${K}.completed`,
          `${K}.failed`,
          `${K}.in_progress`,
        ],
      },
      {
        name: 'attachmentPhase',
        state: { phase: 'attachmentPhase', count: 3, totalCount: 10 },
        shown: [`${K}.progress:3/10`],
        hidden: [`${K}.completed:3/10`, `${K}.failed`, `${K}.in_progress`],
      },
      {
        name: 'completed',
        state: { phase: 'completed', count: 10, totalCount: 10 },
        shown: [`${K}.completed:10/10`],
        hidden: [`${K}.progress:10/10`, `${K}.failed`, `${K}.in_progress`],
      },
      {
        name: 'failed (notify)',
        state: { phase: 'failed', notify: true },
        shown: [`${K}.failed`],
        hidden: [`${K}.in_progress`],
      },
      {
        name: 'failed (page phase failure)',
        state: { phase: 'failed', notify: false },
        shown: [`${K}.failed`],
        hidden: [`${K}.in_progress`],
      },
      {
        name: 'busyElsewhere',
        state: { phase: 'busyElsewhere' },
        shown: [`${K}.in_progress`],
        hidden: [`${K}.failed`, `${K}.progress`, `${K}.completed`],
      },
    ];

    it.each(cases)('$name', ({ state, shown, hidden }) => {
      renderOption(state);
      for (const text of shown) {
        expect(screen.getByText(text)).toBeInTheDocument();
      }
      for (const text of hidden) {
        expect(screen.queryByText(text)).not.toBeInTheDocument();
      }
    });

    it('shows a preparing message, not "0 / 0" or the busy message, right after the page phase finished', () => {
      renderOption({ phase: 'attachmentPhase', count: 0, totalCount: 0 });
      expect(screen.queryByText(`${K}.progress:0/0`)).not.toBeInTheDocument();
      expect(screen.queryByText(`${K}.in_progress`)).not.toBeInTheDocument();
      const preparing = screen.getByText(`${K}.preparing_attachments`);
      expect(preparing).toBeInTheDocument();
      const bar = screen.getByRole('progressbar');
      expect(bar).toHaveAttribute(
        'aria-valuetext',
        `${K}.preparing_attachments`,
      );
      expect(bar).toHaveAttribute('aria-labelledby', preparing.id);
    });

    it('labels the bar with the progress text and reports value and max', () => {
      renderOption({ phase: 'attachmentPhase', count: 3, totalCount: 10 });
      const bar = screen.getByRole('progressbar');
      expect(bar).toHaveAttribute('aria-valuenow', '3');
      expect(bar).toHaveAttribute('aria-valuemax', '10');
      expect(bar).toHaveAttribute(
        'aria-labelledby',
        screen.getByText(`${K}.progress:3/10`).id,
      );
    });

    it('reports a full bar when completed', () => {
      renderOption({ phase: 'completed', count: 10, totalCount: 10 });
      const bar = screen.getByRole('progressbar');
      expect(bar).toHaveAttribute('aria-valuenow', '10');
      expect(bar).toHaveAttribute('aria-valuemax', '10');
    });

    it('clamps a count above the total', () => {
      renderOption({ phase: 'attachmentPhase', count: 12, totalCount: 10 });
      expect(screen.getByText(`${K}.progress:10/10`)).toBeInTheDocument();
      expect(screen.getByRole('progressbar')).toHaveAttribute(
        'aria-valuenow',
        '10',
      );
    });

    it('shows the completed text without a bar when nothing was indexable', () => {
      renderOption({ phase: 'completed', count: 0, totalCount: 0 });
      expect(screen.getByText(`${K}.completed:0/0`)).toBeInTheDocument();
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    });

    it('shows the count once the total is known, even when nothing is processed yet', () => {
      renderOption({ phase: 'attachmentPhase', count: 0, totalCount: 5 });
      expect(screen.getByText(`${K}.progress:0/5`)).toBeInTheDocument();
    });
  });

  describe('checkbox', () => {
    it.each([true, false])('reflects includeAttachments=%s', (value) => {
      renderOption({ phase: 'idle' }, { includeAttachments: value });
      const checkbox = screen.getByRole('checkbox', {
        name: `${K}.include_attachments`,
      });
      if (value) {
        expect(checkbox).toBeChecked();
      } else {
        expect(checkbox).not.toBeChecked();
      }
    });

    it.each([true, false])('calls onChange(!%s) on click', async (value) => {
      const { onChange } = renderOption(
        { phase: 'idle' },
        { includeAttachments: value },
      );
      await userEvent.click(
        screen.getByRole('checkbox', { name: `${K}.include_attachments` }),
      );
      expect(onChange).toHaveBeenCalledExactlyOnceWith(!value);
    });

    it('is disabled when disabled is set and does not call onChange', async () => {
      const { onChange } = renderOption({ phase: 'idle' }, { disabled: true });
      const checkbox = screen.getByRole('checkbox', {
        name: `${K}.include_attachments`,
      });
      expect(checkbox).toBeDisabled();
      await userEvent.click(checkbox);
      expect(onChange).not.toHaveBeenCalled();
    });
  });
});
