import type { JSX } from 'react';
import { useTranslation } from 'next-i18next';

import { useCapabilityLabels } from '../use-capability-labels';

// Wire values are typed loosely on purpose: the proxy may return a platform,
// capability or level this build has never heard of, and it must still render.
export type CapabilityReportTableProps = {
  readonly report: {
    readonly platforms: ReadonlyArray<{
      readonly platform: string;
      readonly capabilities: ReadonlyArray<{
        readonly capability: string;
        readonly level: string;
        readonly substitute: string | null;
      }>;
    }>;
  };
};

export const CapabilityReportTable = ({
  report,
}: CapabilityReportTableProps): JSX.Element => {
  const { t } = useTranslation('admin');
  const { describePlatform, describeCapability, describeCapabilityLevel } =
    useCapabilityLabels();

  const rows = report.platforms.flatMap((platformEntry, platformIndex) =>
    platformEntry.capabilities.map((cap, capabilityIndex) => ({
      key: `${platformIndex}-${platformEntry.platform}-${capabilityIndex}-${cap.capability}`,
      platform: describePlatform(platformEntry.platform),
      capability: describeCapability(cap.capability),
      level: describeCapabilityLevel(cap.level),
      substitute: cap.substitute,
    })),
  );

  return (
    <table className="table table-sm table-bordered mb-0">
      <thead>
        <tr>
          <th>{t('chat_integration.capability_table.platform')}</th>
          <th>{t('chat_integration.capability_table.capability')}</th>
          <th>{t('chat_integration.capability_table.level')}</th>
          <th>{t('chat_integration.capability_table.alternative')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.length === 0 ? (
          <tr>
            <td colSpan={4} className="text-muted">
              {t('chat_integration.capability_table.empty')}
            </td>
          </tr>
        ) : (
          rows.map((row) => (
            <tr key={row.key} data-testid="grw-chat-integration-capability-row">
              <td>{row.platform}</td>
              <td>{row.capability}</td>
              <td>{row.level}</td>
              <td>{row.substitute ?? '—'}</td>
            </tr>
          ))
        )}
      </tbody>
    </table>
  );
};
