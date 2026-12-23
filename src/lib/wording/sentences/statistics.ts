/**
 * The fixed sentences of 07 Game statistics in English (glossary section 7), by name,
 * in commented groups, one per screen or task, each naming the requirements it serves.
 */
export const statisticsSentences = {
  // A player's next game, or none with the first reason that applies, whose label
  // `valueLabel('NoNextGameReason', …)` gives (STA-26, CL-STA-20)
  nextGame: 'Next game',
  noGameScheduled: 'No game scheduled',

  // The games block of the player page: his indicators, his next game, the baselines of his
  // season, the progress of a long fetch, why no statistics show while his mapping is to
  // establish, and the refetch (IHM-22, JOU-02, JOU-21, STA-26, STA-30, STA-41, STA-44,
  // STA-46, CL-STA-33)
  gamesBlockTitle: 'Statistics',
  gamesBlockNotRead: 'The app cannot read his statistics right now: try again in a few minutes.',
  gamesPlayed: 'Games played',
  minutesPerGame: 'Minutes per game',
  lastGamePlayed: 'Last game played',
  consecutiveGamesMissed: 'Consecutive games missed',
  noGamePlayed: 'No game played',
  noStatisticsYet: 'No statistics yet',
  noStatisticsReason:
    'His box scores are not read from the stats source yet: they come with the next statistics update, or ask for a refetch below.',
  phase: 'Phase',
  scheduleNotRead:
    'Not known yet: the schedule of {first} or {second} is not read from the stats source.',
  careerFetch: 'Career fetch',
  seasonsRead: '{read} of {total} {total|season|seasons}',
  estimatedEnd: 'Estimated end',
  mappingToEstablishReason:
    'No statistics are shown until his stats-source mapping is established: confirm it from the to-do list.',
  refetch: 'Refetch',
  refetchWhat: 'What to refetch',
  refetchHint:
    'A refetch reads the data again from the stats source, consolidated games included, and uses its quota. A game of an earlier season is refetched with its season.',
  refetchHistory: 'His whole history',
  refetchSeason: 'One season',
  refetchGame: 'One game of this season',
  refetchGameField: 'Game',
  refetchSubmit: 'Refetch the statistics',
  refetchRequested:
    'Refetch requested: the data will be read again in the order of the other requests, as the quota allows.',
  refetchNotRequested: 'The refetch was not requested',
  refetchChooseScope: 'Choose what to refetch: his whole history, one season or one game.',
  refetchChooseSeason: 'Choose one of his seasons in the list.',
  refetchChooseGame: 'Choose one of his games of this season in the list.',
  refetchGameGone: 'This game is no longer in the schedule: reload the page to choose another one.',
  refetchNotConfigured:
    'The stats source is not set up, so nothing can be refetched: set up its access first.',
  refetchNothingToRead:
    'Nothing to refetch yet: the stats source lists none of his seasons. Try again after the next statistics update.',
  refetchUnavailable: 'The app cannot request a refetch right now: try again in a few minutes.',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
