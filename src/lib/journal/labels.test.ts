import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { incidents, journalEntries, notificationMessages, taskRuns } from '@/lib/db';
import { valueLabel } from '@/lib/wording';

import {
  BLOCKING_ERROR_WORDS,
  CAUSE_WORDS,
  codesOf,
  NOTIFICATION_CATEGORY_WORDS,
  SERVICE_MESSAGE_WORDS,
  SERVICE_WORDS,
  TRIGGER_WORDS,
  wordsFor,
} from './labels';

import type { Words } from './labels';

const GLOSSARY = readFileSync(
  path.join(import.meta.dirname, '../../../docs/engineering/glossary.md'),
  'utf8',
);
// A code in a table cell, as the glossary writes it: "`task_pass`".
const CODE_CELL = /^`(?<code>[a-z_-]+)`$/u;
// What follows the name of the two quota incidents: "Quota reached — {service function}".
const SERVICE_FUNCTION = ' — {service function}';
// The kinds of Telegram messages that have a category (notifications domain model §4). The
// journal comes before `notifications` in the module order, so it cannot ask that module.
const KINDS_WITH_A_CATEGORY = [
  'backtest_request_to_do',
  'deadline_changed',
  'deadline_reminder',
  'alert',
  'alert_update',
  'tracked_game_result',
  'new_type_proposal',
  'incident_start',
  'incident_reminder',
  'incident_end',
  'export_reminder',
];

/** The cells of the table rows of `text`, trimmed. */
const rows = (text: string): readonly (readonly string[])[] =>
  text
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .map((line) => line.split('|').map((cell) => cell.trim()));

/** The table of glossary section 4.1 that follows the heading of the set `name`: code, then UI label. */
function setLabels(name: string): ReadonlyMap<string, string> {
  const start = GLOSSARY.indexOf(`\`${name}\` — `);
  const table = GLOSSARY.slice(start, GLOSSARY.indexOf('\n\n', GLOSSARY.indexOf('\n|', start)));
  // A row of a set: an empty cell before the first bar, the French term, the code, the label.
  return new Map(
    rows(table).flatMap((cells) => {
      const code = CODE_CELL.exec(cells[2] ?? '')?.groups?.['code'];
      return code === undefined ? [] : [[code, cells[3] ?? ''] as const];
    }),
  );
}

/** The English names of glossary section `section` (9.1 or 9.2), by key. */
function namesOf(section: string, next: string): ReadonlyMap<string, string> {
  const table = GLOSSARY.slice(GLOSSARY.indexOf(`### ${section}`), GLOSSARY.indexOf(`### ${next}`));
  return new Map(
    rows(table).flatMap(([, key = '', name = '']) => {
      const code = CODE_CELL.exec(key)?.groups?.['code'];
      return code === undefined ? [] : [[code, name.replace(SERVICE_FUNCTION, '')] as const];
    }),
  );
}

/** A label inside a sentence: its first letter in lower case, unless it opens with an acronym. */
const inSentence = (label: string): string =>
  /^[A-Z]{2}/u.test(label) ? label : label.charAt(0).toLowerCase() + label.slice(1);

const lowered = (labels: ReadonlyMap<string, string>): ReadonlyMap<string, string> =>
  new Map([...labels].map(([code, label]) => [code, inSentence(label)]));

const inOrder = (codes: Iterable<string>): readonly string[] =>
  [...codes].toSorted((left, right) => left.localeCompare(right, 'en'));

describe('the words of the journal', () => {
  it('[TRV-41] [TRV-43] labels every category and every level that an entry stores through valueLabel, as glossary section 4.1 does', () => {
    const categories = setLabels('JournalEntryCategory');
    const levels = setLabels('JournalLevel');
    expect(
      journalEntries.category.enumValues.map((code) => valueLabel('JournalEntryCategory', code)),
    ).toStrictEqual(journalEntries.category.enumValues.map((code) => categories.get(code)));
    expect(
      journalEntries.level.enumValues.map((code) => valueLabel('JournalLevel', code)),
    ).toStrictEqual(journalEntries.level.enumValues.map((code) => levels.get(code)));
    expect(inOrder(categories.keys())).toStrictEqual(inOrder(journalEntries.category.enumValues));
    expect(inOrder(levels.keys())).toStrictEqual(inOrder(journalEntries.level.enumValues));
  });

  it('[TRV-26] names every scheduled task and every incident kind as glossary section 9 does', () => {
    const taskNames = new Map(
      taskRuns.taskKey.enumValues.map((key) => [key, valueLabel('TaskKey', key)]),
    );
    const incidentNames = new Map(
      incidents.kind.enumValues.map((kind) => [kind, valueLabel('IncidentKind', kind)]),
    );

    expect(taskNames).toStrictEqual(namesOf('9.1', '9.2'));
    expect(incidentNames).toStrictEqual(namesOf('9.2', '9.3'));
  });

  it('names every service role and every run trigger inside a sentence', () => {
    expect(inOrder(SERVICE_WORDS.keys())).toStrictEqual(inOrder(incidents.serviceRole.enumValues));
    expect(inOrder(TRIGGER_WORDS.keys())).toStrictEqual(inOrder(taskRuns.trigger.enumValues));
  });

  it('[CL-IMP-33] [TEL-34] names the refusals, causes and notification categories by their glossary labels', () => {
    expect(BLOCKING_ERROR_WORDS).toStrictEqual(lowered(setLabels('BlockingErrorKind')));
    expect(CAUSE_WORDS).toStrictEqual(lowered(setLabels('VerdictChangeCause')));
    expect(NOTIFICATION_CATEGORY_WORDS).toStrictEqual(lowered(setLabels('NotificationCategory')));
    expect(wordsFor(BLOCKING_ERROR_WORDS, 'syntax_error')).toBe('JSON syntax error');
  });

  it('[TEL-34] names the messages without a category by their glossary labels', () => {
    expect(SERVICE_MESSAGE_WORDS).toStrictEqual(lowered(setLabels('ServiceMessageKind')));
  });

  it('[TEL-34] gives every kind of Telegram message either a category or words of its own, never both', () => {
    expect(inOrder([...KINDS_WITH_A_CATEGORY, ...SERVICE_MESSAGE_WORDS.keys()])).toStrictEqual(
      inOrder(notificationMessages.kind.enumValues),
    );
  });

  it('refuses, as bugs, a code that its table lacks and a table without codes', () => {
    const empty: Words<string> = new Map();

    expect(() => wordsFor(empty, 'purge')).toThrow('No words for the code purge.');
    expect(() => codesOf(empty)).toThrow('A table of words holds no code.');
  });
});
