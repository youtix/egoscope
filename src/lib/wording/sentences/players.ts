/**
 * The fixed sentences of 01 Followed players in English (glossary section 7), by name,
 * in commented groups, one per screen or task, each naming the requirements it serves.
 */
export const playersSentences = {
  // The list of followed players, each with his current team or none, and his status
  // (JOU-28, IHM-21, CL-JOU-20)
  currentTeam: 'Current team',
  withoutTeam: 'Without team',
  status: 'Status',

  // The identity block of the player page: his identity, his status and team histories,
  // and the status changes that his status allows (JOU-27, JOU-13, JOU-15, CL-JOU-03,
  // CL-JOU-12, CL-JOU-16, IHM-22)
  name: 'Name',
  addedOn: 'Added on',
  birthday: 'Birthday',
  noBirthday: 'birthday not recorded: no birthday events',
  noNameVariant: 'No spelling variant or nickname',
  ambiguous: 'Ambiguous',
  statusHistory: 'Status history',
  teamHistory: 'Team history',
  statusChanged: '{date}: changed from {from} to {to}',
  statusChangedWithReason: '{date}: changed from {from} to {to}, reason: {reason}',
  noStatusChange: 'His status has not changed since he was added.',
  teamChanged: '{date}: team changed from {from} to {to} ({origin})',
  enteredTeamChanged: '{date}: team changed from {from} to {to} ({origin}, {verification})',
  noTeamChange: 'No team change is recorded for him.',
  playerNotRead: 'The app cannot read this player right now: try again in a few minutes.',
  pause: 'Pause',
  withdraw: 'Withdraw',
  reactivate: 'Reactivate',
  pauseTitle: 'Pause {player}',
  withdrawTitle: 'Withdraw {player}',
  reactivateTitle: 'Reactivate {player}',
  confirmPause: 'Confirm the pause',
  confirmWithdrawal: 'Confirm the withdrawal',
  confirmReactivation: 'Confirm the reactivation',
  keepStatus: 'Keep his status',
  pauseDescription:
    'He leaves detection and alerts until you reactivate him; his data and open cases stay.',
  withdrawDescription:
    'He gets no more backtest requests, detection or alerts, and his request to do is canceled; his data stays, and his profiles are archived.',
  reactivateDescription: 'He counts again among the active players, within the maximum in force.',
  reason: 'Reason',
  reasonHint: 'Optional: choose the reason if one applies.',
  noReason: 'No reason',
  statusChangeDone: 'Status changed',
  statusNotChanged: 'Status not changed',
  statusNotSaved: 'The app cannot change his status right now: try again in a few minutes.',
  transitionNotAllowed:
    'His status no longer allows this change: reload the page to see what it allows.',

  // The full list, which refuses an addition or a reactivation, with its maximum and its
  // three ways out (JOU-05, JOU-20)
  fullList:
    'The list already has {max} active {max|player|players}, the maximum: pause or withdraw an active player, or raise the maximum in the settings, knowing that more players use more quota.',

  // The edit-identity screen: his name, his name variants, his current team and his day and
  // month of birth, with what a birthday change adds and drops (JOU-09, JOU-12, CL-JOU-13,
  // CL-JOU-16, CL-JOU-20, CL-IHM-18)
  nameVariantNumber: 'Name variant {n}',
  variantKind: 'Kind',
  variantText: 'Text',
  addNameVariant: 'Add a name variant',
  removeNameVariant: 'Remove this name variant',
  currentTeamHint: 'Another team, or Without team, records a team change that you entered.',
  birthdayHint: 'Day and month only: the year is never recorded.',
  birthdayNotRecorded: 'Not recorded',
  saveIdentity: 'Save the identity',
  identityNotSaved: 'The identity was not saved',
  identityNotStored: 'The app cannot save this identity right now: try again in a few minutes.',
  nameRequired: 'Enter his name as the press most often writes it.',
  variantRequired: 'Enter this name variant, or remove it.',
  variantDuplicate: 'This is already one of his names: change it or remove it.',
  impossibleBirthday: 'Choose a day that this month has.',
  birthdayChangePreview:
    'This birthday change adds {added} birthday {added|event|events} and {addedCases} {addedCases|case|cases}, and drops {dropped} {dropped|event|events} and {droppedCases} {droppedCases|case|cases}. Save the identity to apply it.',
  variantWritten: '{text} ({kind}, not ambiguous)',
  ambiguousVariantWritten: '{text} ({kind}, ambiguous)',
  identitySaved: 'Identity saved.',
  sharedNamesWarning: 'Some of his names are also names of other followed players.',
  sharedWith: 'Shared with {player}',
  openPlayerPage: 'Open the player page',

  // The add-a-player screen: the criteria recalled with their reasons, the active players
  // against the maximum, the current team, the candidates of the stats source, and what a
  // save refuses (IHM-66, JOU-01, JOU-04, JOU-09, JOU-10, CA-JOU-08, CL-JOU-04, CL-JOU-20,
  // CL-STA-29)
  criteriaTitle: 'Selection criteria',
  criterionLeague: 'He plays in the NBA.',
  criterionTalent:
    'He is a leading player with large, regular playing time: the effect sought supposes talent, and reduced playing time gives mostly doubtful cases.',
  criterionExposure:
    'The English and French press cover him widely: little exposure gives few events that the press reports and dates.',
  egoNotCriterion: 'Ego sensitivity is not an entry criterion: the backtest is there to reveal it.',
  activeAgainstMaximum: '{n} of {max} active {max|player|players}',
  chooseTeam: 'Choose his current team',
  teamsLoading: 'The teams come from the stats source, whose first read has not finished yet.',
  teamRequired: 'Choose the team he plays for now.',
  teamUnknown: 'This team is not in the list: choose another one.',
  findCandidates: 'Find the candidates',
  candidatesInSource: 'Candidates in the stats source',
  candidatesFound: '{n} {n|candidate|candidates} found',
  noCandidateFits: 'None of them: establish the mapping later',
  noCandidateFound:
    'No player of the stats source has a name close to these: check the spelling, or add him now and confirm his identity later.',
  candidatesFollowed: 'Already among your players',
  identityUnknown: 'The stats source no longer lists this player: find the candidates again.',
  identityFollowed: 'You already follow this player as {player}, so nothing was added.',
  checkSharedNames:
    'Nothing is saved yet: check the names shared with other players, then add him again.',
  saveNewPlayer: 'Add this player',
  playerNotAdded: 'The player was not added',
  playerNotStored: 'The app cannot add this player right now: try again in a few minutes.',
  directoryLoading:
    "The stats source's player directory is still loading. Candidates appear once it is ready.",

  // The stats-source mapping of the edit screen: the identity in force, or why none shows,
  // the confirmation of a candidate and the change of the mapping (JOU-10, JOU-12, IHM-56,
  // CL-JOU-04, CL-JOU-11)
  identityNotListed:
    'The stored player directory does not list the identity confirmed for him: its name, teams and seasons cannot be shown.',
  noCandidateReason:
    'No identity of the stats source has a name close to his yet. The search runs again at each statistics update.',
  noMappingRecorded: 'No stats-source mapping is recorded for him.',
  mappingNotRead:
    'The app cannot read his stats-source mapping right now: try again in a few minutes.',
  confirmIdentity: 'Confirm this identity',
  chooseIdentity: 'Choose an identity.',
  identityNotCandidate:
    'This identity is no longer among his candidates: reload the page, then choose again among the candidates shown.',
  identityTaken:
    'You already follow this identity as {player}: choose another one, or leave the mapping to establish.',
  changeMapping: 'Change the mapping',
  changeMappingTitle: 'Change his stats-source mapping?',
  changeMappingDescription:
    'The search for his identity starts again, and nothing is fetched for him until you confirm an identity.',
  keepMapping: 'Keep the mapping',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
