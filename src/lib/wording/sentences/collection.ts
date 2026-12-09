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

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
