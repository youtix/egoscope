// The standing of every kind of entry of the journal (TRV-41), and its check against the kinds
// that the operations of `journal-audit.ts` give and against the tests of the other modules.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { JournalMessageKey } from '@/lib/journal';

/**
 * Where a kind of entry is proven: `produced` by an operation of the audit; `proven` by the
 * test of the module that writes it; or `to_come`, with the issue whose task will write it.
 */
type KindStanding =
  | Readonly<{ kind: 'produced' }>
  | Readonly<{ kind: 'proven'; test: string }>
  | Readonly<{ kind: 'to_come'; issue: string }>;

/** A kind whose standing the audit contradicts, and how. */
export type KindFinding = Readonly<{
  messageKey: string;
  problem: 'produced_but_not_listed' | 'listed_but_not_produced' | 'test_does_not_name_it';
}>;

type Standings<K extends JournalMessageKey> = Readonly<Record<K, KindStanding>>;

/** The standing `given` for each of `keys`, typed by them so that the record is complete by type. */
function listed<K extends JournalMessageKey>(
  given: KindStanding,
  ...keys: readonly K[]
): Standings<K>;
function listed(
  given: KindStanding,
  ...keys: readonly string[]
): Readonly<Record<string, KindStanding>> {
  return Object.fromEntries(keys.map((key) => [key, given]));
}

const provenBy = <K extends JournalMessageKey>(file: string, ...keys: readonly K[]): Standings<K> =>
  listed({ kind: 'proven', test: `src/lib/${file}.test.ts` }, ...keys);

const toCome = <K extends JournalMessageKey>(issue: string, ...keys: readonly K[]): Standings<K> =>
  listed({ kind: 'to_come', issue }, ...keys);

/**
 * The standing of each kind of the catalog (TRV-41): a kind left out fails the type check. The
 * task that writes a kind to come moves it to `produced`, with its operation, or to its test.
 */
