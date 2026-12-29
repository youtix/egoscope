import { lastExport, lastPartialExport } from '@/lib/backups';
import { listOpen } from '@/lib/incidents';
import { Card, DefinitionList, Notice } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { ExportLinks } from './export-links';
import { PastInstant } from './instants';
import { statusContext } from './queries';

import type { ReactNode } from 'react';

/**
 * The exports on the status screen (TRV-46, TRV-52, IHM-70): the last full one and the last
 * partial one, the reminder while its incident is open, hidden on Home or not, whose delay
 * the purge alone computes (TRV-54, CL-TRV-22), and the downloads under the warning of what
 * an export holds and keeps (TRV-56).
 */
export async function ExportsSection(): Promise<ReactNode> {
  const context = await statusContext();
  const [full, partial, incidents] = await Promise.all([
    lastExport(context.db),
    lastPartialExport(context.db),
    listOpen(context.db),
  ]);
  return (
    <Card title={sentence('crossCutting.statusExports')}>
      {incidents.some(({ kind }) => kind === 'export_reminder') && (
        <Notice tone="warning" message={sentence('crossCutting.statusExportReminder')} />
      )}
      <DefinitionList
        items={[
          {
            term: sentence('crossCutting.statusLastFullExport'),
            details:
              full === null ? (
                sentence('notifications.noExportYet')
              ) : (
                <PastInstant instant={full} moment={context} />
              ),
          },
          {
            term: sentence('crossCutting.statusLastPartialExport'),
            details:
              partial === null ? (
                sentence('crossCutting.statusNoPartialExport')
              ) : (
                <div className="flex flex-wrap gap-x-2">
                  <span>{valueLabel('ExportKind', partial.kind)}</span>
                  <PastInstant instant={partial.at} moment={context} />
                </div>
              ),
          },
        ]}
      />
      <p>{sentence('crossCutting.statusExportWarning')}</p>
      <p>{sentence('crossCutting.statusExportFormats')}</p>
      <ExportLinks />
    </Card>
  );
}
