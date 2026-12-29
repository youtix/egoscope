import { formatDate, formatInstant, toEpochMs, toIsoDate } from '@/lib/time';
import { DefinitionList, GlossaryTerm, LinkButton } from '@/lib/ui';
import { formatCount, sentence } from '@/lib/wording';

import type { AcceptedEvent, ExchangeDate } from '@/lib/ai-exchange';
import type { DateOrInstant, HistoricalEvent } from '@/lib/events';
import type { DefinitionItem } from '@/lib/ui';
import type { ReactNode } from 'react';

/** A saved historical event, as far as the preview shows it beside an event of the result (IMP-25, IMP-26). */
export type SavedEvent = Pick<
  HistoricalEvent,
  'playerEventId' | 'eventTypeId' | 'referenceDate' | 'description' | 'sources'
>;

/** An accepted event of the result, at its 1-based position there (CL-IMP-02). */
type ResultEvent = Readonly<{ position: number; event: AcceptedEvent }>;

/** What the dates and the types of an event are written with: the owner's zone, and the name of each type. */
type Writing = Readonly<{ typeNames: Readonly<Record<string, string>>; timeZone: string }>;

type DateForm = 'full' | 'short';

/** A source, of the result or saved, with its date written. */
type WrittenSource = Readonly<{
  position: number;
  url: string;
  outlet: string | null | undefined;
  title: string | null | undefined;
  published: string;
}>;

/** What the preview shows of any event, of the result or saved (IHM-29). */
type EventFacts = Readonly<{
  date: string;
  type: string;
  description: string;
  sources: readonly WrittenSource[];
}>;

/** A value that the check of the result always gives the preview, found missing: a bug. */
export function known<T>(value: T | undefined, what: string): T {
  if (value === undefined) {
    throw new Error(`The import preview lacks ${what}, which its check always gives.`);
  }
  return value;
}

/** A date of the result, alone or with its time in the owner's zone (CL-IHM-04). */
function resultDate(date: ExchangeDate, zone: string, form: DateForm): string {
  return date.kind === 'date'
    ? formatDate(toIsoDate(date.on), form)
    : formatInstant(toEpochMs(date.at), zone, form);
}

/** A saved date, alone or with its time in the owner's zone (CL-IHM-04). */
function savedDate(date: DateOrInstant, zone: string, form: DateForm): string {
  return date.at === null ? formatDate(date.on, form) : formatInstant(date.at, zone, form);
}

function typeName(typeId: string, { typeNames }: Writing): string {
  return known(typeNames[typeId], `the name of the type ${typeId}`);
}

/** The type of an event of the result, or the types it may take while it awaits one (IMP-11). */
function resultType(type: AcceptedEvent['type'], writing: Writing): string {
  return type.kind === 'type'
    ? typeName(type.typeId, writing)
    : sentence('imports.previewEventTypeToChoose', {
        types: type.resultingTypeIds.map((typeId) => typeName(typeId, writing)).join(', '),
      });
}

/** The facts of an event of the result, its date in full and those of its sources in short (CL-IHM-04). */
export function resultFacts(event: AcceptedEvent, writing: Writing): EventFacts {
  const { timeZone } = writing;
  return {
    date: resultDate(event.publicDate, timeZone, 'full'),
    type: resultType(event.type, writing),
    description: event.description,
    sources: event.sources.map((source) => ({
      ...source,
      published: resultDate(source.publicationDate, timeZone, 'short'),
    })),
  };
}

/** The facts of a saved event, written as those of the result. */
function savedFacts(event: SavedEvent, writing: Writing): EventFacts {
  const { timeZone } = writing;
  return {
    date: savedDate(event.referenceDate, timeZone, 'full'),
    type: typeName(event.eventTypeId, writing),
    description: event.description,
    sources: event.sources.map((source) => ({
      ...source,
      published: savedDate(source.publicationDate, timeZone, 'short'),
    })),
  };
}

/**
 * The address of a source, opened only by the owner's tap, in a new tab, so that the
 * preview stays (IMP-16); one that no browser can parse, which the check accepts, is text.
 */
