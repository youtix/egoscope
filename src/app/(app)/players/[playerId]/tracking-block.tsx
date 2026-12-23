import { inArray } from 'drizzle-orm';

import { eventTypes, getDb, isUuid } from '@/lib/db';
import { eventsOfPlayer } from '@/lib/events';
import { isLotActive, paths } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { getProfile } from '@/lib/sensitivity';
import { formatGameTime } from '@/lib/time';
import { trackedCasesOfPlayer } from '@/lib/tracking';
import {
  Badge,
  Card,
  DefinitionList,
  EmptyState,
  GlossaryTerm,
  MeanGap,
  OriginBreakdown,
  StatusPill,
  TextLink,
} from '@/lib/ui';
import { label, sentence, valueLabel } from '@/lib/wording';

import type { Database } from '@/lib/db';
import type { PlayerEvent } from '@/lib/events';
import type { ProfileDetail } from '@/lib/sensitivity';
import type { TrackedCase } from '@/lib/tracking';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactElement, ReactNode } from 'react';

/** A tracked case as its line shows it: with its events and the name of its type. */
type CaseLine = Readonly<{
  tracked: TrackedCase;
  events: readonly PlayerEvent[];
  typeName: string;
}>;

/** A type of his tracked cases, with his profile of it in the view of tracked cases only, none while he has none. */
type TypeLine = Readonly<{ typeId: string; typeName: string; profile: ProfileDetail | null }>;

/** The labels of glossary terms that the lines show, whose first one opens its definition. */
type ShownTerm = 'event' | 'measuredGame' | 'caseCategory' | 'plausibleRange';

/** What every line reads besides its own: the owner's zone, and whether a term's label was shown before in the block. */
type LineContext = Readonly<{ zone: string; isShownBefore: (term: ShownTerm) => boolean }>;

// The counts of a type of which he has no profile yet: no valid case.
const NO_VALID_CASE = { historicalValidCount: 0, trackedValidCount: 0 } as const;

/**
 * Whether a term's label was shown before in the block: false the first time, true after,
 * so that only its first label opens its definition (IHM-15, CL-IHM-26).
 */
function firstLabels(): (term: ShownTerm) => boolean {
  const shown = new Set<ShownTerm>();
  return (term) => {
    const isShownBefore = shown.has(term);
    shown.add(term);
    return isShownBefore;
  };
}

/** The current name of each type of `typeIds`, by identifier. */
async function typeNames(db: Database, typeIds: readonly string[]) {
  const rows = await db
    .select({ id: eventTypes.id, name: eventTypes.name })
    .from(eventTypes)
    .where(inArray(eventTypes.id, [...typeIds]));
  return new Map(rows.map(({ id, name }) => [id, name]));
}

/**
 * The game of a tracked case: its measured game once established, else the game it
 * expects, or none in the calendar, each written in the owner's zone with its US day when
 * it differs and "time TBD" for a time still to be determined (SUI-03, CL-TRV-02).
 */
function gameItem(
  { expectedGame, measuredGame }: TrackedCase,
  context: LineContext,
): DefinitionItem {
  if (measuredGame !== null) {
    return {
      term: <GlossaryTerm term="measuredGame" plain={context.isShownBefore('measuredGame')} />,
      key: 'measured',
      details: formatGameTime(measuredGame, context.zone, 'full'),
    };
  }
  return {
    term: sentence('tracking.expectedGame'),
    details:
      expectedGame === null
        ? sentence('tracking.noExpectedGame')
        : formatGameTime(expectedGame, context.zone, 'full'),
  };
}

/**
 * The category of a tracked case, marked provisional while its last gap is (SUI-22,
 * CL-SUI-16); for a null category, the sentence that it left the measured status, and
 * nothing while it awaits its game, which its status says (coordinator decision (w)(1)).
 */
function categoryItems(tracked: TrackedCase, context: LineContext): readonly DefinitionItem[] {
  const { category, status, categoryHistory } = tracked;
  if (category === null && status === 'awaiting_game') {
    return [];
  }
  const term = <GlossaryTerm term="caseCategory" plain={context.isShownBefore('caseCategory')} />;
  if (category === null) {
    return [{ term, key: 'category', details: sentence('tracking.noCategory') }];
  }
  const isProvisional = categoryHistory.at(-1)?.gapStatus === 'provisional';
  const details = (
    <span className="flex flex-wrap items-center gap-2">
      <span>{valueLabel('CaseCategory', category)}</span>
      {isProvisional && <Badge label={label('GapStatus', 'provisional')} />}
    </span>
  );
  return [{ term, key: 'category', details }];
}

/**
 * The forecast of a tracked case as a state: frozen, late or no forecast once one is
 * stored, else the status "Awaiting game" while it awaits its game, and nothing of a
 * forecast otherwise, never a level, a direction or a gap beside a game to come (SUI-08 to
 * SUI-10, IHM-50, coordinator decision C-41).
 */
function forecastLabel({ forecast, status }: TrackedCase): string | null {
  if (forecast !== null) {
    return valueLabel('ForecastState', forecast.state);
  }
  return status === 'awaiting_game' ? label('CaseStatus', status) : null;
}

/** The events of a case, each linking to its page. */
function eventLinks(events: readonly PlayerEvent[]): ReactNode {
  return (
    <span className="flex flex-col gap-1">
      {events.map((event) => (
        <TextLink
          key={event.playerEventId}
          href={paths.event(event.playerEventId)}
          label={event.description}
        />
      ))}
    </span>
  );
}

/**
 * One tracked case: its type; its events; its game; whether it was recorded in time or
 * after tip-off; its forecast state; its category; and the link to its case (SUI-03,
 * SUI-06, SUI-08, SUI-22).
 */
