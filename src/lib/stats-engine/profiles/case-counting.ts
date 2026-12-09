// How the cases of one followed player count (SEN-48, DET-44, CL-SEN-05, CL-VUE-03,
// CL-DET-15). Every event is grouped, dismissed ones included, and a dismissed event stays
// in its case, where it only stops counting. A case that keeps an event not dismissed counts,
// evaluated from those events alone. A case all of whose events are dismissed is measured
// apart when the dismissal that left none of them came at or after the scheduled start of its
// expected game (STA-27), and kept otherwise, its stored case left as it was. Only a case of a
// validated type that keeps an event not dismissed marks the other cases on its game as
// co-occurring (SEN-06, CL-SEN-29), and each dismissed event leaves its type's tally (SEN-33).

import { firstCandidateOf } from '../measured-game/attachment';
import { isPostTipOff } from '../tracking/decisions';

import type { CaseEvent, CaseGroup } from '../cases/grouping';
import type { AttachmentContext, AttachmentEvent } from '../measured-game/attachment';
import type { EngineParams, EpochMs, EventTypeId, IsoDate, PlayerEventId } from '../types';
import type { TypeStatus } from './evaluate-trend';
import type { TallyExitReason } from './tally';

/**
 * An event as the evaluation reads its origin (CL-SEN-05, CL-DET-15, DET-43, DET-45): a
 * calendar-derived event; a historical event, which is never dismissed; or a detected event
 * with the instant of its latest dismissal (`events.dismissed_at`, DET-46), null while its
 * status is not `dismissed`, a reinstated event included. Its case state reads it as a
 * `CaseStateEvent`.
 */
export type EvaluationStateEvent =
  | Readonly<{ origin: 'calendar' }>
  | Readonly<{ origin: 'historical'; referenceDayOn: IsoDate }>
  | Readonly<{ origin: 'detected'; referenceDayOn: IsoDate; dismissedAt: EpochMs | null }>;

/** How a case counts (SEN-48, CL-SEN-05, CL-VUE-03, CL-DET-15). */
export type CaseCounting = 'counted' | 'measured_apart' | 'kept';

/**
 * A case all of whose events are dismissed (SEN-48, CL-SEN-05, CL-VUE-03, CL-DET-15):
 * measured apart, its last dismissal at or after its expected game's scheduled start,
 * evaluated and among the player's cases but in no profile; or kept, the last dismissal
 * earlier or no expected game known, evaluated nowhere, its stored case keeping the state
 * and gap it had until a reinstatement.
 */
export type DismissedCase = Readonly<{
  counting: Exclude<CaseCounting, 'counted'>;
  eventTypeId: EventTypeId;
  eventIds: readonly [PlayerEventId, ...PlayerEventId[]];
}>;

/**
 * What the counting reads of an event besides its grouping: its attachment, its origin and
 * its type's status.
 */
type CountingEvent = CaseEvent &
  Readonly<{
    event: Readonly<{ attachmentEvent: AttachmentEvent; stateEvent: EvaluationStateEvent }>;
    type: Readonly<{ status: TypeStatus }>;
  }>;

/**
 * A case as it is evaluated: the group it is evaluated from, every event of the case,
 * dismissed ones included, in the grouping's order, and how it counts.
 */
export type CountedCase<E extends CountingEvent> = Readonly<{
  group: CaseGroup<E>;
  eventIds: readonly [PlayerEventId, ...PlayerEventId[]];
  counting: CaseCounting;
}>;

/** A group read once: its events not dismissed, in its order, and its dismissal instants. */
type Reading<E extends CountingEvent> = Readonly<{
  group: CaseGroup<E>;
  undismissed: readonly E[];
  dismissals: readonly EpochMs[];
}>;

/** What the counting of each group reads besides it. */
type Setting = Readonly<{
  markers: ReadonlySet<string>;
  context: AttachmentContext;
  params: EngineParams;
}>;

/**
 * The instant of an event's latest dismissal, null while it is not dismissed (DET-43,
 * DET-45, DET-46): only a detected event is ever dismissed.
 */
function dismissalOf(stateEvent: EvaluationStateEvent): EpochMs | null {
  return stateEvent.origin === 'detected' ? stateEvent.dismissedAt : null;
}

/** `group` read once, each event's dismissal read once (CL-SEN-05, CL-VUE-03). */
function readingOf<E extends CountingEvent>(group: CaseGroup<E>): Reading<E> {
  const undismissed: E[] = [];
  const dismissals: EpochMs[] = [];
  for (const each of group.events) {
    const dismissedAt = dismissalOf(each.event.stateEvent);
    if (dismissedAt === null) {
      undismissed.push(each);
    } else {
      dismissals.push(dismissedAt);
    }
  }
  return { group, undismissed, dismissals };
}

/** The key of a type's case on a game of the player that `group` is on (SEN-06). */
function markerKeyOf(group: CaseGroup<CaseEvent>, eventTypeId: EventTypeId): string {
  return JSON.stringify([group.playerId, group.measuredGameId, eventTypeId]);
}

