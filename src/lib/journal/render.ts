import { sentence } from '@/lib/wording';

import { messageOf } from './catalog';
import { nameKey, NO_NAMES } from './names';
import { writeParam } from './params';
import { subjectOf } from './references';

import type { ResolvedMessage } from './catalog';
import type { SubjectKind } from './message-types';
import type { ReferenceNames } from './names';
import type { JournalObjectRef, ObjectKind, ReferenceColumns } from './references';

/** A stored entry, as the text of its message is built from it. */
type StoredEntry = ReferenceColumns & Readonly<{ messageKey: string; messageParams: unknown }>;

/** An entry's text, built at display, and the object it leads to while that object exists. */
export type RenderedEntry = Readonly<{
  messageKey: string;
  text: string;
  objectRef: JournalObjectRef | null;
}>;

// How a text names a subject that still exists and whose name was not read: by what it is,
// the entry leading to it. One that an erasure removed reads as the glossary says
// (CL-TRV-10, section 7.4).
const LIVE_SUBJECTS: Readonly<Record<ObjectKind, string>> = {
  player: 'a followed player',
  event: 'an event',
  eventType: 'an event type',
  backtestRequest: 'a backtest request',
  import: 'an import',
  case: 'a case',
  incident: 'an incident',
  taskRun: 'a task run',
  pressSource: 'a press source',
  article: 'an article',
  alertSheet: 'an alert sheet',
  notificationMessage: 'a Telegram message',
};
const SUBJECT = 'subject';
const WHAT_TO_DO = 'What to do:';

// {name}, or the noun that agrees with the count `name`: {name|day|days}.
const PLACEHOLDER = /\{(?<name>[A-Za-z]+)(?:\|(?<one>[^{}|]+)\|(?<many>[^{}|]+))?\}/gu;

/** The parameter `name` of the stored parameters, whatever they hold. */
function storedParam(params: unknown, name: string): unknown {
  return typeof params === 'object' && params !== null ? Reflect.get(params, name) : undefined;
}

/** Where an entry's text is shown: the owner's zone and the names of the live objects. */
export type Display = Readonly<{ timeZone: string; names: ReferenceNames }>;

/**
 * How the text names the subject: by its name, read at display, or by what it is; or
 * what became of it once erased (CL-TRV-10).
 */
function designation(
  subject: SubjectKind,
  objectRef: JournalObjectRef | null,
  names: ReferenceNames,
): string {
  if (objectRef !== null) {
    return names.get(nameKey(objectRef))?.name ?? LIVE_SUBJECTS[objectRef.kind];
  }
  return subject === 'player'
    ? sentence('crossCutting.deletedPlayer')
    : sentence('crossCutting.itemNoLongerExists');
}

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The text of `message` for a stored entry: its three parts with the subject named, or
 * said to be erased, and each parameter written by its kind, instants in the zone of
 * `display` (TRV-42, CL-TRV-10).
 */
export function messageText(
  message: ResolvedMessage,
  entry: StoredEntry,
  display: Display,
): Omit<RenderedEntry, 'messageKey'> {
  const { timeZone, names } = display;
  const objectRef = subjectOf(message.subject, entry);
  const fill = (template: string): string =>
    template.replaceAll(
      PLACEHOLDER,
      (...[, name = '', one, many]: readonly (string | undefined)[]) => {
        if (name === SUBJECT) {
          return designation(message.subject, objectRef, names);
        }
        const kind = message.params?.[name];
        if (kind === undefined) {
          throw new Error(`A message names {${name}}, which is not one of its parameters.`);
        }
        const value = storedParam(entry.messageParams, name);
        if (one !== undefined && many !== undefined) {
          return value === 1 ? one : many;
        }
        return writeParam(kind, value, timeZone);
      },
    );
  const text = [
    capitalized(fill(message.happened)),
    capitalized(fill(message.consequence)),
    WHAT_TO_DO,
    fill(message.whatToDo),
  ].join(' ');
  return { text, objectRef };
}

/** The message of a stored entry; an entry of no message of the closed list is a bug. */
function resolved(messageKey: string): ResolvedMessage {
  const message = messageOf(messageKey);
  if (message === undefined) {
    throw new Error(`The journal holds an entry of no known message: ${messageKey}.`);
  }
  return message;
}

/** The object that a stored entry is about while it exists, which its text names (IHM-38). */
export function entrySubject(entry: StoredEntry): JournalObjectRef | null {
  return subjectOf(resolved(entry.messageKey).subject, entry);
}

/**
 * The text of a stored entry, built when it is displayed or exported from its message,
 * its parameters and its references (CL-TRV-10): what happened, the consequence and what
 * to do, the entry's instant saying when (TRV-42); a reference that an erasure nulled
 * reads "an item that no longer exists", or "a deleted player"; a live one reads by its
 * name in `names`, or by what it is when it has none there. Instants are written in
 * `timeZone`, the owner's (TRV-71). An entry of no message of the closed list is a bug.
 */
export function renderEntry(
  entry: StoredEntry,
  timeZone: string,
  names: ReferenceNames = NO_NAMES,
): RenderedEntry {
  const message = resolved(entry.messageKey);
  return { messageKey: entry.messageKey, ...messageText(message, entry, { timeZone, names }) };
}
