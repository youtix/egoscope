import 'server-only';

import { checkPastedTextSize, readResult } from '@/lib/ai-exchange';
import { get } from '@/lib/backtests';
import { eventsOfPlayer } from '@/lib/events';
import { correctionMessage, detectedSources } from '@/lib/imports';
import { paths } from '@/lib/navigation';
import { getParams } from '@/lib/params';
import { err, ok } from '@/lib/result';
import { listByStatus } from '@/lib/taxonomy';

import type { SavedEvent } from './preview-duplicates';
import type { PreviewViewProps } from './preview-view';
import type { ReadResultOutcome } from '@/lib/ai-exchange';
import type { RequestDetail } from '@/lib/backtests';
import type { Database } from '@/lib/db';
import type { PlayerEvent } from '@/lib/events';
import type {
  CheckDecisions,
  CheckInput,
  DetectedSource,
  Preview,
  PreviewEvent,
} from '@/lib/imports';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/** Everything that the preview shows and that follows from a check, as plain data (IMP-22, CL-IMP-04). */
export type ShownPreview = Pick<
  PreviewViewProps,
  'checked' | 'reading' | 'correctionText' | 'maxSourceLeadDays' | 'timeZone' | 'importPaths'
> &
  Readonly<{
    /** The name of every type of the taxonomy, by its identifier. */
    typeNames: Readonly<Record<string, string>>;
    /** The saved events that the preview, or an answer of the owner, names. */
    savedEvents: readonly SavedEvent[];
    /** The owner's decisions that the check was made with. */
    decisions: CheckDecisions;
  }>;

type Checked = ShownPreview['checked'];

/** The reading of the pasted text, as the check reads it: null over the size limit (CL-IMP-27). */
function readingOf(
  text: string,
  request: RequestDetail,
  maxMegabytes: number,
): ReadResultOutcome | null {
  if (!checkPastedTextSize(text, maxMegabytes).ok) {
    return null;
  }
  const requested = request.types.filter(({ isRequested }) => isRequested);
  return readResult(
    text,
    requested.map(({ eventTypeId }) => eventTypeId),
  );
}

/** The requests that the owner may open instead of this one, or attach the result to (IMP-07, CL-IMP-32). */
function offeredRequestIds(checked: Checked): readonly number[] {
  if (checked.ok) {
    return checked.value.attachment?.otherRequests.map(({ id }) => id) ?? [];
  }
  const { offer } = checked.error;
  if (offer === null) {
    return [];
  }
  return offer.kind === 'open_request' ? [offer.requestId] : offer.requests.map(({ id }) => id);
}

/** The saved events that an event of the preview resembles or was kept distinct from (IMP-25, IMP-26). */
function namedBy(event: PreviewEvent): readonly number[] {
  if (event.outcome === 'duplicate_not_added') {
    return 'playerEventId' in event.of ? [event.of.playerEventId] : [];
  }
  if (!('eventTypeId' in event)) {
    return [];
  }
  const { keptDistinctFrom, possibleDuplicates } = event;
  const possible = possibleDuplicates.map(({ playerEventId }) => playerEventId);
  return keptDistinctFrom === null ? possible : [keptDistinctFrom, ...possible];
}

/**
 * What the preview shows of the saved event `event`, historical or detected, a detected one
 * with its sources among `detected`; nothing for a calendar-derived event, which no event of
 * a result resembles (CL-IMP-29).
 */
function shownOf(
  event: PlayerEvent,
  detected: ReadonlyMap<number, readonly DetectedSource[]>,
): readonly SavedEvent[] {
  const { playerEventId, eventTypeId, description } = event;
  const common = { playerEventId, eventTypeId, description };
  if (event.origin === 'historical') {
    return [{ ...common, referenceDate: event.referenceDate, sources: event.sources }];
  }
  if (event.origin === 'calendar') {
    return [];
  }
  const { at, precision } = event.referenceDate;
  return [
    {
      ...common,
      detectedStatus: event.detectedStatus,
      referenceDate: { at, precision },
      sources: detected.get(playerEventId) ?? [],
    },
  ];
}

/**
 * The saved events of the player, historical or detected, that the preview names, each of
 * which must still exist, and those that an answer of the owner names: the form shows that
 * answer again even once its event is declined and names none (IMP-25 to IMP-27, IMP-37).
 */
async function savedEventsOf(
  db: Database,
  { events, request }: Preview,
  { answers }: CheckDecisions,
): Promise<Result<readonly SavedEvent[], 'changed_meanwhile'>> {
  const named = events.flatMap((event) => namedBy(event));
  const wanted = new Set([...named, ...answers.map(({ playerEventId }) => playerEventId)]);
  if (wanted.size === 0) {
    return ok([]);
  }
  const recorded = await eventsOfPlayer(db, request.player.id);
  const shown = recorded.filter(({ playerEventId }) => wanted.has(playerEventId));
  const detected = await detectedSources(
    db,
    shown.filter((event) => event.origin === 'detected'),
  );
  const saved = shown.flatMap((event) => shownOf(event, detected));
  const found = new Set(saved.map(({ playerEventId }) => playerEventId));
  return named.every((id) => found.has(id)) ? ok(saved) : err('changed_meanwhile');
}

/** The name of every type, a withdrawn one included, since a saved event may have it (TAX-10). */
async function typeNamesOf(db: Database): Promise<ShownPreview['typeNames']> {
  const groups = await listByStatus(db);
  return Object.fromEntries(
    groups.flatMap(({ types }) => types.map(({ id, name }) => [id, name] as const)),
  );
}

/**
 * Everything that the preview shows of the text that `checked` judged with `decisions`, for
 * the check, the update and a save out of date alike (IMP-20 to IMP-22, IMP-25, IMP-26,
 * IHM-29, CL-IMP-04): the reading of the text, null over the size limit; the correction
 * message, for the events of a preview or for a result refused whole; the address of each
 * request that an offer names; the name of every type; the saved events that the preview or
 * an answer names. The check and these reads are not one transaction: a request gone since
 * is `request_not_found`, and a preview whose text no longer reads, or that names a saved
 * event gone since, is `changed_meanwhile`, never a preview that cannot be shown. It writes
 * nothing (IMP-03).
 */
export async function shownPreview(
  db: Database,
  { requestId, text, decisions, checked }: CheckInput & Readonly<{ checked: Checked }>,
  at: EpochMs,
): Promise<Result<ShownPreview, 'request_not_found' | 'changed_meanwhile'>> {
  const request = await get(db, requestId, at);
  if (request === null) {
    return err('request_not_found');
  }
  const params = await getParams(db);
  const reading = readingOf(text, request, params.get('imports.maxPastedTextMegabytes'));
  if (checked.ok && reading?.ok !== true) {
    return err('changed_meanwhile');
  }
  const savedEvents = checked.ok ? await savedEventsOf(db, checked.value, decisions) : ok([]);
  if (!savedEvents.ok) {
    return savedEvents;
  }
  const { reference } = request;
  const events = checked.ok ? checked.value.events : [];
  const maxSourceLeadDays = params.get('imports.maxSourceLeadDays');
  return ok({
    checked,
    reading,
    correctionText:
      reading === null
        ? undefined
        : correctionMessage({ reference, reading, events }, maxSourceLeadDays),
    maxSourceLeadDays,
    timeZone: params.get('display.timeZone'),
    importPaths: Object.fromEntries(
      offeredRequestIds(checked).map((id) => [id, paths.importResult(id)] as const),
    ),
    typeNames: await typeNamesOf(db),
    savedEvents: savedEvents.value,
    decisions,
  });
}
