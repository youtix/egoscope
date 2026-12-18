import { paths } from '@/lib/navigation';
import { formatInstant, formatZoneStatement, toEpochMs } from '@/lib/time';
import {
  Badge,
  Card,
  DefinitionList,
  GlossaryTerm,
  LinkButton,
  PageHeader,
  StatusPill,
  TextLink,
} from '@/lib/ui';
import { formatCount, formatDecimal, sentence, valueLabel } from '@/lib/wording';

import { entryDetailsHref } from './schema';

import type { JournalEntryScreen } from './queries';
import type { JournalEntryView, JournalLevel, JournalObjectRef } from '@/lib/journal';
import type { Tone } from '@/lib/ui';
import type { ReactNode } from 'react';

// How the level of an entry stands out, its label always written (IHM-61, TRV-43).
const LEVEL_TONES: Readonly<Record<JournalLevel, Tone>> = {
  info: 'info',
  warning: 'warning',
  incident: 'danger',
};
// The technical detail that holds an instant, written in the owner's zone (TRV-71).
const INSTANT_DETAIL = 'at';
// The decimals of a measured technical detail that is not a whole number, such as a duration.
const DETAIL_DECIMALS = 1;

/** The address of a screen that an item leads to. */
type ItemRoute = ReturnType<
  (typeof paths)[
    | 'player'
    | 'event'
    | 'typeSheet'
    | 'request'
    | 'importResult'
    | 'case'
    | 'status'
    | 'pressSource'
    | 'alertSheet']
>;

/** The screen of an item that an entry leads to, from its identifier and the entry. */
type ItemPath = (id: string | number, entry: JournalEntryView) => ItemRoute | null;

const toStatus: ItemPath = () => paths.status();
const nowhere: ItemPath = () => null;

// Where each kind of item leads (IHM-38): its own screen; an incident and a task run the
// status screen, which lists them; an article and a Telegram message, which only Lot 2
// writes, nowhere until their screens exist.
const ITEM_PATHS: Readonly<Record<JournalObjectRef['kind'], ItemPath>> = {
  player: (id) => paths.player(String(id)),
  event: (id) => paths.event(Number(id)),
  eventType: (id) => paths.typeSheet(String(id)),
  backtestRequest: (id) => paths.request(Number(id)),
  import: (_, entry) =>
    entry.importRequestId === null ? null : paths.importResult(entry.importRequestId),
  case: (id) => paths.case(Number(id)),
  incident: toStatus,
  taskRun: toStatus,
  pressSource: (id) => paths.pressSource(Number(id)),
  article: nowhere,
  alertSheet: (id) => paths.alertSheet(Number(id)),
  notificationMessage: nowhere,
};

/** The screen of the item that `entry` is about, while it exists and has one (IHM-38). */
export function itemHref(entry: JournalEntryView): ItemRoute | null {
  const ref = entry.objectRef;
  return ref === null ? null : ITEM_PATHS[ref.kind](ref.id, entry);
}

/** One technical detail as the screen writes it: an instant in the owner's zone, a number by the formatters. */
function detailText(key: string, value: unknown, zone: string): string {
  if (key === INSTANT_DETAIL && typeof value === 'number') {
    return formatInstant(toEpochMs(value), zone, 'short');
  }
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) ? formatCount(value) : formatDecimal(value, DETAIL_DECIMALS);
  }
  return typeof value === 'string' ? value : JSON.stringify(value);
}

type EntryProps = Readonly<{ entry: JournalEntryView; zone: string }>;

/** The technical details of an entry, shown on demand, for the person who helps the owner (TRV-44). */
function TechnicalDetails({ entry, zone }: EntryProps): ReactNode {
  if (entry.technicalDetails === null) {
    return null;
  }
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-surface-muted p-3">
      <p className="text-sm font-medium">{sentence('crossCutting.journalDetailsFor')}</p>
      <DefinitionList
        items={Object.entries(entry.technicalDetails).map(([key, value]) => ({
          term: key,
          details: detailText(key, value, zone),
        }))}
      />
    </div>
  );
}

/**
 * One entry: when, its level and category, what happened, the consequence and what to do
 * (TRV-42, TRV-43), the link to its item (IHM-38) and its technical details when shown.
 */
function EntryBody({ entry, zone }: EntryProps): ReactNode {
  const href = itemHref(entry);
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{formatInstant(entry.occurredAt, zone, 'short')}</span>
        <StatusPill
          label={valueLabel('JournalLevel', entry.level)}
          tone={LEVEL_TONES[entry.level]}
        />
        <Badge label={valueLabel('JournalEntryCategory', entry.category)} />
      </div>
      <p>{entry.text}</p>
      {href !== null && <TextLink href={href} label={sentence('crossCutting.journalOpenItem')} />}
      <TechnicalDetails entry={entry} zone={zone} />
    </div>
  );
}

/** An entry of the list on its own. */
export function JournalEntry({ entry, zone }: EntryProps): ReactNode {
  return (
    <Card>
      <EntryBody entry={entry} zone={zone} />
    </Card>
  );
}

type PassProps = Readonly<{
  runs: readonly JournalEntryView[];
  zone: string;
  /** Whether the term is plain, an earlier pass of the screen opening its definition (IHM-15). */
  plainTerm: boolean;
}>;

/** The runs of one pass, together, in the order they ran (TRV-26). */
export function JournalPass({ runs, zone, plainTerm }: PassProps): ReactNode {
  return (
    <Card>
      <h2 className="text-lg leading-snug font-semibold">
        <GlossaryTerm term="pass" plain={plainTerm} />
      </h2>
      <ol className="flex flex-col gap-4">
        {runs.map((run) => (
          <li key={run.id}>
            <EntryBody entry={run} zone={zone} />
          </li>
        ))}
      </ol>
    </Card>
  );
}

/**
 * /journal?entry=<id>: one entry, the target of IHM-51's links, with the link that shows
 * its technical details (TRV-44) and the link back to every entry.
 */
export function OneEntry({ screen }: Readonly<{ screen: JournalEntryScreen }>): ReactNode {
  const { entry, zone, details } = screen;
  return (
    <>
      <PageHeader
        title={sentence('interface.activityJournal')}
        description={formatZoneStatement(zone)}
        actions={
          <LinkButton
            href={paths.journal()}
            label={sentence('crossCutting.journalSeeEveryEntry')}
          />
        }
      />
      <JournalEntry entry={entry} zone={zone} />
      {!details && (
        <LinkButton
          href={entryDetailsHref(entry.id)}
          label={sentence('crossCutting.journalShowDetails')}
        />
      )}
    </>
  );
}
