// The messages of Lot 2: the Telegram messages with their status (TEL-22, TEL-31, TEL-34),
// the alert sheets, the press sources and their reads (COL-39, COL-43), and the owner's
// actions on sources, articles and detected events (TRV-41). A Lot 2 object is named by
// its kind and identifier; a Telegram message or an alert sheet may name, beside it, the
// event it is about.
import type { KeyedMessage } from './message-types';

export const LOT2_MESSAGES = [
  // --- Telegram messages (11) -----------------------------------------------------
  {
    key: 'telegram_message_sent',
    category: 'telegram_message',
    subject: 'notificationMessage',
    params: { category: 'notificationCategory' },
    happened: 'A Telegram message about {category} was sent.',
    consequence: 'What it announced stays in the app.',
    whatToDo: 'nothing.',
  },
  {
    key: 'telegram_message_deferred',
    category: 'telegram_message',
    subject: 'notificationMessage',
    params: { category: 'notificationCategory', untilAt: 'instant' },
    happened: 'A Telegram message about {category} was deferred until {untilAt}.',
    consequence: 'It is sent then, unless what it announces no longer holds.',
    whatToDo: 'nothing.',
  },
  {
    key: 'telegram_message_grouped',
    category: 'telegram_message',
    subject: 'notificationMessage',
    params: { category: 'notificationCategory' },
    happened: 'A Telegram message about {category} was grouped into a digest.',
    consequence: 'The digest announces it with the others.',
    whatToDo: 'nothing.',
  },
  {
    key: 'telegram_message_discarded',
    category: 'telegram_message',
    subject: 'notificationMessage',
    params: { category: 'notificationCategory' },
    happened: 'A Telegram message about {category} was not sent.',
    consequence: 'What it would have announced stays in the app.',
    whatToDo: 'nothing.',
  },
  {
    key: 'telegram_message_failed',
    category: 'telegram_message',
    level: 'warning',
    subject: 'notificationMessage',
    params: { category: 'notificationCategory' },
    happened: 'A Telegram message about {category} could not be sent.',
    consequence: 'It is tried again later; what it announces stays in the app.',
    whatToDo: 'nothing; if the link is broken, link Telegram again in the notification settings.',
  },
  {
    key: 'telegram_daily_cap_reached',
    category: 'telegram_message',
    level: 'warning',
    happened: 'The daily cap of Telegram messages was reached.',
    consequence: 'Nothing more is sent before midnight; everything stays in the app.',
    whatToDo: 'nothing; you may raise the cap in the notification settings.',
  },
  {
    key: 'telegram_link_code_refused',
    category: 'telegram_message',
    level: 'warning',
    params: { conversation: 'conversation' },
    happened: 'A Telegram link code was refused, sent from {conversation}.',
    consequence: 'No chat was linked.',
    whatToDo:
      'nothing if it was not you; otherwise ask for a new code in the notification settings.',
  },
  {
    key: 'telegram_linked',
    category: 'user_action',
    happened: 'You linked a Telegram chat.',
    consequence: 'The notifications you turned on are sent to it.',
    whatToDo: 'nothing.',
  },
  {
    key: 'telegram_unlinked',
    category: 'user_action',
    happened: 'You unlinked the Telegram chat.',
    consequence: 'No notification is sent any more; everything stays in the app.',
    whatToDo: 'nothing.',
  },

  // --- Alert sheets (09): a sheet names, beside it, the event that joins it ---------
  {
    key: 'alert_sheet_produced',
    category: 'task_pass',
    subject: 'alertSheet',
    happened: '{subject} was produced: a profiled player has a new event.',
    consequence: 'It shows his profile for the type of that event.',
    whatToDo: 'nothing; you may read it in Alerts.',
  },
  {
    key: 'alert_sheet_event_added',
    category: 'task_pass',
    subject: 'alertSheet',
    happened: 'A new event joined {subject}.',
    consequence: 'The sheet shows it with its other events.',
    whatToDo: 'nothing.',
  },

  // --- Press sources and their reads (03) -------------------------------------------
  {
    key: 'press_source_added',
    category: 'user_action',
    subject: 'pressSource',
    happened: 'You added {subject}.',
    consequence: 'It is read at the next collection.',
    whatToDo: 'nothing.',
  },
  {
    key: 'press_source_edited',
    category: 'user_action',
    subject: 'pressSource',
    happened: 'You edited {subject}.',
    consequence: 'The next collection reads it as changed.',
    whatToDo: 'nothing.',
  },
  {
    key: 'press_source_activated',
    category: 'user_action',
    subject: 'pressSource',
    happened: 'You activated {subject}.',
    consequence: 'It is read again at the next collection.',
    whatToDo: 'nothing.',
  },
  {
    key: 'press_source_deactivated',
    category: 'user_action',
    subject: 'pressSource',
    happened: 'You deactivated {subject}.',
    consequence: 'It is no longer read.',
    whatToDo: 'nothing.',
  },
  {
    key: 'press_source_withdrawn',
    category: 'user_action',
    subject: 'pressSource',
    happened: 'You withdrew {subject}.',
    consequence: 'It is no longer read, and the articles already collected stay.',
    whatToDo: 'nothing.',
  },
  // The health of a source (COL-41 to COL-43, CA-TRV-13, CL-COL-06): it goes down, it goes
  // silent, and the two ends of an interruption, a read that succeeds again and a read that
  // brings a new article again. Its incident journals its own opening and closing beside them.
  {
    key: 'press_source_went_down',
    category: 'task_pass',
    level: 'incident',
    subject: 'pressSource',
    params: { runCount: 'count', since: 'instant' },
    happened:
      'The feed of {subject} could not be read in {runCount} collection {runCount|run|runs} in a row.',
    consequence:
      'Its articles have not been collected since {since}, and it is still read at each collection.',
    whatToDo:
      'open the list of press sources and check its address; if the outlet changed it, replace it.',
  },
  {
    key: 'press_source_went_silent',
    category: 'task_pass',
    level: 'warning',
    subject: 'pressSource',
    params: { since: 'instant' },
    happened: 'The feed of {subject} can be read but has brought no new article since {since}.',
    consequence: 'The outlet may have moved its feed, and its new articles would then be missed.',
    whatToDo:
      'open the list of press sources and check that the address of its feed is still the right one.',
  },
  {
    key: 'press_source_read_again',
    category: 'task_pass',
    subject: 'pressSource',
    params: { duration: 'duration' },
    happened: 'A read of {subject} succeeded again after an interruption of {duration}.',
    consequence: 'Its articles are collected again.',
    whatToDo: 'nothing.',
  },
  {
    key: 'press_source_articles_again',
    category: 'task_pass',
    subject: 'pressSource',
    params: { duration: 'duration' },
    happened: 'A read of {subject} brought a new article again after {duration} without one.',
    consequence: 'The source works again.',
    whatToDo: 'nothing.',
  },
  {
    key: 'press_feed_moved',
    category: 'task_pass',
    subject: 'pressSource',
    happened: 'The feed of {subject} gave a new address, which the collection followed this time.',
    consequence: 'The address saved for the source stays as it was.',
    whatToDo: 'if the outlet moved its feed, change the address of the source.',
  },
  {
    key: 'press_articles_purged',
    category: 'task_pass',
    subject: 'taskRun',
    params: { articleCount: 'count', excerptCount: 'count', traceCount: 'count' },
    happened:
      'The data purge deleted {articleCount} {articleCount|article|articles}, erased {excerptCount} {excerptCount|excerpt|excerpts} and let {traceCount} deduplication {traceCount|trace|traces} expire.',
    consequence: 'The articles that support an event stay.',
    whatToDo: 'nothing.',
  },

  // --- Articles and detected events (04) --------------------------------------------
  {
    key: 'article_classified_by_hand',
    category: 'user_action',
    subject: 'article',
    happened: 'You classified {subject} yourself.',
    consequence: 'Its facts are recorded as you chose.',
    whatToDo: 'nothing.',
  },
  {
    key: 'article_reclassification_requested',
    category: 'user_action',
    subject: 'article',
    happened: 'You asked for {subject} to be classified again.',
    consequence: 'It waits in the classification queue.',
    whatToDo: 'nothing.',
  },
  {
    key: 'article_rescued',
    category: 'user_action',
    subject: 'article',
    happened: 'You rescued {subject} from the articles found not relevant.',
    consequence: 'It is classified again.',
    whatToDo: 'nothing.',
  },
  {
    key: 'detected_event_dismissed',
    category: 'user_action',
    subject: 'event',
    happened: 'You dismissed {subject}.',
    consequence: 'It no longer counts in the calculations, and the profiles are recalculated.',
    whatToDo: 'nothing.',
  },
  {
    key: 'detected_event_reinstated',
    category: 'user_action',
    subject: 'event',
    happened: 'You reinstated {subject}.',
    consequence: 'It counts again in the calculations, and the profiles are recalculated.',
    whatToDo: 'nothing.',
  },
  {
    key: 'detected_event_corrected',
    category: 'user_action',
    subject: 'event',
    happened: 'You corrected {subject}.',
    consequence: 'Its case, the profiles concerned and its alert sheet are updated.',
    whatToDo: 'nothing.',
  },
  {
    key: 'detected_events_merged',
    category: 'user_action',
    subject: 'event',
    happened: 'You merged another event into {subject}.',
    consequence: 'The other event is erased, and its facts now belong to this one.',
    whatToDo: 'nothing.',
  },
] as const satisfies readonly KeyedMessage[];
