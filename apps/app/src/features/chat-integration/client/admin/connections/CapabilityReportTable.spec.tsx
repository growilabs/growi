import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import {
  CapabilityReportTable,
  type CapabilityReportTableProps,
} from './CapabilityReportTable';

const KEY = 'chat_integration.capability_table';

type Report = CapabilityReportTableProps['report'];

const rows = () =>
  screen.queryAllByTestId('grw-chat-integration-capability-row');
const cellTexts = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent);

describe('CapabilityReportTable', () => {
  it('renders the column headings from keys', () => {
    const report: Report = { platforms: [] };
    render(<CapabilityReportTable report={report} />);

    for (const name of ['platform', 'capability', 'level', 'alternative']) {
      expect(
        screen.getByRole('columnheader', { name: `${KEY}.${name}` }),
      ).toBeInTheDocument();
    }
  });

  it('renders known platform, capability and level as their label keys', () => {
    const report: Report = {
      platforms: [
        {
          platform: 'slack',
          capabilities: [
            { capability: 'modal', level: 'full', substitute: null },
            {
              capability: 'ephemeralMessage',
              level: 'degraded',
              substitute: null,
            },
          ],
        },
      ],
    };
    render(<CapabilityReportTable report={report} />);

    const [first, second] = rows();
    expect(cellTexts(first).slice(0, 3)).toEqual([
      'chat_integration.platform.slack',
      'chat_integration.capability.modal',
      'chat_integration.capability_level.full',
    ]);
    expect(cellTexts(second).slice(0, 3)).toEqual([
      'chat_integration.platform.slack',
      'chat_integration.capability.ephemeral_message',
      'chat_integration.capability_level.degraded',
    ]);
  });

  it('keeps rows with unknown platform, capability and level, showing raw values', () => {
    const report: Report = {
      platforms: [
        {
          platform: 'line',
          capabilities: [
            { capability: 'holograms', level: 'quantum', substitute: null },
          ],
        },
        {
          platform: 'slack',
          capabilities: [
            { capability: 'modal', level: 'full', substitute: null },
            { capability: 'telepathy', level: 'full', substitute: null },
            { capability: 'card', level: 'partial-ish', substitute: null },
          ],
        },
      ],
    };
    render(<CapabilityReportTable report={report} />);

    expect(rows()).toHaveLength(4);
    expect(cellTexts(rows()[0]).slice(0, 3)).toEqual([
      'line',
      'holograms',
      'quantum',
    ]);
    expect(cellTexts(rows()[2])[1]).toBe('telepathy');
    expect(cellTexts(rows()[3])[2]).toBe('partial-ish');
  });

  it('keeps duplicate rows instead of deduplicating them', () => {
    const entry = { capability: 'mystery', level: 'full', substitute: null };
    const report: Report = {
      platforms: [
        { platform: 'slack', capabilities: [entry, entry] },
        { platform: 'slack', capabilities: [entry] },
      ],
    };
    render(<CapabilityReportTable report={report} />);

    expect(rows()).toHaveLength(3);
  });

  it('shows the alternative sentence verbatim, as text rather than markup', () => {
    const sentence = 'Use <b>/growi</b> instead & "quote" it';
    const report: Report = {
      platforms: [
        {
          platform: 'discord',
          capabilities: [
            { capability: 'modal', level: 'degraded', substitute: sentence },
            { capability: 'card', level: 'full', substitute: null },
          ],
        },
      ],
    };
    render(<CapabilityReportTable report={report} />);

    const [withSubstitute, withoutSubstitute] = rows();
    expect(cellTexts(withSubstitute)[3]).toBe(sentence);
    expect(within(withSubstitute).queryByText('growi')).toBeNull();
    expect(cellTexts(withoutSubstitute)[3]).not.toBe(sentence);
  });

  it('keeps the order in which the proxy returned the rows', () => {
    const report: Report = {
      platforms: [
        {
          platform: 'teams',
          capabilities: [
            { capability: 'zzz', level: 'full', substitute: null },
            { capability: 'aaa', level: 'full', substitute: null },
          ],
        },
        {
          platform: 'slack',
          capabilities: [
            { capability: 'mmm', level: 'full', substitute: null },
          ],
        },
      ],
    };
    render(<CapabilityReportTable report={report} />);

    expect(rows().map((row) => cellTexts(row)[1])).toEqual([
      'zzz',
      'aaa',
      'mmm',
    ]);
  });

  it('renders an empty report as a notice without crashing or data rows', () => {
    const report: Report = { platforms: [] };
    render(<CapabilityReportTable report={report} />);

    expect(rows()).toHaveLength(0);
    expect(screen.getByText(`${KEY}.empty`)).toBeInTheDocument();
  });

  it('treats a platform with no capabilities as no rows', () => {
    const report: Report = {
      platforms: [{ platform: 'slack', capabilities: [] }],
    };
    render(<CapabilityReportTable report={report} />);

    expect(rows()).toHaveLength(0);
    expect(screen.getByText(`${KEY}.empty`)).toBeInTheDocument();
  });
});
