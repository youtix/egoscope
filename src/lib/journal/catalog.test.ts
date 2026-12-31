import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';
import { assertNoBettingWords } from '@/lib/wording';

import { JOURNAL_MESSAGES, messageOf } from './catalog';
import { JOURNAL_ENTRY_CATEGORIES } from './entries';
import { messageText, renderEntry } from './render';

import type { ResolvedMessage } from './catalog';
import type { ParamKind } from './message-types';
import type { ReferenceColumns } from './references';

const PARIS = 'Europe/Paris';
// One value of each kind, as a writer would give it.
const SAMPLES: Readonly<Record<ParamKind, unknown>> = {
  count: 1234,
  instant: toEpochMs(Date.UTC(2026, 10, 18, 0, 30)),
  duration: 3 * 3_600_000,
  task: 'purge',
  trigger: 'on_demand',
  service: 'stats_source',
  incident: { kind: 'quota_reached', service: 'language_model' },
  parameter: 'Journal retention',
  value: '120 days',
  conversation: 'group',
  refusal: 'syntax_error',
  cause: 'new_cases',
  notificationCategory: 'alerts',
  serviceMessage: 'catch_up',
  code: 'suspended',
};
// Every reference of an entry, each naming something.
const LIVE: ReferenceColumns = {
  playerId: '5b0d2f8e-3c41-4f6a-9d7e-2a1c8b9e4f60',
  playerEventId: 11,
  eventTypeId: 'media-storm',
  backtestRequestId: 12,
  importId: 13,
  caseId: 14,
  incidentId: 15,
  taskRunId: 16,
  lot2ObjectKind: null,
  lot2ObjectId: null,
};
// The same entry once every item it named was erased.
const ERASED: ReferenceColumns = {
  playerId: null,
  playerEventId: null,
  eventTypeId: null,
  backtestRequestId: null,
  importId: null,
  caseId: null,
  incidentId: null,
  taskRunId: null,
  lot2ObjectKind: null,
  lot2ObjectId: null,
};

/** Sample parameters for every parameter of `message`. */
function paramsOf(message: ResolvedMessage): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(message.params ?? {}).map(([name, kind]) => [name, SAMPLES[kind]]),
  );
}

/** The text of `key` with sample parameters, naming its subject or not. */
function textOf(key: string, references: ReferenceColumns): string {
  const message = messageOf(key);
  if (message === undefined) {
    throw new Error(`No message ${key}.`);
  }
  return renderEntry({ ...references, messageKey: key, messageParams: paramsOf(message) }, PARIS)
    .text;
}

/** The text of an entry of `key` whose stored parameters are `messageParams`, naming nothing. */
const storedText = (key: string, messageParams: unknown): string =>
  renderEntry({ ...ERASED, messageKey: key, messageParams }, PARIS).text;

const KEYS = JOURNAL_MESSAGES.map((message) => message.key);

const inOrder = (values: Iterable<string>): readonly string[] =>
  [...values].toSorted((left, right) => left.localeCompare(right, 'en'));

