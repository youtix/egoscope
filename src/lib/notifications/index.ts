// The public API of the Telegram notifications (module map, section 2.5): the types of
// types.ts, then one slot per other file that the plan gives the module, with the operations
// it will export. A task adds its exports in its own file's slot only (section 9).

// types.ts
export type {
  NewNotificationDailyCountRow,
  NewNotificationMessageEventRow,
  NewNotificationMessageFactRow,
  NewNotificationMessageRow,
  NewTelegramLinkCodeRow,
  NewTelegramLinkRow,
  NotificationDailyCountRow,
  NotificationMessageEventRow,
  NotificationMessageFactRow,
  NotificationMessageRow,
  TelegramLinkCodeRow,
  TelegramLinkRow,
} from './types';

// linking.ts: startLinking, confirmChatLink, unlink
export { confirmChatLink, startLinking, unlink } from './linking';
export type {
  LinkConfirmed,
  LinkingStart,
  LinkRefusal,
  LinkRequest,
  UnlinkRefusal,
} from './linking';
// inbound.ts: handleInbound
export { handleInbound, processUpdate } from './inbound';
export type { InboundOutcome } from './inbound';
// polling.ts: pollUpdates, checkLinkNow
export { checkLinkNow, pollingProbeState, pollUpdates, probeUpdates } from './polling';
export type { PollingProbeOutcome, PollReport } from './polling';
// compose.ts: the composition of each message kind (no operation of its own exposed)
// restraint.ts: the restraint rules of the sending (no operation of its own exposed)
// dispatch.ts: dispatch, with discardRefused and nextDueAt from its siblings dispatch-*.ts
export { dispatch } from './dispatch';
export type { DispatchContext, DispatchOutcome } from './dispatch';
export { discardRefused } from './dispatch-discards';
export { nextDueAt } from './dispatch-due';
// delivery.ts: sendTest, deliver, purgeExpired
// event-messages.ts: discardPendingFor, countSentAbout
export { discardPendingFor } from './event-messages';
export type { DiscardCause, DiscardTarget } from './event-messages';
// delete-messages.ts: deleteMessagesAbout
export { deleteMessagesAbout } from './delete-messages';
export type { DeletionOutcome, MessageLeft, SentMessage } from './delete-messages';
// message-references.ts: addEventToPendingMessages, moveEventReferences, moveCaseReferences, onCalendarEventDropped
export {
  addEventToPendingMessages,
  moveCaseReferences,
  moveEventReferences,
} from './message-references';
export type { MergeRefusal } from './message-references';
// calendar-drop.ts holds onCalendarEventDropped of the slot above, apart for the size of its test.
export { onCalendarEventDropped } from './calendar-drop';
// queries.ts: linkStatus, botUsername, messages, failedCount
export { botUsername, failedCount, linkStatus, messages } from './queries';
export type { BotCall, BotUnavailable, LinkStatus, MessageFilter, MessageView } from './queries';
// webhook.ts: registerWebhook, webhookStatus
export { registerWebhook, webhookStatus } from './webhook';
export type {
  DeliveryError,
  InboundMode,
  LastDeliveryError,
  PollingCause,
  WebhookRegistration,
  WebhookStatus,
  WebhookUnavailable,
  WebhookVariable,
} from './webhook';
// erase.ts: eraseEventData, erasePlayerData
// templates.ts, reminders.ts, switches.ts and the other dispatch-*.ts files are internal to the
// module: nothing of them is exported here.
