/**
 * The fixed sentences of 07 Game statistics in English (glossary section 7), by name,
 * in commented groups, one per screen or task, each naming the requirements it serves.
 */
export const statisticsSentences = {
  // A player's next game, or none with the first reason that applies, the labels of the
  // NoNextGameReason set (STA-26, CL-STA-20)
  nextGame: 'Next game',
  noGameScheduled: 'No game scheduled',
  offseason: 'Offseason',
  teamEliminated: 'Team eliminated',
  playerWithoutTeam: 'Player without a team',
  scheduleNotPublished: 'Schedule not published',

  // An area adds its groups above this line, one commented group per screen or task.
} as const;