export const JOURNAL_KINDS: Readonly<Record<JournalMessageKey, KindStanding>> = {
  ...listed(
    { kind: 'produced' },
    'task_run_succeeded',
    'links_checked',
    'profiles_recalculated',
    'service_call_failed',
    'incident_opened',
    'import_refused',
    'parameter_changed',
    'calculation_parameter_changed',
    'parameter_reset',
    'calculation_parameter_reset',
    'login_refused',
    'login_refused_while_locked',
    'login_locked',
    'trigger_refused',
    'event_withdrawn',
    'historical_event_corrected',
    'historical_event_deleted',
  ),
  ...provenBy('auth/account', 'password_reset'),
  ...provenBy('auth/lockout', 'password_change_refused', 'password_change_refused_while_locked'),
  ...provenBy('auth/log-out', 'logged_out_everywhere'),
  ...provenBy('auth/requests', 'password_changed'),
  ...provenBy(
    'backtests/edit',
    'backtest_request_updated',
    'backtest_request_reduced',
    'backtest_request_canceled',
  ),
  ...provenBy('backtests/prompt', 'backtest_prompt_copied'),
  ...provenBy('backtests/request', 'backtest_request_created'),
  ...provenBy('backtests/supplement-acceptance', 'supplement_accepted'),
  ...provenBy('backups/backup', 'backup_stored'),
  ...provenBy('calendar-events/derive-apply', 'calendar_event_derived', 'calendar_event_dropped'),
  ...provenBy(
    'collection/health',
    'press_source_went_down',
    'press_source_went_silent',
    'press_source_read_again',
    'press_source_articles_again',
  ),
  ...provenBy('collection/read-record', 'press_feed_moved'),
  ...provenBy(
    'collection/source-activation',
    'press_source_activated',
    'press_source_deactivated',
    'press_source_withdrawn',
  ),
  ...provenBy('collection/sources', 'press_source_added', 'press_source_edited'),
  ...provenBy('games/ingest', 'stats_status_unknown'),
  ...provenBy('games/mapping', 'mapping_confirmed', 'mapping_changed'),
  ...provenBy('incidents/hide', 'incident_hidden'),
  ...provenBy('incidents/lifecycle', 'warning_opened', 'reminder_opened', 'incident_closed'),
  ...provenBy(
    'notifications/dispatch-write',
    'telegram_message_deferred',
    'telegram_message_grouped',
  ),
  ...provenBy('notifications/event-messages', 'telegram_message_discarded'),
  ...provenBy(
    'notifications/linking',
    'telegram_link_code_refused',
    'telegram_linked',
    'telegram_unlinked',
  ),
  ...provenBy('players/add', 'player_added'),
  ...provenBy(
    'players/identity',
    'birthday_from_source',
    'player_identity_changed',
    'player_birthday_entered',
    'player_birthday_changed',
    'player_birthday_removed',
    'birthday_cleared_after_mapping_change',
  ),
  ...provenBy(
    'players/status',
    'player_paused',
    'player_reactivated',
    'player_withdrawn',
    'pause_suggestion_declined',
  ),
  ...provenBy('players/teams', 'player_team_change_observed', 'player_team_change_entered'),
  ...provenBy(
    'scheduler/execute',
    'task_run_failed',
    'task_run_interrupted',
    'task_run_source_late',
  ),
  ...provenBy(
    'scheduler/flush',
    'trigger_refusals_counted',
    'telegram_update_ignored',
    'telegram_updates_counted',
  ),
  ...provenBy('scheduler/missed', 'task_run_missed'),
  ...provenBy('scheduler/postponement', 'task_run_postponed'),
  ...provenBy('sensitivity/manual-decisions', 'case_excluded', 'case_reinstated'),
  ...provenBy('tasks/purge', 'data_purged'),
  ...provenBy('taxonomy/criterion-switch', 'criterion_switch_changed'),
  ...provenBy('taxonomy/lifecycle', 'type_rejected', 'type_reopened'),
  ...provenBy('taxonomy/merge', 'types_merged'),
  ...provenBy('taxonomy/modify', 'type_modified', 'type_modified_formally'),
  ...provenBy('taxonomy/proposals', 'type_proposal_saved'),
  ...provenBy('taxonomy/review-events', 'event_requalified', 'event_distributed'),
  ...provenBy('taxonomy/split', 'type_split'),
  ...provenBy('taxonomy/validate', 'type_validated'),
  ...provenBy('taxonomy/withdrawal', 'type_withdrawn', 'type_reactivated'),
  // Lot 1, still to come.
  ...toCome('#242', 'import_saved'),
  ...toCome('#235', 'player_data_deleted'),
  ...toCome('#251', 'installation_check_passed', 'installation_check_failed'),
  ...toCome('#254', 'statistics_refetch_requested'),
  // Lot 2, still to come: the audits of its areas prove them (TEL-34).
  ...toCome(
    '#980',
    'telegram_message_sent',
    'telegram_service_message_sent',
    'telegram_service_message_discarded',
    'telegram_daily_cap_reached',
  ),
  ...toCome('#221', 'telegram_message_failed', 'telegram_service_message_failed'),
  ...toCome('#981', 'telegram_test_message_failed'),
  ...toCome('#154', 'alert_sheet_produced'),
  ...toCome('#218', 'alert_sheet_event_added'),
  ...toCome('#902', 'press_articles_purged'),
  ...toCome(
    '#247',
    'article_classified_by_hand',
    'article_reclassification_requested',
    'article_rescued',
  ),
  ...toCome('#225', 'detected_event_dismissed', 'detected_event_reinstated'),
  ...toCome('#260', 'detected_event_corrected'),
  ...toCome('#246', 'detected_events_merged'),
};

/** Whether the file `test` of the repository exists and names the kind `messageKey`. */
function isNamedIn(test: string, messageKey: string): boolean {
  const file = path.join(import.meta.dirname, '..', test);
  return existsSync(file) && readFileSync(file, 'utf8').includes(`'${messageKey}'`);
}

/**
 * The kinds of `kinds` whose standing does not hold, given those that the audit `produced`
 * (TRV-41): a kind produced that is listed otherwise or not at all, a kind listed as produced
 * that nothing gave, and a kind whose test is missing or does not name it; none when all hold.
 */
export function kindsAtOdds(
  produced: ReadonlySet<string>,
  kinds: Readonly<Record<string, KindStanding>> = JOURNAL_KINDS,
): readonly KindFinding[] {
  const unlisted = [...produced]
    .filter((messageKey) => kinds[messageKey]?.kind !== 'produced')
    .map((messageKey) => ({ messageKey, problem: 'produced_but_not_listed' }) as const);
  const unproven = Object.entries(kinds).flatMap(([messageKey, standing]): KindFinding[] => {
    if (standing.kind === 'produced' && !produced.has(messageKey)) {
      return [{ messageKey, problem: 'listed_but_not_produced' }];
    }
    return standing.kind === 'proven' && !isNamedIn(standing.test, messageKey)
      ? [{ messageKey, problem: 'test_does_not_name_it' }]
      : [];
  });
  return [...unlisted, ...unproven];
}
