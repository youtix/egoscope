import 'server-only';

import { io } from 'next/cache';
import { notFound } from 'next/navigation';

import { getDb } from '@/lib/db';
import { now } from '@/lib/time';

import { AlertSheet } from './alert-sheet';
import { readAlertSheet } from './queries';

import type { ReactNode } from 'react';

/**
 * The alert sheet `sheetId`, read at the time of the request, which its time remaining
 * before tip-off counts from (IHM-34, ALE-15). A number that no sheet has shows "This item
 * no longer exists" (CL-IHM-19).
 */
export async function SheetBlock({ sheetId }: Readonly<{ sheetId: number }>): Promise<ReactNode> {
  await io();
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The alert sheet page cannot reach the database: ${database.error.kind}.`);
  }
  const view = await readAlertSheet(database.db, sheetId);
  if (view === null) {
    notFound();
  }
  return <AlertSheet view={view} now={now()} />;
}