function SourceAddress({ url }: Readonly<{ url: string }>): ReactNode {
  return (
    <span className="wrap-anywhere">
      {URL.canParse(url) ? <LinkButton href={new URL(url)} label={url} variant="quiet" /> : url}
    </span>
  );
}

/** A text of a source, left out when it is missing. */
function sourceText(term: string, text: string | null | undefined): readonly DefinitionItem[] {
  return text === null || text === undefined ? [] : [{ term, details: text }];
}

/** The sources of an event in their order, each numbered by its place in the event's list (CL-IMP-02, CL-IMP-16). */
function Sources({ sources }: Readonly<{ sources: readonly WrittenSource[] }>): ReactNode {
  return (
    <ul className="flex flex-col gap-4">
      {sources.map(({ position, url, outlet, title, published }) => (
        <li key={position} className="flex flex-col gap-2">
          <p className="font-medium">
            {sentence('imports.correctionSource', { n: formatCount(position) })}
          </p>
          <DefinitionList
            items={[
              ...sourceText(sentence('interface.sourceOutlet'), outlet),
              ...sourceText(sentence('interface.sourceTitle'), title),
              { term: sentence('interface.sourcePublished'), details: published },
              { term: sentence('interface.sourceLink'), details: <SourceAddress url={url} /> },
            ]}
          />
        </li>
      ))}
    </ul>
  );
}

/**
 * The date, the type, the description in full and the sources of an event, every text of the
 * result as plain text (IHM-29, IMP-13, IMP-16). `hasFirstType` makes the label "Type" open
 * its definition, for the first one of the preview (CL-IHM-26).
 */
export function eventItems(facts: EventFacts, hasFirstType: boolean): readonly DefinitionItem[] {
  return [
    { term: sentence('imports.correctionPublicDate'), details: facts.date },
    {
      term: <GlossaryTerm term="eventType" plain={!hasFirstType} />,
      key: 'type',
      details: facts.type,
    },
    { term: sentence('interface.description'), details: facts.description },
    { term: sentence('sensitivity.sources'), details: <Sources sources={facts.sources} /> },
  ];
}

type PairSideProps = Readonly<{ heading: string; facts: EventFacts; hasFirstType: boolean }>;

/** One event of a pair, under the heading that says which it is. */
function PairSide({ heading, facts, hasFirstType }: PairSideProps): ReactNode {
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-lg border border-line p-3">
      <h4 className="font-semibold">{heading}</h4>
      <DefinitionList items={eventItems(facts, hasFirstType)} />
    </li>
  );
}

/** The heading of an event of the result in a pair, by its position. */
function inResult(position: number): string {
  return sentence('imports.previewEventInResult', { n: formatCount(position) });
}

type EventPairProps = Writing &
  Readonly<{
    /** The event of the result, at its position. */
    position: number;
    event: AcceptedEvent;
    /** The event it resembles: a saved one, or an earlier one of the result. */
    other: SavedEvent | ResultEvent;
    /** Whether the pair holds the first label "Type" of the preview, which opens its definition (CL-IHM-26). */
    hasFirstType?: boolean;
    /** What stands under the pair. */
    children?: ReactNode;
  }>;

/**
 * An event of the result beside the event that it resembles, saved or earlier in the result
 * (IMP-25, IMP-26, CL-IMP-38): side by side on a wide screen, one under the other on a
 * phone, each with its date, type, description and sources.
 */
export function EventPair({
  position,
  event,
  other,
  hasFirstType = false,
  children,
  ...writing
}: EventPairProps): ReactNode {
  const resembled =
    'position' in other
      ? { heading: inResult(other.position), facts: resultFacts(other.event, writing) }
      : {
          heading: sentence('imports.previewEventSaved'),
          facts: savedFacts(other, writing),
        };
  return (
    <div className="flex flex-col gap-3">
      <ul className="grid gap-3 md:grid-cols-2">
        <PairSide
          heading={inResult(position)}
          facts={resultFacts(event, writing)}
          hasFirstType={hasFirstType}
        />
        <PairSide {...resembled} hasFirstType={false} />
      </ul>
      {children}
    </div>
  );
}
