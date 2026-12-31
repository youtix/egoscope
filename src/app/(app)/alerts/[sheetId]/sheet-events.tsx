import { paths } from '@/lib/navigation';
import {
  formatDuration,
  formatGameTime,
  formatInstant,
  gameDay,
  gameDayStart,
  userDay,
} from '@/lib/time';
import { Card, DefinitionList, GlossaryTerm, TextLink } from '@/lib/ui';
import { formatCount, sentence, valueLabel } from '@/lib/wording';

import type { ExpectedGameEntry, SheetEventBlock, SheetSection } from '@/lib/alerts';
import type { EpochMs, TipOff } from '@/lib/time';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactElement, ReactNode } from 'react';

const MS_PER_DAY = 86_400_000;

type SheetEventsProps = Readonly<{
  sections: readonly Pick<SheetSection, 'events'>[];
  expectedGames: readonly ExpectedGameEntry[];
  zone: string;
}>;

type EventOrigin = SheetEventBlock['origin'];
type EventSource = Extract<EventOrigin, { kind: 'press' }>['sources'][number];
type DerivedGame = Extract<EventOrigin, { kind: 'calendar' }>['game'];
type EventContext = SheetEventBlock['context'];

/** What every event of the sheet is shown with: the tip-off it waits for, the owner's zone, and the events that open a definition. */
type EventSetting = Readonly<{
  tipOff: TipOff | null;
  zone: string;
  /** The first event of the block, whose "Type" opens its definition (IHM-15, CL-IHM-26). */
  firstTyped: SheetEventBlock | undefined;
  /** The first event with a detection confidence or its origin, whose label opens its definition. */
  firstRated: SheetEventBlock | undefined;
}>;

/** The tip-off of the current expected game as its entry recorded it, never the game's own now (C-44); null while the game is unknown. */
function currentTipOff(entries: readonly ExpectedGameEntry[]): TipOff | null {
  const current = entries.find(({ state }) => state === 'current');
  if (current === undefined || current.scheduledStartAt === null) {
    return null;
  }
  const { scheduledStartAt, isStartTimeTbd } = current;
  return { scheduledStartAt, isStartTimeTbd };
}

/** The whole days from the owner's day of `from` to the game's US day, so that a day of clock change still counts one (CL-ALE-23). */
function wholeDaysText(from: EpochMs, start: EpochMs, zone: string): string {
  const elapsed = gameDayStart(gameDay(start)) - gameDayStart(userDay(from, zone));
  const days = Math.round(elapsed / MS_PER_DAY);
  return days === 0
    ? sentence('alerts.leadTimeSameDay')
    : sentence('alerts.leadTimeDays', { n: formatCount(days) });
}

/**
 * The lead time from the public instant to the tip-off (ALE-08): in whole days when the time
 * of the game is to be determined, never in hours; none when the event became public at or
 * after the tip-off, the deemed one included (CL-ALE-23).
 */
function leadTimeText(referenceAt: EpochMs, tipOff: TipOff, zone: string): string | null {
  const { scheduledStartAt: start, isStartTimeTbd } = tipOff;
  if (referenceAt >= start) {
    return null;
  }
  return isStartTimeTbd
    ? wholeDaysText(referenceAt, start, zone)
    : formatDuration(start - referenceAt);
}

/**
 * The detection confidence as issued, or "You" for an event that the owner classified or
 * rescued; null when none was kept, for which no figure stands (ALE-08, DET-16, DET-24).
 */
function confidenceText({
  origin,
  detectionConfidenceAtIssue,
  classificationOrigin,
}: SheetEventBlock): string | null {
  if (origin.kind === 'calendar') {
    return null;
  }
  if (detectionConfidenceAtIssue !== null) {
    return formatCount(detectionConfidenceAtIssue);
  }
  return classificationOrigin === 'user' ? valueLabel('ClassificationOrigin', 'user') : null;
}

/**
 * The publication instant of a source with its precision (CL-ALE-10). An article without a
 * date keeps its first collection as its instant (COL-21), which is no publication: it reads
 * "No date" alone. Null when the read knows no precision or no instant.
 */
