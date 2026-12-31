// The events of a sheet and their outcomes as its page shows them (ALE-08, ALE-27,
// CL-ALE-10, CL-ALE-12, CL-ALE-13): each event read live from the event, its articles and
// the sources the owner gave, or from the calendar game it is derived from, beside the
// detection confidence kept as issued; each outcome read live from its event's current
// case, one per case. They sit apart from sheet-detail.ts to keep each file within the
// size limits.
import 'server-only';

import { asc, eq, inArray } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import {
  alertSheetEvents,
  alertSheetOutcomes,
  alertSheetSections,
  alertSheetSnapshots,
  articleAttachments,
  articles,
  cases,
  events,
  eventSources,
  eventTypes,
  games,
  teams,
} from '@/lib/db';

import { instant, instantOrNull, oncePerCase, snapshotOf } from './sheet-values';

import type { SheetSnapshot, TeamRef } from './sheet-values';
import type { Database, Transaction } from '@/lib/db';
import type { EpochMs } from '@/lib/time';

/** A connection or the caller's transaction, to read through. */
type Reader = Database | Transaction;

type EventColumns = typeof events.$inferSelect;
type CaseColumns = typeof cases.$inferSelect;

/**
 * A source of an event (ALE-08, CL-ALE-10): its outlet, its title as published, its
 * publication instant with its precision, and its link; an article that detection
 * attached, or a source the owner gave.
 */
type EventSource = Readonly<{
  outlet: string | null;
  title: string | null;
  publishedAt: EpochMs | null;
  precision: (typeof articles.$inferSelect)['retainedPublishedAtPrecision'] | null;
  link: string;
}>;

/**
 * The game a calendar-derived event is derived from (CL-ALE-13): its start, whether its
 * time is still to be determined (STA-31), and its two teams.
 */
type DerivedGame = Readonly<{
  id: number;
  scheduledStartAt: EpochMs;
  isStartTimeTbd: boolean;
  homeTeam: TeamRef | null;
  awayTeam: TeamRef | null;
}>;

/**
 * An event of a sheet (ALE-08, ALE-21, ALE-22, CL-ALE-13): its section, when it joined the sheet and
 * the detection confidence kept as issued, then, read live, its own type with its name, which
 * can differ from its section's after a correction, the origin of its classification, null
 * for a calendar-derived event, its description, reference instant and precision, state and
 * dismissal, context with its origin, and its press sources, or, for a calendar-derived
 * event, the game it is derived from.
 */
export type SheetEventBlock = Readonly<{
  eventId: number;
  sectionId: number;
  addedAt: EpochMs;
  detectionConfidenceAtIssue: number | null;
  eventTypeId: string;
  eventTypeName: string;
  classificationOrigin: EventColumns['classificationOrigin'];
  description: string;
  referenceAt: EpochMs | null;
  referencePrecision: EventColumns['referenceDatePrecision'];
  detectedStatus: EventColumns['detectedStatus'];
  dismissalReason: EventColumns['dismissalReason'];
  dismissedAt: EpochMs | null;
  context: Pick<
    EventColumns,
    'injuryReturn' | 'injuryReturnOrigin' | 'gameStakes' | 'gameStakesOrigin'
  >;
  origin:
    | Readonly<{ kind: 'press'; sources: readonly EventSource[] }>
    | Readonly<{ kind: 'calendar'; game: DerivedGame }>;
}>;

/**
 * The outcome of a sheet event's case (ALE-27, CL-ALE-12): the event it names, the
 * closure that recorded it, the profile after the case frozen then, and the event's
 * current case read live, null when the event has none.
 */
export type SheetOutcome = Readonly<{
  eventId: number;
  caseId: number | null;
  recordedAt: EpochMs;
  profileAfter: SheetSnapshot | null;
  currentCase: Pick<
    CaseColumns,
    | 'status'
    | 'statusReason'
    | 'measuredGameId'
    | 'performanceIndex'
    | 'baselineMean'
    | 'baselineStandardDeviation'
    | 'baselineStatus'
    | 'normalizedGap'
    | 'gapStatus'
  > | null;
}>;

const homeTeam = alias(teams, 'home_team');
const awayTeam = alias(teams, 'away_team');

/** The press sources of each event: its attached articles by publication, then the owner's by position. */
async function sourcesOf(
  db: Reader,
  eventIds: readonly number[],
): Promise<ReadonlyMap<number, readonly EventSource[]>> {
  const attached = await db
    .select({
      eventId: articleAttachments.playerEventId,
      outlet: articles.outletName,
      title: articles.title,
      publishedAt: articles.retainedPublishedAt,
      precision: articles.retainedPublishedAtPrecision,
      link: articles.link,
    })
    .from(articleAttachments)
    .innerJoin(articles, eq(articles.id, articleAttachments.articleId))
    .where(inArray(articleAttachments.playerEventId, [...eventIds]))
    .orderBy(asc(articles.retainedPublishedAt), asc(articleAttachments.id));
  const given = await db
    .select({
      eventId: eventSources.playerEventId,
      outlet: eventSources.outlet,
      title: eventSources.title,
      publishedAt: eventSources.publicationAt,
      precision: eventSources.publicationPrecision,
      link: eventSources.url,
    })
    .from(eventSources)
    .where(inArray(eventSources.playerEventId, [...eventIds]))
    .orderBy(asc(eventSources.position));
  const bySource = [...attached, ...given].map(({ eventId, publishedAt, ...source }) => ({
    eventId,
    source: { ...source, publishedAt: instantOrNull(publishedAt) },
  }));
  return new Map(
    [...Map.groupBy(bySource, (row) => row.eventId)].map(([eventId, rows]) => [
      eventId,
      rows.map(({ source }) => source),
    ]),
  );
}

