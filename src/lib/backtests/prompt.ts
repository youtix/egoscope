// The research prompt of a request (BKT-20 to BKT-22): produced from the current sheets
// of its requested types when the request is created, produced again under the same
// reference when an edit changes it, and the copies and shares that hand it to the
// research tool, which the "backtest in progress" banner follows (IHM-40, CL-BKT-12,
// CL-IHM-13). Nothing here calls the research tool: the owner pastes its result (VUE-07).
import 'server-only';

import { and, eq } from 'drizzle-orm';

import { buildPrompt } from '@/lib/ai-exchange';
import { backtestRequests, backtestRequestTypes, followedPlayers } from '@/lib/db';
import { firstNbaGame } from '@/lib/games';
import { record } from '@/lib/journal';
import { getParam, getUiSetting, setUiSetting } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { validatedSheets } from '@/lib/taxonomy';
import { now, userDay } from '@/lib/time';

import type { Reader } from './request-reads';
import type { PromptPeriod, PromptTypeSheet, ResearchPromptInput } from '@/lib/ai-exchange';
import type { Transaction } from '@/lib/db';
import type { UiSetting } from '@/lib/params';
import type { ChangedElsewhere, Result } from '@/lib/result';
import type { ValidatedSheet } from '@/lib/taxonomy';

/**
 * A requested type of a request with the current sheet of its type, which its prompt
 * sends whole (TAX-33, CL-TAX-06), and its period, both days included (BKT-08, BKT-09).
 */
export type SheetedType = Readonly<{
  sheet: ValidatedSheet;
  /** An ISO date, or null from his first NBA game while its date is unknown (BKT-08). */
  periodStartOn: string | null;
  periodEndOn: string;
}>;

/** What the prompt of a request is produced from (BKT-12, BKT-20, BKT-22). */
export type PromptSubject = Readonly<{
  reference: string;
  /** The owner's day the prompt is produced on, an ISO date (CL-BKT-10). */
  today: string;
  player: ResearchPromptInput['player'];
  /** Its requested types, one at least. */
  types: readonly SheetedType[];
}>;

/**
 * What the owner's gesture did with a prompt (CL-BKT-12): Copy wrote it to the
 * clipboard, the share sheet reported it shared, or the owner canceled the share.
 */
export type PromptCopyOutcome = 'copied' | 'shared' | 'share_canceled';

/** Why a copy was not recorded: no request has that identifier. */
export type CopyRefusal = 'request_not_found';

// The interface setting that keeps the instant the owner hid the banner (CL-IHM-13).
const BANNER_HIDDEN_AT = 'inProgressBannerHiddenAt';

/** The earlier of two ISO dates, which compare as written (CL-IMP-09). */
const earlier = (one: string, other: string): string => (other < one ? other : one);

/** The later of two ISO dates. */
const later = (one: string, other: string): string => (other > one ? other : one);

/**
 * The period that the requested types span together (05 « Période globale »): the
 * earliest start, an unknown one being his first NBA game and so the earliest, to the
 * latest end.
 */
function overallPeriod([first, ...others]: readonly SheetedType[]): PromptPeriod {
  if (first === undefined) {
    throw new Error('producePrompt: a request researches one type at least (CL-BKT-03)');
  }
  let { periodStartOn: startOn, periodEndOn: endOn } = first;
  for (const { periodStartOn, periodEndOn } of others) {
    startOn = startOn === null || periodStartOn === null ? null : earlier(startOn, periodStartOn);
    endOn = later(endOn, periodEndOn);
  }
  return { startOn, endOn };
}

/**
 * A validated sheet as the prompt sends it whole (TAX-33). The served dating rule already
 * ends with the sheet's coverage-threshold sentence (CL-TAX-14), so the threshold is not
 * given again, which would write the sentence twice.
 */
function promptSheet(sheet: ValidatedSheet): PromptTypeSheet {
  return {
    id: sheet.id,
    name: sheet.name,
    definition: sheet.definition,
    inclusionCriteria: sheet.inclusionCriteria,
    exclusionCriteria: sheet.exclusionCriteria,
    datingRule: sheet.datingRule,
    knownInAdvance: sheet.knownInAdvance,
    isCalendarDerived: sheet.calendarDerivation !== null,
    coverageThreshold: null,
    genericExample: sheet.genericExample,
  };
}

/**
 * The research prompt of `subject`, every placeholder filled (BKT-12, BKT-20 to BKT-22):
 * each requested type's current sheet and period, the request's overall period and the
 * limits in force, the maximum description length and the maximum number of sources per
 * event (DSN-20, H-BKT-09). Throws for a calendar-derived type, which no request
 * researches (CL-BKT-03).
 */
export async function producePrompt(db: Reader, subject: PromptSubject): Promise<string> {
  const built = buildPrompt({
    reference: subject.reference,
    today: subject.today,
    player: subject.player,
    overallPeriod: overallPeriod(subject.types),
    requestedTypes: subject.types.map(({ sheet, periodStartOn, periodEndOn }) => ({
      sheet: promptSheet(sheet),
      period: { startOn: periodStartOn, endOn: periodEndOn },
    })),
    maxTextLength: await getParam(db, 'events.maxDescriptionLength'),
    maxSources: await getParam(db, 'backtests.maxSourcesPerEvent'),
  });
  if (!built.ok) {
    throw new Error(`No request researches ${built.error.eventTypeIds.join(', ')} (CL-BKT-03).`);
  }
  return built.prompt;
}

