import 'server-only';

import { entityKind } from 'drizzle-orm';

import type { Transaction } from './transaction';
import type { Database } from './types';

/** The rollback error of another copy of drizzle-orm, known by its kind alone. */
class OtherCopyRollbackError extends Error {
  static readonly [entityKind] = 'TransactionRollbackError';
}

/** Signals a rollback as a driver of another copy of drizzle-orm does. */
function rollbackOfAnotherCopy(): never {
  throw new OtherCopyRollbackError('Rollback');
}

/**
 * From now on, every transaction that `db` opens, and every savepoint opened inside it,
 * signals its rollback with the error of another copy of drizzle-orm, as a production
 * build does when the copy that opened the database is not the one of the code that uses
 * it: a save refused there must still answer its refusal (CL-IHM-18). Only tests call it,
 * on a database of their own, since it restores nothing. The transactions stay the
 * driver's own objects.
 */
export function signalRollbacksAsAnotherCopy(db: Database | Transaction): void {
  const opener: Database = db;
  const open = opener.transaction.bind(opener);
  const transaction: Database['transaction'] = async (work, config) =>
    open(async (tx) => {
      Object.defineProperty(tx, 'rollback', { value: rollbackOfAnotherCopy });
      signalRollbacksAsAnotherCopy(tx);
      return work(tx);
    }, config);
  Object.defineProperty(db, 'transaction', { value: transaction });
}
