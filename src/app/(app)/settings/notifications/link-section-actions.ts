'use server';

import { refresh } from 'next/cache';
import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { logger } from '@/lib/log';
import { paths } from '@/lib/navigation';
import { unlink } from '@/lib/notifications';
import { sentence } from '@/lib/wording';

import type { UnlinkState } from './link-section-state';

/**
 * Unlinks Telegram, which stops all sending (TEL-30, CL-TEL-20), then has the section read
 * again, also when another device had unlinked it already. A device without an open session
 * is sent back to the screen, whose guard asks for a login, before the database is opened: a
 * Server Action is a public endpoint (TRV-58, module map section 1.5). A database that cannot
 * be reached leaves the link as it was, which the answer says, the kind of the error alone
 * logged (TRV-64).
 */
export async function unlinkAction(): Promise<UnlinkState> {
  const session = await requireSession(paths.notifications());
  if (!session.ok) {
    redirect(paths.notifications());
  }
  const database = await getDb();
  if (!database.ok) {
    logger.error('Telegram could not be unlinked.', { cause: database.error.kind });
    return { message: sentence('interface.telegramUnlinkNotDone') };
  }
  const unlinked = await unlink(database.db);
  refresh();
  return {
    notice: sentence(
      unlinked.ok ? 'interface.telegramUnlinked' : 'interface.telegramAlreadyUnlinked',
    ),
  };
}