/** The request's reference and player, or a bug: the edits regenerate a request they hold. */
async function requestOf(tx: Transaction, requestId: number) {
  const [row] = await tx
    .select({
      reference: backtestRequests.reference,
      playerId: followedPlayers.id,
      displayName: followedPlayers.displayName,
    })
    .from(backtestRequests)
    .innerJoin(followedPlayers, eq(followedPlayers.id, backtestRequests.playerId))
    .where(eq(backtestRequests.id, requestId));
  if (row === undefined) {
    throw new Error(`regeneratePrompt: no request ${String(requestId)}`);
  }
  return row;
}

/**
 * The requested types of the request, each with its type's current sheet (CL-TAX-06), in
 * the order of the taxonomy, as at the creation.
 */
async function requestedTypes(tx: Transaction, requestId: number): Promise<readonly SheetedType[]> {
  const rows = await tx
    .select({
      eventTypeId: backtestRequestTypes.eventTypeId,
      periodStartOn: backtestRequestTypes.periodStartOn,
      periodEndOn: backtestRequestTypes.periodEndOn,
    })
    .from(backtestRequestTypes)
    .where(
      and(
        eq(backtestRequestTypes.backtestRequestId, requestId),
        eq(backtestRequestTypes.isRequested, true),
      ),
    );
  const sheets = await validatedSheets(tx, 'research_prompt');
  const stale = rows.find(({ eventTypeId }) => sheets.every((sheet) => sheet.id !== eventTypeId));
  if (stale !== undefined) {
    throw new Error(
      `regeneratePrompt: ${stale.eventTypeId} is no longer a validated research type`,
    );
  }
  const periods = new Map(rows.map(({ eventTypeId, ...period }) => [eventTypeId, period]));
  return sheets.flatMap((sheet) => {
    const period = periods.get(sheet.id);
    return period === undefined ? [] : { sheet, ...period };
  });
}

/**
 * Produces the prompt of a request again, inside the caller's transaction, under its
 * reference, which never changes (BKT-12, BKT-15, BKT-20, CL-BKT-08 step 7): from the
 * periods its types now have and the current sheet of each requested type, whose version
 * the request then records (CL-TAX-06), dated the owner's day (CL-BKT-10) and produced
 * now, which makes an earlier copy stale. A planned type that a reduction took out keeps
 * its version and stays out of the prompt (CL-BKT-07). The edit that calls it saves the
 * request and its row version; a requested type that is no longer a validated research
 * type is a bug, since an update takes such types out first (CL-BKT-08 step 2).
 */
export async function regeneratePrompt(tx: Transaction, requestId: number): Promise<void> {
  const request = await requestOf(tx, requestId);
  const types = await requestedTypes(tx, requestId);
  const at = now();
  const firstGame = await firstNbaGame(tx, request.playerId);
  const promptText = await producePrompt(tx, {
    reference: request.reference,
    today: userDay(at, await getParam(tx, 'display.timeZone')),
    player: {
      id: request.playerId,
      displayName: request.displayName,
      firstNbaGameOn: firstGame?.firstNbaGameOn ?? null,
    },
    types,
  });
  await tx
    .update(backtestRequests)
    .set({ promptText, promptProducedAt: new Date(at) })
    .where(eq(backtestRequests.id, requestId));
  await Promise.all(
    types.map(async ({ sheet }) =>
      tx
        .update(backtestRequestTypes)
        .set({ sheetVersionNumber: sheet.versionNumber })
        .where(
          and(
            eq(backtestRequestTypes.backtestRequestId, requestId),
            eq(backtestRequestTypes.eventTypeId, sheet.id),
          ),
        ),
    ),
  );
}

/**
 * Records that the owner handed the prompt of a request, whatever its status, to his
 * research tool (BKT-20, CL-BKT-12): a Copy whose clipboard write succeeded or a Share
 * that the share sheet reported done sets its last-copied instant to now, which shows
 * the banner again (CL-IHM-13), and is journaled with the request as its only reference
 * (CL-TRV-10); a canceled share records nothing. The screen calls it online only, a copy
 * made offline being recorded nowhere (CL-IHM-14).
 */
export async function recordPromptCopied(
  tx: Transaction,
  requestId: number,
  outcome: PromptCopyOutcome,
): Promise<Result<undefined, CopyRefusal>> {
  if (outcome === 'share_canceled') {
    return ok(undefined);
  }
  const copied = await tx
    .update(backtestRequests)
    .set({ lastCopiedAt: new Date(now()) })
    .where(eq(backtestRequests.id, requestId))
    .returning({ id: backtestRequests.id });
  if (copied.length === 0) {
    return err('request_not_found');
  }
  await record(tx, { messageKey: 'backtest_prompt_copied', backtestRequestId: requestId });
  return ok(undefined);
}

/**
 * Hides the "backtest in progress" banner on every device, the owner's « Plus tard »
 * (IHM-40, CL-IHM-13): the instant is kept by the application, and the banner shows
 * again at the next copy of any request's prompt. Saved over the setting as it stands in
 * the caller's transaction; refused only when another save of the interface settings
 * slips in between its read and its write (CL-IHM-18).
 */
export async function hideInProgressBanner(
  tx: Transaction,
): Promise<
  Result<Readonly<{ version: number }>, ChangedElsewhere<UiSetting<typeof BANNER_HIDDEN_AT>>>
> {
  const { version } = await getUiSetting(tx, BANNER_HIDDEN_AT);
  return setUiSetting(tx, { key: BANNER_HIDDEN_AT, value: now(), expectedVersion: version });
}
