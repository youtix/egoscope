/**
 * The fixed sentences of 03 News collection in English (glossary section 7), by name,
 * in commented groups, one per screen or task, each naming the requirements it serves.
 */
export const collectionSentences = {
  // Source management: the refusals of a trial read and of an address already registered,
  // and the imprecise-dating warning (COL-02, COL-04, COL-07, DSN-02, CA-COL-01, CA-COL-02,
  // CA-COL-04, CL-COL-10)
  trialNotAWebAddress: 'Enter a feed address that starts with http:// or https://.',
  trialNotConfigured: 'Feeds cannot be read on this installation, so no source can be tried.',
  trialRequiresIdentification:
    'Only public sources that can be read without identification are accepted.',
  trialUnreachable: 'The feed could not be reached: check the address and try again.',
  trialHttpError: 'The feed answered with error {status}: check the address and try again.',
  trialNotAFeed:
    'This address leads to a page, not to a news feed: enter the address of the feed itself.',
  trialUnreadable:
    "The feed's content cannot be read: try again later, or try another feed of this outlet.",
  trialUndated:
    'No item of this feed gives a publication or update date, so it cannot be added as a source.',
  impreciseDating:
    'Items of this feed lack a time or a time zone, so its articles can rarely show that an event was public before a game.',
  addressAlreadyRegistered: 'This address is already registered for the source {outlet}.',

  // Source health: the press feeds in the installation check, one result per active source
  // and an overall one, each saying what to do (TRV-47, COL-41)
  feedCheckRead: 'The feed was read.',
  feedCheckUnreachable: 'The feed did not answer: open the press sources and check its address.',
  feedCheckHttpError:
    'The feed answered with error {status}: open the press sources and check its address.',
  feedCheckRequiresIdentification:
    'The feed now asks for identification: open the press sources and replace it with a public feed of the outlet.',
  feedCheckNotAFeed:
    'The address now leads to a page, not to a news feed: open the press sources and enter the address of the feed itself.',
  feedCheckUnreadable:
    "The feed's content cannot be read: if the next collection fails too, open the press sources and check its address.",
  feedCheckAllRead: 'Every active press source was read.',
  feedCheckSomeFailed:
    'At least one active press source could not be read: open the press sources and check the address of each one that failed.',
  feedCheckNoSource:
    'No press source is active, so no feed was read: add a source in the press sources.',
  feedCheckNotConfigured:
    'Feeds cannot be read on this installation: correct its configuration, then run the check again.',

  // The collection and detection hub: the status line of each entry and its empty states
  // (IHM-71, IHM-56)
  hubSources: '{k} {k|source|sources} active, {down} down, {silent} silent.',
  hubNoSource: 'No press source is active, so detection cannot work: add one in the press sources.',
  hubLastCollectionRun: 'Last run on {date}: {result}.',
  hubLastCollectionRunRunning: 'Last run on {date}: still running.',
  hubNoCollectionRun: 'No collection run yet: the first one starts at the next scheduled pass.',
  hubQueue: '{k} {k|article|articles} waiting for classification, {failed} failed.',
  hubNotRelevant: '{k} {k|article|articles} kept as not relevant.',
  hubLastDetectionRun: 'Last run on {date}: {k} {k|event|events} created.',
  hubNoDetectionRun: 'No detection run yet: the first one starts at the next scheduled pass.',
  hubNotRead: 'The collection and detection status could not be read: try again in a moment.',

  // The collection journal and the detail of a run: the filter by source, origin and period
  // and its refusals, the empty states, the pages, each entry with its origin, catch-up,
  // failures, gaps, incidents and counters, and the detail's per-source results and articles
  // (COL-46, COL-48, COL-49, CA-COL-25, CL-COL-04, CL-COL-05, CL-COL-06, CL-COL-07, CL-COL-19)
  journalRuns: 'Collection runs',
  journalSource: 'Source',
  journalAllSources: 'All sources',
  journalOrigin: 'Origin',
  journalAllOrigins: 'All origins',
  journalWithCatchUp: 'With catch-up',
  journalShowRuns: 'Show the runs',
  journalSourceUnknown: 'This source is not in the list: choose one of the sources offered.',
  journalOriginUnknown: 'This origin is not in the list: choose one of the origins offered.',
  journalNoRun: 'No run to show',
  journalNothingRun:
    'No collection has run yet. The journal fills at the next scheduled collection, or when you collect now.',
  journalNoRunMatches:
    'No run matches these filters. Choose another source, origin or period, or clear the filters.',
  journalPages: 'Pages of the runs',
  journalRunOf: 'Run of {start}',
  journalEnded: 'Ended',
  journalStillRunning: 'Still running',
  journalCatchUpSource: '{outlet}: articles up to {age} old admitted',
  journalFailedSources: 'Failed sources',
  journalGaps: 'Possible collection gaps',
  journalFromTo: 'From {start} to {end}',
  journalIncidents: 'Incidents',
  journalSourceIncident: '{incident} for {outlet}',
  journalIncidentOpened: 'Opened during this run',
  journalIncidentClosed: 'Closed during this run, after {duration}',
  journalIncidentOpenedAndClosed: 'Opened and closed during this run',
  journalCounters: 'Counters by source',
  journalTotal: 'Total',
  journalItemsRead: 'Items read',
  journalNewArticles: 'New articles',
  journalDuplicates: 'Duplicates',
  journalTooOld: 'Too old',
  journalIncomplete: 'Incomplete',
  journalUnsupportedLanguage: 'Unsupported language',
  journalDateAnomalies: 'Date anomalies',
  runResult: 'Result',
  runFailureReason: 'Failure reason',
  runReadAttempts: 'Read attempts',
  runUncollectedPeriod: 'Uncollected period (source deactivated)',
  runNewFeedAddress: 'New feed address',
  runInterruptionEnded: 'Interruption ended',
  runArticles: 'Articles',
  runArticleCollected: '{outlet}, first collected {date}',
  runArticlesNoLongerKept: '{k} {k|article|articles} no longer kept, purged or erased',
  runNoArticle: 'No article recorded',
  runNoArticleReason:
    'This run recorded no new article, so there is none to open. The next collection run records the new articles of its sources.',

  // The labels of a press source, read by the list of the sources and by their two forms, and
  // the answer to a change of a withdrawn one (IHM-36, COL-02, COL-05, COL-10, CL-COL-19)
  sourceOutletName: 'Outlet',
  sourceFeedAddress: 'Feed address',
  sourceLanguage: 'Language',
  sourceProposedAddress: 'Proposed address',
  sourceWithdrawn:
    'This source is withdrawn: it is no longer read and can no longer be changed, but you can add it again as a new source.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
