// compose.ts: the composition of each message kind at send time (TEL-02, TEL-23): the data of
// its template read from the current state of its facts, never from a text stored before,
// the text the templates write from it, and the state of each fact, which the send checks.
// It only reads: no write, no handler, no task (module map section 11).

import { asc, eq } from 'drizzle-orm';

import {
  notificationMessageEvents,
  notificationMessageFacts,
  notificationMessages,
} from '@/lib/db';
import { absoluteUrl } from '@/lib/navigation';
import { getParam } from '@/lib/params';
import { err, ok } from '@/lib/result';

import { composeAlertUpdate } from './compose-alert-updates';
import { composeAlert } from './compose-alerts';
import { composeDigest, composeServiceMessage } from './compose-digests';
import { composeExportReminder, composeIncident, composeIncidentEnd } from './compose-incidents';
import { present } from './compose-reads';
import { composeDeadlineChanged, composeReminder, composeRequest } from './compose-requests';
import { composeProposal, composeTrackedResult } from './compose-results';
import { renderMessage } from './templates';

import type { ComposeMember } from './compose-digests';
import type {
  ComposeContext,
  ComposeOutcome,
  ComposeRefusal,
  FactRow,
  FactState,
  Reader,
} from './compose-reads';
import type { NotificationMessageRow } from './types';
import type { Result } from '@/lib/result';
import type { EpochMs } from '@/lib/time';

/** A message composed now: its text, links absolute, and the state of each of its facts. */
type ComposedMessage = Readonly<{ text: string; facts: readonly FactState[] }>;

/** How the data of one kind of message is composed, given how to compose a grouped one. */
type Composer = (context: ComposeContext, member: ComposeMember) => Promise<ComposeOutcome>;

/** The composer of a message of one fact, from its first fact; a message without any is refused. */
function oneFact(
  compose: (context: ComposeContext, fact: FactRow) => Promise<ComposeOutcome>,
): Composer {
  return async (context) => {
    const [fact] = context.facts;
    return fact === undefined ? err('fact_not_found') : compose(context, fact);
  };
}

// Each kind of message and how its data is composed (notifications.md section 1.3).
const COMPOSERS: ReadonlyMap<NotificationMessageRow['kind'], Composer> = new Map<
  NotificationMessageRow['kind'],
  Composer
>([
  ['backtest_request_to_do', oneFact(composeRequest)],
  ['deadline_changed', oneFact(composeDeadlineChanged)],
  ['deadline_reminder', oneFact(composeReminder)],
  ['alert', oneFact(composeAlert)],
  ['alert_update', oneFact(composeAlertUpdate)],
  ['tracked_game_result', oneFact(composeTrackedResult)],
  ['new_type_proposal', oneFact(composeProposal)],
  ['incident_end', oneFact(composeIncidentEnd)],
  ['export_reminder', oneFact(composeExportReminder)],
  ['incident_start', async (context) => composeIncident(context, 'incident_start')],
  ['incident_reminder', async (context) => composeIncident(context, 'incident_reminder')],
  ['pass_digest', async (context, member) => composeDigest(context, 'pass_digest', member)],
  [
    'quiet_hours_digest',
    async (context, member) => composeDigest(context, 'quiet_hours_digest', member),
  ],
  ['catch_up', async (context, member) => composeDigest(context, 'catch_up', member)],
  ['link_confirmation', async (context) => composeServiceMessage(context, 'link_confirmation')],
  ['test_message', async (context) => composeServiceMessage(context, 'test_message')],
  ['daily_cap_reached', async (context) => composeServiceMessage(context, 'daily_cap_reached')],
  [
    'chat_unlinked_notice',
    async (context) => composeServiceMessage(context, 'chat_unlinked_notice'),
  ],
]);

/**
 * The composer of a message read at `now` in the owner's `zone`, with links built on `base`:
 * its data, before its text. It composes a message alone, or for its line in a digest, as
 * every message that a digest groups, at any depth.
 */
function composerAt(
  db: Reader,
  settings: Readonly<{ now: EpochMs; zone: string; base: string; isDigestLine: boolean }>,
): ComposeMember {
  const { now, zone, base, isDigestLine } = settings;
  const composeAt: ComposeMember = async (messageId) => {
    const [message] = await db
      .select()
      .from(notificationMessages)
      .where(eq(notificationMessages.id, messageId));
    if (message === undefined) {
      return err('message_not_found');
    }
    const facts = await db
      .select()
      .from(notificationMessageFacts)
      .where(eq(notificationMessageFacts.messageId, messageId))
      .orderBy(asc(notificationMessageFacts.id));
    const events = await db
      .select({ eventId: notificationMessageEvents.playerEventId })
      .from(notificationMessageEvents)
      .where(eq(notificationMessageEvents.messageId, messageId))
      .orderBy(asc(notificationMessageEvents.playerEventId));
    const context: ComposeContext = {
      db,
      now,
      zone,
      message,
      facts,
      eventIds: events.map((row) => row.eventId),
      isDigestLine,
      url: (path) => `${base}${path}`,
    };
    const composeMember = composerAt(db, { ...settings, isDigestLine: true });
    return present(COMPOSERS.get(message.kind), 'composer')(context, composeMember);
  };
  return composeAt;
}

/**
 * The message `messageId` composed at `now` from the current state of its facts (TEL-02,
 * TEL-23): the sheet's frozen values and live expected game, the update entry, the stored
 * result, the request and its deadline (BKT-18), the proposal, the incidents and their
 * subjects, the export reminder, and for a digest the messages it groups, one line and one
 * link each. Its text names only the events of its rows (TEL-06) and never the type of an
 * intimate subject (DSN-35, CA-DSN-19); its links are absolute (TEL-07). Each fact says
 * whether it still holds and whether its game has started, for the send's check (TEL-23).
 * A message that no longer exists, a fact gone, a deployment without APP_BASE_URL, and an alert
 * whose profile values are not in yet or a digest that groups one are refused as values. A
 * message of a digest is composed for its line, which needs none of the event rows that the
 * digest carries (CL-TEL-31). It only reads; inside a transaction, pass it as `db`.
 */
export async function composeMessage(
  db: Reader,
  messageId: number,
  now: EpochMs,
): Promise<Result<ComposedMessage, ComposeRefusal>> {
  const base = absoluteUrl('');
  if (!base.ok) {
    return err('app_base_url_missing');
  }
  const zone = await getParam(db, 'display.timeZone');
  const compose = composerAt(db, { now, zone, base: base.value, isDigestLine: false });
  const composed = await compose(messageId);
  if (!composed.ok) {
    return composed;
  }
  const { data, facts } = composed.value;
  return ok({ text: renderMessage(data, zone), facts });
}
