// What the withdrawal's form and its Server Action share (DSN-28, IHM-68): the target that
// the page binds to the action, and what the action answers. A plain module, so that the
// client component reads nothing of the server.
import { z } from 'zod';

import type { ActionState } from '@/lib/result';
import type { DeletionOutcome } from '@/lib/withdrawal';
import type { Route } from 'next';

/** The event that the owner confirmed: an identifier of an `events` row. */
export const WITHDRAWAL_TARGET = z.int32().positive();

/** An event was withdrawn: what the screen shows from memory and nothing stores (CL-TEL-09). */
type Withdrawn = Readonly<{
  status: 'withdrawn';
  /** What became of the Telegram messages (TEL-38, CL-DSN-13). */
  outcome: DeletionOutcome;
  /** The owner's time zone, in which the result writes when each message left was sent. */
  zone: string;
  /** The address of the event's player, which the result leads to without naming him. */
  playerPath: Route<`/players/${string}`>;
}>;

/** What the withdrawal screen shows after an attempt: nothing yet, why nothing was withdrawn, or the result. */
export type WithdrawalState = Extract<ActionState, { status: 'idle' | 'failed' }> | Withdrawn;