/**
 * Whether a case marks the other cases on its game as co-occurring (SEN-06, SEN-19, TAX-11,
 * TAX-31, CL-SEN-29, DET-44): only a validated type serves the profiles, so the case of a
 * withdrawn type, which counts only in that type's archived profiles, marks no other case,
 * nor does that of a proposed or rejected type; and a dismissed event, a detection error,
 * enters no calculation, so a case all of whose events are dismissed marks none either.
 */
function isMarking({ group, undismissed }: Reading<CountingEvent>): boolean {
  return group.events[0].type.status === 'validated' && undismissed.length > 0;
}

/**
 * The co-occurrence of a case (SEN-06, CL-SEN-29, CL-DET-09): of the types of the other
 * cases on its game, in their order, those whose case marks it. Any case is marked, a case
 * all of whose events are dismissed included.
 */
function coOccurrenceOf(
  group: CaseGroup<CaseEvent>,
  markers: ReadonlySet<string>,
): Pick<CaseGroup<CaseEvent>, 'isCoOccurring' | 'coOccurringTypeIds'> {
  const coOccurringTypeIds = group.coOccurringTypeIds.filter((eventTypeId) =>
    markers.has(markerKeyOf(group, eventTypeId)),
  );
  return { isCoOccurring: coOccurringTypeIds.length > 0, coOccurringTypeIds };
}

/**
 * How a case all of whose events are dismissed counts (CL-SEN-05, CL-DET-15, STA-27):
 * measured apart when its last dismissal, the latest, is at or after the scheduled start of
 * the expected game of its earliest event; kept when it is earlier or no such game is known.
 */
function dismissedCounting<E extends CountingEvent>(
  reading: Reading<E>,
  setting: Setting,
): Exclude<CaseCounting, 'counted'> {
  const { group, dismissals } = reading;
  const expectedGame = firstCandidateOf(
    group.events[0].event.attachmentEvent,
    setting.context,
    setting.params,
  );
  const isAfterTipOff = isPostTipOff(Math.max(...dismissals), {
    measuredGameStartAt: null,
    expectedGameStartAt: expectedGame?.game.scheduledStartAt ?? null,
  });
  return isAfterTipOff ? 'measured_apart' : 'kept';
}

/**
 * The counting of one case (CL-SEN-05, CL-VUE-03, CL-SEN-28): with an event not dismissed,
 * counted from those events alone, the earliest of them giving its reference instant;
 * otherwise from all its events, measured apart or kept.
 */
function countedCaseOf<E extends CountingEvent>(
  reading: Reading<E>,
  setting: Setting,
): CountedCase<E> {
  const { group, undismissed } = reading;
  const [head, ...tail] = group.events;
  const eventIds: CountedCase<E>['eventIds'] = [head.eventId, ...tail.map((each) => each.eventId)];
  const coOccurrence = coOccurrenceOf(group, setting.markers);
  const [first, ...others] = undismissed;
  if (first === undefined) {
    const counting = dismissedCounting(reading, setting);
    return { group: { ...group, ...coOccurrence }, eventIds, counting };
  }
  const counted: CaseGroup<E> = {
    ...group,
    events: [first, ...others],
    referenceInstantAt: first.referenceInstantAt,
    referenceInstantOrigin: first.referenceInstantOrigin,
    ...coOccurrence,
  };
  return { group: counted, eventIds, counting: 'counted' };
}

/**
 * Counts the cases of `groups`, in their order (SEN-05, SEN-06, SEN-48, DET-44, CL-SEN-05,
 * CL-SEN-28, CL-SEN-29, CL-VUE-03, CL-DET-15, STA-27): each case keeps every event of its
 * group in its `eventIds`. A case that holds an event not dismissed is counted, from its
 * events not dismissed alone; a case all of whose events are dismissed is measured apart
 * when the latest of their dismissals came at or after the scheduled start of the first team
 * game that the walk of its earliest event looks at, over `context` and under `params`, and
 * kept when it came earlier or no such game is known. A case co-occurs with the cases on its
 * game of a validated type that hold an event not dismissed.
 */
export function countCases<E extends CountingEvent>(
  groups: readonly CaseGroup<E>[],
  context: AttachmentContext,
  params: EngineParams,
): readonly CountedCase<E>[] {
  const readings = groups.map((group) => readingOf(group));
  const markers = new Set(
    readings
      .filter((reading) => isMarking(reading))
      .map(({ group }) => markerKeyOf(group, group.eventTypeId)),
  );
  return readings.map((reading) => countedCaseOf(reading, { markers, context, params }));
}

/**
 * One exit `dismissed` per dismissed event of the type `eventTypeId` among `events` (SEN-33,
 * SEN-48, DET-44): a dismissed event leaves its type's tally, whatever its case.
 */
export function dismissalExitsOf(
  events: readonly Readonly<{ eventTypeId: EventTypeId; stateEvent: EvaluationStateEvent }>[],
  eventTypeId: EventTypeId,
): readonly TallyExitReason[] {
  return events
    .filter((event) => event.eventTypeId === eventTypeId && dismissalOf(event.stateEvent) !== null)
    .map((): TallyExitReason => 'dismissed');
}
