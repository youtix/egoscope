// The English words of the journal's entries. From the glossary, as it writes them, with
// their first letter in lower case: the labels of the refusals, causes, notification
// categories and messages without a category that a message names inside a sentence. The
// service-role, category and level labels (section 4.1), the task names (section 9.1) and
// the incident names (section 9.2) are those of `valueLabel` of `@/lib/wording`, the sets
// `ServiceRole`, `JournalEntryCategory`, `JournalLevel`, `TaskKey` and `IncidentKind`. The
// journal's own words name the run triggers, the services and the Telegram conversations
// inside a sentence. Each table lists the codes of its stored set as pairs, code then words;
// the tests compare them with the glossary.
import type { ServiceRole, TaskRunTrigger } from './entries';

/** How a stranger's Telegram update reached the bot: the kind of its conversation (CL-TRV-21). */
export type ConversationKind = 'private' | 'group' | 'channel';

/** The words of each code of one stored set. */
export type Words<K extends string> = ReadonlyMap<K, string>;

/** A table of words, code then words; `K`, when not given, is the union of its codes. */
function words<const K extends string>(pairs: readonly (readonly [K, string])[]): Words<K> {
  return new Map(pairs);
}

/** The words of `code`, which its table holds for every code of its set (a test says so). */
export function wordsFor<K extends string>(table: Words<K>, code: K): string {
  const found = table.get(code);
  if (found === undefined) {
    throw new Error(`No words for the code ${code}.`);
  }
  return found;
}

/** The codes that `table` names, as the non-empty list that `z.enum` takes. */
export function codesOf<K extends string>(table: Words<K>): [K, ...K[]] {
  const [first, ...rest] = table.keys();
  if (first === undefined) {
    throw new Error('A table of words holds no code.');
  }
  return [first, ...rest];
}

export const TRIGGER_WORDS = words<TaskRunTrigger>([
  ['scheduled', 'scheduled'],
  ['on_demand', 'on-demand'],
]);

// Inside a sentence: "a call to the stats source failed".
export const SERVICE_WORDS = words<ServiceRole>([
  ['hosting', 'hosting'],
  ['database', 'database'],
  ['stats_source', 'stats source'],
  ['language_model', 'language model'],
  ['news_feeds', 'news feeds'],
  ['notifications', 'notification service'],
  ['trigger_service', 'task trigger'],
  ['backup_storage', 'backup storage'],
]);

export const CONVERSATION_WORDS = words<ConversationKind>([
  ['private', 'a private chat'],
  ['group', 'a group'],
  ['channel', 'a channel'],
]);

// Why a pasted research result was refused in full (`BlockingErrorKind`, CL-IMP-33).
export const BLOCKING_ERROR_WORDS = words([
  ['text_too_large', 'text too large'],
  ['no_result_found', 'no recognizable result'],
  ['several_results', 'several results pasted'],
  ['syntax_error', 'JSON syntax error'],
  ['cut_not_recoverable', 'result cut'],
  ['unknown_version', 'unknown format version'],
  ['not_a_backtest_result', 'not a backtest result'],
  ['other_request', 'result for another request'],
  ['player_not_found', 'player not found'],
  ['covered_types_invalid', 'covered types missing or not requested'],
  ['covered_period_invalid', 'covered period invalid'],
  ['events_missing', 'events list missing'],
]);

// What made a recalculation necessary (`VerdictChangeCause`, SEN-37).
export const CAUSE_WORDS = words([
  ['new_cases', 'new cases'],
  ['stats_correction', 'statistics correction'],
  ['baseline_updated', 'baseline updated'],
  ['manual_decision', 'manual decision'],
  ['event_dismissed', 'event dismissed'],
  ['parameter_change', 'parameter change'],
  ['recalculation', 'recalculation'],
  ['event_corrected_or_removed', 'event corrected or removed'],
  ['event_reinstated', 'event reinstated'],
  ['taxonomy_changed', 'taxonomy changed'],
]);

// The category of a Telegram message (`NotificationCategory`, TEL-24).
export const NOTIFICATION_CATEGORY_WORDS = words([
  ['backtest_requests', 'backtest requests'],
  ['alerts', 'alerts'],
  ['tracked_results', 'tracked results'],
  ['type_proposals', 'type proposals'],
  ['incidents', 'incidents'],
]);

// The kinds of Telegram messages that have no category, each named with its article
// (`ServiceMessageKind`, TEL-16, TEL-34).
export const SERVICE_MESSAGE_WORDS = words([
  ['link_confirmation', 'the link confirmation'],
  ['test_message', 'the test message'],
  ['pass_digest', 'the digest of a pass'],
  ['quiet_hours_digest', 'the digest of the quiet hours'],
  ['catch_up', 'the catch-up message'],
  ['daily_cap_reached', 'the daily cap message'],
  ['chat_unlinked_notice', 'the notice to a chat that is no longer linked'],
]);