function publishedText({ publishedAt, precision }: EventSource, zone: string): string | null {
  if (precision === 'none') {
    return valueLabel('DatePrecision', precision);
  }
  return precision === null || publishedAt === null
    ? null
    : sentence('interface.datedValue', {
        date: formatInstant(publishedAt, zone, 'full'),
        precision: valueLabel('DatePrecision', precision),
      });
}

/** The facts of a source: its outlet, its title as published, which is its link, and its publication; the link reads as its address when there is no title (ALE-08, CL-ALE-10). */
function sourceItems(source: EventSource, zone: string): readonly DefinitionItem[] {
  const { outlet, title, link } = source;
  const published = publishedText(source, zone);
  return [
    ...(outlet === null ? [] : [{ term: sentence('interface.sourceOutlet'), details: outlet }]),
    {
      term: title === null ? sentence('interface.sourceLink') : sentence('interface.sourceTitle'),
      details: <TextLink href={new URL(link)} label={title ?? link} />,
    },
    ...(published === null
      ? []
      : [{ term: sentence('interface.sourcePublished'), details: published }]),
  ];
}

/** Every source of an event, in the order of the read, none hidden (ALE-08, ALE-21, IHM-34). */
function sourcesFact(sources: readonly EventSource[], zone: string): readonly DefinitionItem[] {
  return sources.length === 0
    ? []
    : [
        {
          term: sentence('sensitivity.sources'),
          details: (
            <ol className="flex flex-col gap-4">
              {sources.map((source) => (
                <li key={source.link}>
                  <DefinitionList items={sourceItems(source, zone)} />
                </li>
              ))}
            </ol>
          ),
        },
      ];
}

/** The derived game: its tip-off, and its two teams when both are known (CL-ALE-13). */
function derivedGameText(game: DerivedGame, zone: string): ReactNode {
  const { homeTeam, awayTeam } = game;
  const tipOff = formatGameTime(game, zone, 'full');
  if (homeTeam === null || awayTeam === null) {
    return tipOff;
  }
  const teams = sentence('alerts.derivedGameTeams', { away: awayTeam.name, home: homeTeam.name });
  // The space separates the two lines for a reader of the text; the flex column drops it.
  return (
    <span className="flex flex-col gap-1">
      <span>{tipOff}</span> <span>{teams}</span>
    </span>
  );
}

/** When a detected event became public, with the precision of that instant, and the lead time that runs from it (ALE-08). */
function publicFacts(
  { referenceAt, referencePrecision }: SheetEventBlock,
  { tipOff, zone }: EventSetting,
): readonly DefinitionItem[] {
  if (referenceAt === null) {
    return [];
  }
  const leadTime = tipOff === null ? null : leadTimeText(referenceAt, tipOff, zone);
  return [
    {
      term: sentence('sensitivity.referenceDate'),
      details: formatInstant(referenceAt, zone, 'full'),
    },
    ...(referencePrecision === null
      ? []
      : [
          {
            term: sentence('interface.precision'),
            details: valueLabel('DatePrecision', referencePrecision),
          },
        ]),
    ...(leadTime === null ? [] : [{ term: sentence('alerts.leadTime'), details: leadTime }]),
  ];
}

/** Where an event comes from: "Derived from the calendar" with its game, or its public instant and its lead time (CL-ALE-13, ALE-08). */
function originFacts(event: SheetEventBlock, setting: EventSetting): readonly DefinitionItem[] {
  return event.origin.kind === 'calendar'
    ? [
        {
          term: sentence('interface.eventOrigin'),
          details: valueLabel('EventOrigin', 'calendar'),
        },
        {
          term: sentence('interface.derivedGame'),
          details: derivedGameText(event.origin.game, setting.zone),
        },
      ]
    : publicFacts(event, setting);
}

/** The detection confidence or its origin, under the term that the first event with one defines (ALE-08, IHM-15). */
function confidenceFact(
  event: SheetEventBlock,
  { firstRated }: EventSetting,
): readonly DefinitionItem[] {
  const details = confidenceText(event);
  return details === null
    ? []
    : [
        {
          term: <GlossaryTerm term="detectionConfidence" plain={event !== firstRated} />,
          key: 'confidence',
          details,
        },
      ];
}

