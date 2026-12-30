import 'server-only';

import { backups } from '@/lib/db';

import type { BackupStorageError } from '@/lib/backup-storage';
import type { Database } from '@/lib/db';
import type { Deferred } from '@/lib/quotas';
import type { SQL } from 'drizzle-orm';

/**
 * Whether a listing that failed with `error` is that of the first pass of an installation
 * (TRV-45, TRV-50, CL-TRV-04): it found no container, which only a backup creates, and the
 * register holds no stored backup, the rows that `stored` selects. Nothing is then stored
 * and nothing is expected, so there is nothing to prune.
 */
export async function isFirstPass(
  db: Database,
  error: BackupStorageError | Deferred,
  stored: SQL | undefined,
): Promise<boolean> {
  if (error.kind !== 'not_found') {
    return false;
  }
  const [row] = await db.select({ id: backups.id }).from(backups).where(stored).limit(1);
  return row === undefined;
}
