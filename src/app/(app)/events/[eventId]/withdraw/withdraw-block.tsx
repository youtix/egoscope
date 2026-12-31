import 'server-only';

import { io } from 'next/cache';
import { notFound } from 'next/navigation';

import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { addDays, formatDate, formatDuration, now, userDay } from '@/lib/time';
import { Notice } from '@/lib/ui';
import { previewWithdrawal } from '@/lib/withdrawal';
import { sentence } from '@/lib/wording';

import { EventWithdrawal } from './withdraw-view';

import type { ReactNode } from 'react';

const DAY_MS = 86_400_000;

/**
 * Reads what the withdrawal of the event `eventId` will erase and writes its limits, the
 * fingerprint horizon in days and the day it ends for a withdrawal made now, in the owner's
 * zone (DSN-28, IHM-68, CL-DSN-07, CL-DSN-19). An event that is gone, or that never was,
 * shows the one generic page (CL-DSN-05).
 */
export async function WithdrawBlock({
  eventId,
}: Readonly<{ eventId: number }>): Promise<ReactNode> {
  // The end of the horizon is counted from the time of the request, never from a prerender.
  await io();
  const database = await getDb();
  if (!database.ok) {
    logger.error('The withdrawal of an event could not be previewed.', {
      cause: database.error.kind,
    });
    return <Notice tone="danger" message={sentence('interface.eventNotRead')} />;
  }
  const { db } = database;
  const [preview, zone] = await Promise.all([
    previewWithdrawal(db, eventId),
    getParam(db, 'display.timeZone'),
  ]);
  if (preview === null) {
    notFound();
  }
  const { description, origin, heldCase, importDraftOf, horizonDays, lines } = preview;
  const today = userDay(now(), zone);
  return (
    <EventWithdrawal
      event={{ description, origin }}
      heldCase={
        heldCase === null ? null : { isRebuilt: heldCase.isRebuilt, path: paths.case(heldCase.id) }
      }
      importDraftOf={importDraftOf}
      horizon={{
        length: formatDuration(horizonDays * DAY_MS),
        end: formatDate(addDays(today, horizonDays)),
      }}
      lines={lines}
    />
  );
}