/** An indication's written value, with its origin once it has one (H-09). */
function indicationText(value: string, origin: EventContext['injuryReturnOrigin']): string {
  return origin === null
    ? value
    : sentence('interface.indicationWithOrigin', {
        value,
        origin: valueLabel('ContextIndicationOrigin', origin),
      });
}

/** The context indications, closed values with their origin and nothing else (ALE-08, H-09). */
function contextFacts(context: EventContext): readonly DefinitionItem[] {
  return [
    {
      term: sentence('sensitivity.returnFromInjury'),
      details: indicationText(
        valueLabel('InjuryReturn', context.injuryReturn),
        context.injuryReturnOrigin,
      ),
    },
    {
      term: sentence('sensitivity.gameStakes'),
      details: indicationText(
        valueLabel('GameStakes', context.gameStakes),
        context.gameStakesOrigin,
      ),
    },
  ];
}

/** The date and the reason of a dismissal, both kept (ALE-22); nothing for any other event. */
function dismissalFacts(
  { dismissedAt, dismissalReason }: SheetEventBlock,
  zone: string,
): readonly DefinitionItem[] {
  return dismissedAt === null || dismissalReason === null
    ? []
    : [
        { term: sentence('alerts.dismissedOn'), details: formatInstant(dismissedAt, zone, 'full') },
        {
          term: sentence('detection.playerDetectedReason'),
          details: valueLabel('DismissalReason', dismissalReason),
        },
      ];
}

/**
 * One event of the sheet, dismissed or not (ALE-08, ALE-22, CL-ALE-13): its type with the link
 * to its type sheet, its description, its dismissal, where it comes from, its detection
 * confidence, its context indications and its sources.
 */
function SheetEvent({
  event,
  setting,
}: Readonly<{ event: SheetEventBlock; setting: EventSetting }>): ReactNode {
  const { zone, firstTyped } = setting;
  return (
    <DefinitionList
      items={[
        {
          term: <GlossaryTerm term="eventType" plain={event !== firstTyped} />,
          key: 'type',
          details: (
            <TextLink href={paths.typeSheet(event.eventTypeId)} label={event.eventTypeName} />
          ),
        },
        { term: sentence('interface.description'), details: event.description },
        ...dismissalFacts(event, zone),
        ...originFacts(event, setting),
        ...confidenceFact(event, setting),
        ...contextFacts(event.context),
        ...(event.origin.kind === 'press' ? sourcesFact(event.origin.sources, zone) : []),
      ]}
    />
  );
}

/** A card of events, in the order of the read; no card without an event. */
function EventsCard({
  title,
  events,
  setting,
}: Readonly<{
  title: string | ReactElement;
  events: readonly SheetEventBlock[];
  setting: EventSetting;
}>): ReactNode {
  return events.length === 0 ? null : (
    <Card title={title}>
      <ul className="flex flex-col gap-6">
        {events.map((event) => (
          <li key={event.eventId}>
            <SheetEvent event={event} setting={setting} />
          </li>
        ))}
      </ul>
    </Card>
  );
}

/**
 * The events of an alert sheet with their sources, nothing to expand (ALE-08, ALE-21,
 * IHM-34), then the dismissed ones in a section of their own (ALE-22). The lead time counts
 * to the current expected game, so it follows the sheet's game when that changes. Nothing
 * for a sheet that a correction or a merge left without an event (CL-ALE-16).
 */
export function SheetEvents({ sections, expectedGames, zone }: SheetEventsProps): ReactNode {
  const events = sections.flatMap((section) => section.events);
  const kept = events.filter(({ detectedStatus }) => detectedStatus !== 'dismissed');
  const dismissed = events.filter(({ detectedStatus }) => detectedStatus === 'dismissed');
  const shown = [...kept, ...dismissed];
  const setting: EventSetting = {
    tipOff: currentTipOff(expectedGames),
    zone,
    firstTyped: shown[0],
    firstRated: shown.find((event) => confidenceText(event) !== null),
  };
  return (
    <>
      <EventsCard title={<GlossaryTerm term="event" />} events={kept} setting={setting} />
      <EventsCard title={sentence('alerts.dismissedEvent')} events={dismissed} setting={setting} />
    </>
  );
}