function caseItem({ tracked, events, typeName }: CaseLine, context: LineContext): ReactElement {
  const id = `tracking-block-${String(tracked.id)}`;
  const forecast = forecastLabel(tracked);
  const items: readonly DefinitionItem[] = [
    {
      term: <GlossaryTerm term="event" plain={context.isShownBefore('event')} />,
      key: 'event',
      details: eventLinks(events),
    },
    gameItem(tracked, context),
    ...(tracked.recordingTiming === null
      ? []
      : [
          {
            term: sentence('tracking.trackedRecording'),
            details: valueLabel('RecordingTiming', tracked.recordingTiming),
          },
        ]),
    ...categoryItems(tracked, context),
  ];
  return (
    <li key={id} aria-labelledby={id} className="flex flex-col gap-2 border-t border-line pt-4">
      <h3 id={id} className="text-base font-semibold">
        {typeName}
      </h3>
      {forecast !== null && (
        <p>
          <StatusPill label={forecast} />
        </p>
      )}
      <DefinitionList items={items} />
      <TextLink href={paths.case(tracked.caseId)} label={sentence('alerts.openCase')} />
    </li>
  );
}

/** The mean gap with its range and valid cases, none while the profile has none (IHM-45, CL-SEN-15). */
function meanGapOf(profile: ProfileDetail | null, context: LineContext): ReactNode {
  if (profile === null) {
    return null;
  }
  const { gaps, tally } = profile.values;
  const { meanGap, rangeLow, rangeHigh } = gaps;
  return meanGap === null || rangeLow === null || rangeHigh === null ? null : (
    <MeanGap
      meanGap={meanGap}
      rangeLow={rangeLow}
      rangeHigh={rangeHigh}
      validCount={tally.validCount}
      plain={context.isShownBefore('plausibleRange')}
    />
  );
}

/**
 * What his tracked cases say of his profile of a type, in the view of tracked cases only:
 * their valid count, and the mean gap with its range once one is computed (SEN-21,
 * CL-SEN-15).
 */
function typeItem({ typeId, typeName, profile }: TypeLine, context: LineContext): ReactElement {
  const tally = profile?.values.tally ?? NO_VALID_CASE;
  return (
    <li key={typeId} className="flex flex-col gap-1">
      <h4 className="font-semibold">{typeName}</h4>
      <OriginBreakdown historical={tally.historicalValidCount} tracked={tally.trackedValidCount} />
      {meanGapOf(profile, context)}
    </li>
  );
}

/**
 * His tracked cases, the most recently created first, with their events and type names,
 * and his profile of each of their types in the view of tracked cases only; null while he
 * has none.
 */
async function blockData(db: Database, playerId: string) {
  const [created, events, zone] = await Promise.all([
    trackedCasesOfPlayer(db, playerId),
    eventsOfPlayer(db, playerId),
    getParam(db, 'display.timeZone'),
  ]);
  if (created.length === 0) {
    return null;
  }
  // The read gives them in their order of creation (coordinator decision (l)(2)).
  const newestFirst = created.toReversed();
  const typeIds = [...new Set(newestFirst.map((tracked) => tracked.eventTypeId))];
  const names = await typeNames(db, typeIds);
  const nameOf = (typeId: string): string => names.get(typeId) ?? typeId;
  const types = typeIds.map(async (typeId): Promise<TypeLine> => ({
    typeId,
    typeName: nameOf(typeId),
    profile: await getProfile(db, { playerId, eventTypeId: typeId, view: 'tracked_only' }),
  }));
  return {
    cases: newestFirst.map((tracked): CaseLine => ({
      tracked,
      events: events.filter((event) => event.caseId === tracked.caseId),
      typeName: nameOf(tracked.eventTypeId),
    })),
    types: await Promise.all(types),
    context: { zone, isShownBefore: firstLabels() },
  };
}

/**
 * The tracking block of the player page, in Lot 2 only (IHM-16, IHM-22): his tracked
 * cases, the most recently created first, each with its events, its type, its expected or
 * measured game, its recording in time or after tip-off, its forecast state and its
 * category, linking to its case; then, per type, what they say of his profile in the view
 * of tracked cases only (SEN-21); or why there is none (IHM-56). A term's first label in
 * the block opens its definition (CL-IHM-26).
 */
export async function TrackingBlock({
  playerId,
}: Readonly<{ playerId: string }>): Promise<ReactNode> {
  // A malformed identifier names no player, and would make Postgres throw.
  if (!isLotActive(2) || !isUuid(playerId)) {
    return null;
  }
  const database = await getDb();
  if (!database.ok) {
    throw new Error(`The tracked cases cannot be read: ${database.error.kind}.`);
  }
  const data = await blockData(database.db, playerId);
  return (
    <Card>
      <h2 className="text-lg leading-snug font-semibold">
        <GlossaryTerm term="trackedCase" label={sentence('tracking.trackedCases')} />
      </h2>
      {data === null ? (
        <EmptyState
          title={sentence('tracking.noTrackedCaseYet')}
          reason={sentence('tracking.noTrackedCaseReason')}
          headingLevel="h3"
        />
      ) : (
        <>
          <ul className="flex flex-col gap-4">
            {data.cases.map((line) => caseItem(line, data.context))}
          </ul>
          <h3 className="text-base font-semibold">{sentence('tracking.trackedOnlyProfiles')}</h3>
          <ul className="flex flex-col gap-3">
            {data.types.map((line) => typeItem(line, data.context))}
          </ul>
        </>
      )}
    </Card>
  );
}