describe('the closed list of journal messages', () => {
  it('[TRV-41] names each message once, by a stored snake_case key', () => {
    expect(new Set(KEYS).size).toBe(KEYS.length);
    expect(KEYS.filter((key) => !/^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u.test(key))).toStrictEqual([]);
  });

  it('[TRV-41] [TEL-34] [CL-TRV-25] files every message under one category of the complete closed list, and uses them all', () => {
    const used = new Set(JOURNAL_MESSAGES.map((message) => message.category));

    expect(inOrder(used)).toStrictEqual(inOrder(JOURNAL_ENTRY_CATEGORIES));
  });

  it('[TRV-43] gives each message one of the three levels: info by default, warning, or incident', () => {
    const levels = new Set(KEYS.flatMap((key) => messageOf(key)?.level ?? []));

    expect(inOrder(levels)).toStrictEqual(['incident', 'info', 'warning']);
    expect(messageOf('task_run_succeeded')?.level).toBe('info');
    expect(messageOf('trigger_refused')?.level).toBe('warning');
    expect(messageOf('login_locked')?.level).toBe('incident');
  });

  it('[TRV-42] gives every message a text that says what happened, the consequence and what to do, every placeholder filled', () => {
    const texts = KEYS.flatMap((key) => [textOf(key, LIVE), textOf(key, ERASED)]);

    expect(texts.filter((text) => /[{}]/u.test(text))).toStrictEqual([]);
    expect(texts.filter((text) => !/^\S.+\. .+\. What to do: \S.+\.$/u.test(text))).toStrictEqual(
      [],
    );
  });

  it('[VUE-02] writes no betting word in any message', () => {
    const texts = KEYS.map((key) => textOf(key, LIVE));

    expect(() => {
      for (const text of texts) {
        assertNoBettingWords(text);
      }
    }).not.toThrow();
  });

  it('writes each kind of parameter for people, an instant in the owner zone and a count with its separator', () => {
    expect(textOf('task_run_missed', LIVE)).toBe(
      'Data purge did not run in time: it was due at Wed 18 Nov 2026, 01:30. A catch-up run starts at once, and the incident "Task not run" stays open until a run succeeds. What to do: nothing if the catch-up run succeeds; if tasks keep missing their time, check the task trigger on the app status screen.',
    );
    expect(textOf('data_purged', LIVE)).toBe(
      'The data purge deleted 1,234 items past their retention. Open incidents and the entries tied to them stay. What to do: nothing.',
    );
    expect(textOf('warning_opened', LIVE)).toBe(
      'The warning "Quota reached — Language model" was given. Nothing is lost yet; it ends by itself once its cause is gone. What to do: look at it on the app status screen.',
    );
  });

  it('[TRV-41] [TRV-61] [IHM-09] journals a refused password change as a refused login, in words true of a change', () => {
    const lockedUntilAt = SAMPLES.instant;

    expect([
      messageOf('password_change_refused')?.category,
      messageOf('password_change_refused_while_locked')?.category,
      storedText('password_change_refused', {}),
      storedText('password_change_refused_while_locked', { lockedUntilAt }),
    ]).toStrictEqual([
      'login_refused',
      'login_refused',
      'A password change was refused: the current password was wrong. After repeated failures, logins are refused for a while. What to do: nothing if it was you; otherwise change your password in the account settings, which closes every other session.',
      'A password change was refused while logins are locked, until Wed 18 Nov 2026, 01:30. No password is examined until then, the right one included. What to do: wait until then; if it was not you, change your password as soon as logins are allowed again, which closes every other session.',
    ]);
    expect([
      messageOf('password_change_refused')?.level,
      messageOf('password_change_refused_while_locked')?.level,
    ]).toStrictEqual(['warning', 'warning']);
  });

  it('[TRV-42] [CL-JOU-11] says that a changed mapping stops the statistics until an identity is confirmed, and where to confirm one', () => {
    expect([textOf('mapping_changed', LIVE), textOf('mapping_confirmed', LIVE)]).toStrictEqual([
      'You changed the stats-source mapping of a followed player. No statistics are fetched for him until you confirm an identity. What to do: choose his identity among the candidates on his edit screen.',
      'You confirmed the stats-source mapping of a followed player. His game statistics are fetched from the stats source. What to do: nothing.',
    ]);
  });

  it('[TEL-34] [TRV-42] names each message without a category by its kind in the entry of its sending', () => {
    const rest = 'was sent on Telegram. What it announced stays in the app. What to do: nothing.';

    expect(
      [
        'link_confirmation',
        'test_message',
        'pass_digest',
        'quiet_hours_digest',
        'catch_up',
        'daily_cap_reached',
        'chat_unlinked_notice',
      ].map((message) => storedText('telegram_service_message_sent', { message })),
    ).toStrictEqual([
      `The link confirmation ${rest}`,
      `The test message ${rest}`,
      `The digest of a pass ${rest}`,
      `The digest of the quiet hours ${rest}`,
      `The catch-up message ${rest}`,
      `The daily cap message ${rest}`,
      `The notice to a chat that is no longer linked ${rest}`,
    ]);
  });

  it('[TEL-34] [TRV-42] says of a message that could not be sent that a later message announces it, not that it is tried again', () => {
    expect(storedText('telegram_message_failed', { category: 'alerts' })).toBe(
      'A Telegram message about alerts could not be sent. What it announces stays in the app; if it still holds, a later message announces it once Telegram delivers again. What to do: nothing; if the link is broken, link Telegram again in the notification settings.',
    );
  });

  it('[TEL-34] journals a failed or discarded message without a category, a failure as a warning', () => {
    expect([
      storedText('telegram_service_message_failed', { message: 'pass_digest' }),
      storedText('telegram_service_message_failed', { message: 'link_confirmation' }),
      storedText('telegram_service_message_discarded', { message: 'quiet_hours_digest' }),
      storedText('telegram_service_message_discarded', { message: 'link_confirmation' }),
    ]).toStrictEqual([
      'The digest of a pass could not be sent on Telegram. What it announces stays in the app. What to do: nothing; if the link is broken, link Telegram again in the notification settings.',
      'The link confirmation could not be sent on Telegram. What it announces stays in the app. What to do: nothing; if the link is broken, link Telegram again in the notification settings.',
      'The digest of the quiet hours was not sent on Telegram. What it would have announced stays in the app. What to do: nothing.',
      'The link confirmation was not sent on Telegram. What it would have announced stays in the app. What to do: nothing.',
    ]);
  });

  it('[TEL-34] [TRV-41] files each entry of a message without a category under the Telegram messages, about the message that has a row', () => {
    const filed = [
      'telegram_service_message_sent',
      'telegram_service_message_failed',
      'telegram_service_message_discarded',
    ].map((key) => {
      const message = messageOf(key);
      return [message?.category, message?.level, message?.subject];
    });

    expect(filed).toStrictEqual([
      ['telegram_message', 'info', 'notificationMessage'],
      ['telegram_message', 'warning', 'notificationMessage'],
      ['telegram_message', 'info', 'notificationMessage'],
    ]);
  });

  it('[TEL-34] [CL-TEL-19] journals a failed test message, which leaves no row, in an entry about nothing', () => {
    const message = messageOf('telegram_test_message_failed');

    expect(storedText('telegram_test_message_failed', {})).toBe(
      'The test message could not be sent on Telegram. It is not tried again. What to do: check the Telegram link in the notification settings, then send another test.',
    );
    expect([message?.category, message?.level, message?.subject]).toStrictEqual([
      'telegram_message',
      'warning',
      'none',
    ]);
  });

  it('[TEL-34] shows a kind that has a category as it is stored, rather than by words it does not have', () => {
    expect(storedText('telegram_service_message_sent', { message: 'alerts' })).toBe(
      '"alerts" was sent on Telegram. What it announced stays in the app. What to do: nothing.',
    );
  });

  it('[CL-TRV-10] names a subject that exists, and says what became of one erased', () => {
    expect([textOf('player_paused', LIVE), textOf('player_paused', ERASED)]).toStrictEqual([
      'You paused a followed player. His profiles stay, and his cases waiting for their game are still measured. What to do: nothing.',
      'You paused a deleted player. His profiles stay, and his cases waiting for their game are still measured. What to do: nothing.',
    ]);
    expect(textOf('historical_event_corrected', ERASED)).toBe(
      'You corrected an item that no longer exists. Its case and the profiles concerned are recalculated. What to do: nothing.',
    );
  });

  it('[TRV-50] [CL-TRV-04] journals a stored backup with or without a run, in words that a failed rotation keeps true', () => {
    expect([textOf('backup_stored', LIVE), textOf('backup_stored', ERASED)]).toStrictEqual([
      'A backup of all the data was stored, encrypted, in the backup storage. The rotation then deletes the backups beyond the number kept; a deletion that fails opens the incident "Backup failed". What to do: nothing.',
      'A backup of all the data was stored, encrypted, in the backup storage. The rotation then deletes the backups beyond the number kept; a deletion that fails opens the incident "Backup failed". What to do: nothing.',
    ]);
    expect([messageOf('backup_stored')?.subject, messageOf('backup_stored')?.level]).toStrictEqual([
      'none',
      'info',
    ]);
  });

  it('[CL-TRV-10] writes the withdrawal of an event with no player, type or date', () => {
    expect(textOf('event_withdrawn', LIVE)).toBe(
      'An event was withdrawn. It and every trace of it are erased, and the profiles are recalculated. What to do: nothing.',
    );
  });

  it('agrees a noun with its count, one and many', () => {
    const one = {
      ...ERASED,
      messageKey: 'installation_check_failed',
      messageParams: { failedCount: 1 },
    };

    expect(renderEntry(one, PARIS).text).toMatch(
      /^The installation check found 1 service not working\./u,
    );
    expect(renderEntry({ ...one, messageParams: { failedCount: 2 } }, PARIS).text).toMatch(
      /^The installation check found 2 services not working\./u,
    );
  });

  it('names an incident by its glossary name, a quota incident followed by its service', () => {
    expect([
      storedText('incident_closed', { incident: { kind: 'stats_source_unavailable' } }),
      storedText('incident_closed', {
        incident: { kind: 'quota_reached', service: 'stats_source' },
      }),
    ]).toStrictEqual([
      '"Stats source unavailable" closed: its cause is gone. What it concerned works again. What to do: nothing.',
      '"Quota reached — Stats source" closed: its cause is gone. What it concerned works again. What to do: nothing.',
    ]);
  });

  it('shows a parameter that a damaged row holds as it is stored, or missing, rather than hiding the entry', () => {
    expect([
      storedText('data_purged', { count: 'many' }),
      storedText('data_purged', {}),
      storedText('data_purged', 7),
    ]).toStrictEqual([
      'The data purge deleted "many" items past their retention. Open incidents and the entries tied to them stay. What to do: nothing.',
      'The data purge deleted null items past their retention. Open incidents and the entries tied to them stay. What to do: nothing.',
      'The data purge deleted null items past their retention. Open incidents and the entries tied to them stay. What to do: nothing.',
    ]);
  });

  it('refuses, as bugs, an entry of no known message and a message that names no parameter of its own', () => {
    const unknown = { ...ERASED, messageKey: 'unknown_message', messageParams: {} };
    const broken: ResolvedMessage = {
      category: 'task_pass',
      level: 'info',
      subject: 'none',
      happened: 'It deleted {count} items.',
      consequence: 'Nothing else.',
      whatToDo: 'nothing.',
    };

    expect(() => renderEntry(unknown, PARIS)).toThrow(
      'The journal holds an entry of no known message: unknown_message.',
    );
    expect(() =>
      messageText(
        broken,
        { ...ERASED, messageKey: 'data_purged', messageParams: {} },
        {
          timeZone: PARIS,
          names: new Map(),
        },
      ),
    ).toThrow('A message names {count}, which is not one of its parameters.');
  });
});
