import { notFound } from 'next/navigation';

import { guardScreen, paths } from '@/lib/navigation';
import { formatZoneStatement } from '@/lib/time';
import { PageHeader } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { HistoricalEditBlock } from './historical-edit-block';
import { correctEventAction } from './historical-edit-block-actions';
import { eventIdOf } from './historical-edit-fields';
import { readEventEdit } from './historical-edit-queries';

import type { ReactNode } from 'react';

/**
 * /events/[eventId]/edit, the correction of an event (module map section 3.3; IMP-32,
 * ADR 0015, CL-IHM-21): the zone in use stated once (CL-IHM-04), the historical-edit
 * block of a historical or calendar-derived event, and the Lot 2 block of a detected one.
 * A segment that names no event, or an event that no longer exists, shows the one generic
 * page (CL-IHM-19).
 */
export default async function CorrectEventPage({
  params,
}: Readonly<PageProps<'/events/[eventId]/edit'>>): Promise<ReactNode> {
  const { eventId: segment } = await params;
  const eventId = eventIdOf(segment) ?? notFound();
  await guardScreen(paths.correctEvent(eventId));
  const { edit, zone } = (await readEventEdit(eventId)) ?? notFound();
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={sentence('interface.correctEvent')}
        description={formatZoneStatement(zone)}
      />
      <HistoricalEditBlock edit={edit} action={correctEventAction.bind(null, { eventId, zone })} />

      {/* --- Slot: detected-edit-block.tsx (Lot 2), which the collection-detection area adds --- */}
    </div>
  );
}
