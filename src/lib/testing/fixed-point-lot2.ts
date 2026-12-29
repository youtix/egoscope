// The names of Lot 2 that the guard of the seeds leaves out (issue #993), and that
// fixed-point-lot2.test.ts proves to be waiting still. Internal to the module.

/**
 * The scenarios of Lot 2 that a pass still changes, until F-followups-coherent-seeds-lot2
 * settles them: a name leaves this list with its scenario.
 */
export const LOT_2_WAITING: readonly string[] = [
  'classification-queue-with-incident',
  'detected-events-with-every-mark',
  'player-with-exposure-counts',
  'open-alert-sheet',
  'below-threshold-and-not-covered',
  'closed-sheet-with-outcome',
  'late-and-canceled-sheets',
  'validation-table',
];
