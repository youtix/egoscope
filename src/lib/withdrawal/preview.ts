// What a withdrawal will erase, read before the owner confirms it (DSN-28, IHM-68): the
// event, its case, the import draft of its player, the fingerprint horizon that its limits
// name, and the withdrawal preview list of the module map (section 1.10). It writes nothing.
import 'server-only';

import { requestsOfPlayer } from '@/lib/backtests';
import { fingerprintHorizon } from '@/lib/backups';
import { getDraft } from '@/lib/drafts';
import { getEvent } from '@/lib/events';
import { isLotActive } from '@/lib/navigation';
import { get as getPlayer } from '@/lib/players';
import { caseOfEvent } from '@/lib/sensitivity';

import type { Database } from '@/lib/db';
import type { PlayerEvent } from '@/lib/events';

/** What an erasure is previewed for: a withdrawn event, or every event of a deleted player. */
export type PreviewTarget =
  Readonly<{ kind: 'event'; eventId: number }> | Readonly<{ kind: 'player'; playerId: string }>;

/**
 * What an erasure reaches in one Lot 2 area, in numbers only (CL-DSN-19, CL-DSN-23): the
 * messages already sent that mention the target; the alert sheets erased whole, and those
 * kept without the sections about it; the articles erased, and those kept for another event.
 */
export type PreviewLine =
  | Readonly<{ kind: 'messages'; sentCount: number }>
  | Readonly<{ kind: 'alertSheets'; erasedCount: number; keptCount: number }>
  | Readonly<{ kind: 'articles'; erasedCount: number; keptCount: number }>;

/** An entry of the withdrawal preview list (module map section 1.10): it reads, and writes nothing. */
export type PreviewEntry = (db: Database, target: PreviewTarget) => Promise<PreviewLine>;

/** The case that holds the event: erased with it, or rebuilt from its other events (CL-SUI-17). */
export type HeldCase = Readonly<{ id: number; isRebuilt: boolean }>;

/** What the withdrawal of an event will erase, and what its limits name (DSN-28, CL-DSN-19). */
export type WithdrawalPreview = Readonly<{
  description: string;
  origin: PlayerEvent['origin'];
  /** Null for an event that is in no case. */
  heldCase: HeldCase | null;
  /** The name of the player whose import draft will be discarded, null without one (CL-DSN-22). */
  importDraftOf: string | null;
  /** The fingerprint horizon, in whole days (CL-DSN-07). */
  horizonDays: number;
  /** What each Lot 2 area reaches: none while Lot 2 is not active. */
  lines: readonly PreviewLine[];
}>;

// The withdrawal preview list (module map section 1.10), which the preview of a player's
// deletion reads too. Each Lot 2 area's eraser task fills its slot with one import and one
// entry; tracking has none, since its cases are rebuilt and not counted (CL-DSN-23).
const LOT2_PREVIEW_ENTRIES: readonly PreviewEntry[] = [
  // notifications
  // alerts
  // detection
];

/** The case that holds the event `eventId`, rebuilt when it holds another one (CL-SUI-17). */
async function heldCaseOf(db: Database, eventId: number): Promise<HeldCase | null> {
  const held = await caseOfEvent(db, eventId);
  return held === null ? null : { id: held.id, isRebuilt: held.events.length > 1 };
}

/** The player's name when any of his backtest requests, whatever its status, has an import draft (CL-DSN-22). */
async function importDraftOf(db: Database, playerId: string): Promise<string | null> {
  const requests = await requestsOfPlayer(db, playerId);
  const drafts = await Promise.all(
    requests.map(async ({ id }) => getDraft(db, { kind: 'research_result', requestId: id })),
  );
  if (drafts.every((draft) => draft === null)) {
    return null;
  }
  const player = await getPlayer(db, playerId);
  return player?.displayName ?? null;
}

/**
 * The internal form of `previewWithdrawal`, over the preview list `entries`, which it reads
 * only while Lot 2 is active.
 */
export async function previewWith(
  db: Database,
  eventId: number,
  entries: readonly PreviewEntry[],
): Promise<WithdrawalPreview | null> {
  const event = await getEvent(db, eventId);
  if (event === null) {
    return null;
  }
  const [heldCase, draftOf, horizonDays, lines] = await Promise.all([
    heldCaseOf(db, eventId),
    importDraftOf(db, event.playerId),
    fingerprintHorizon(db),
    Promise.all(
      (isLotActive(2) ? entries : []).map(async (entry) => entry(db, { kind: 'event', eventId })),
    ),
  ]);
  return {
    description: event.description,
    origin: event.origin,
    heldCase,
    importDraftOf: draftOf,
    horizonDays,
    lines,
  };
}

/**
 * What the withdrawal of the event `eventId` will erase, for the screen that asks the owner
 * to confirm it (DSN-28, IHM-68, CL-DSN-19): the event, its case or its part in it
 * (CL-SUI-17), the import draft of any of its player's backtest requests (CL-DSN-22), the
 * fingerprint horizon in days (CL-DSN-07) and, once Lot 2 is active, what the messages, the
 * alert sheets and the articles lose, in numbers (CL-DSN-23). Null for an event that is
 * gone, whatever the cause (CL-DSN-05). It writes nothing.
 */
export async function previewWithdrawal(
  db: Database,
  eventId: number,
): Promise<WithdrawalPreview | null> {
  return previewWith(db, eventId, LOT2_PREVIEW_ENTRIES);
}