/** The events of a sheet, each with its section, in the order they joined it (ALE-08, ALE-20). */
export async function sheetEventsOf(
  db: Reader,
  sheetId: number,
): Promise<readonly SheetEventBlock[]> {
  const rows = await db
    .select({
      entry: alertSheetEvents,
      event: events,
      eventTypeName: eventTypes.name,
      game: {
        id: games.id,
        scheduledStartAt: games.scheduledStartAt,
        isStartTimeTbd: games.isStartTimeTbd,
      },
      homeTeam,
      awayTeam,
    })
    .from(alertSheetEvents)
    .innerJoin(alertSheetSections, eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId))
    .innerJoin(events, eq(events.id, alertSheetEvents.playerEventId))
    .innerJoin(eventTypes, eq(eventTypes.id, events.eventTypeId))
    .leftJoin(games, eq(games.id, events.derivedGameId))
    .leftJoin(homeTeam, eq(homeTeam.id, games.homeTeamId))
    .leftJoin(awayTeam, eq(awayTeam.id, games.awayTeamId))
    .where(eq(alertSheetSections.alertSheetId, sheetId))
    .orderBy(asc(alertSheetEvents.addedAt), asc(alertSheetEvents.id));
  const sources = await sourcesOf(
    db,
    rows.map(({ event }) => event.id),
  );
  return rows.map(({ entry, event, eventTypeName, game, ...teamsOfGame }) => ({
    sectionId: entry.alertSheetSectionId,
    eventId: event.id,
    addedAt: instant(entry.addedAt),
    detectionConfidenceAtIssue: entry.detectionConfidenceAtIssue,
    eventTypeId: event.eventTypeId,
    eventTypeName,
    classificationOrigin: event.classificationOrigin,
    description: event.description,
    referenceAt: instantOrNull(event.referenceAt),
    referencePrecision: event.referenceDatePrecision,
    detectedStatus: event.detectedStatus,
    dismissalReason: event.dismissalReason,
    dismissedAt: instantOrNull(event.dismissedAt),
    context: {
      injuryReturn: event.injuryReturn,
      injuryReturnOrigin: event.injuryReturnOrigin,
      gameStakes: event.gameStakes,
      gameStakesOrigin: event.gameStakesOrigin,
    },
    origin:
      game === null
        ? { kind: 'press', sources: sources.get(event.id) ?? [] }
        : {
            kind: 'calendar',
            game: { ...game, scheduledStartAt: instant(game.scheduledStartAt), ...teamsOfGame },
          },
  }));
}

/** The outcomes of a sheet, one per case, each read live from its event's current case (ALE-27, CL-ALE-12). */
export async function sheetOutcomesOf(
  db: Reader,
  sheetId: number,
): Promise<readonly SheetOutcome[]> {
  const rows = await db
    .select({
      eventId: events.id,
      caseId: events.caseId,
      recordedAt: alertSheetOutcomes.recordedAt,
      profileAfter: alertSheetSnapshots,
      currentCase: {
        status: cases.status,
        statusReason: cases.statusReason,
        measuredGameId: cases.measuredGameId,
        performanceIndex: cases.performanceIndex,
        baselineMean: cases.baselineMean,
        baselineStandardDeviation: cases.baselineStandardDeviation,
        baselineStatus: cases.baselineStatus,
        normalizedGap: cases.normalizedGap,
        gapStatus: cases.gapStatus,
      },
    })
    .from(alertSheetOutcomes)
    .innerJoin(alertSheetEvents, eq(alertSheetEvents.id, alertSheetOutcomes.alertSheetEventId))
    .innerJoin(alertSheetSections, eq(alertSheetSections.id, alertSheetEvents.alertSheetSectionId))
    .innerJoin(events, eq(events.id, alertSheetEvents.playerEventId))
    .leftJoin(cases, eq(cases.id, events.caseId))
    .leftJoin(
      alertSheetSnapshots,
      eq(alertSheetSnapshots.alertSheetOutcomeId, alertSheetOutcomes.id),
    )
    .where(eq(alertSheetSections.alertSheetId, sheetId));
  return oncePerCase(
    rows.map(({ recordedAt, profileAfter, ...outcome }) => ({
      ...outcome,
      recordedAt: instant(recordedAt),
      profileAfter: profileAfter === null ? null : snapshotOf(profileAfter),
    })),
  );
}
