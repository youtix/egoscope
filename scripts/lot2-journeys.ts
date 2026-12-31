/**
 * The folder of the Lot 2 installation journeys: the Lot 2 journeys that change or depend on the
 * state of the whole installation, run in the phone-lot2-installation project of
 * playwright.config.ts, on a server of their own, one file at a time, in the order of their names.
 * The number of a journey, `journey-NNN-<name>.spec.ts`, follows its instant, since the clock of
 * the server only moves forward: journey-000-start.spec.ts opens the run at the earliest one.
 * Both playwright.config.ts and lot2-journeys.test.ts, which proves the order, load this file.
 */
import { orderedFolderProblems } from './account-journeys';

import type { JourneyFolder } from './account-journeys';

/** The `testMatch` of the project: every spec file of e2e/lot2-installation/, none below it. */
export const LOT_2_INSTALLATION_MATCH = 'lot2-installation/*.spec.ts';

const START = 'journey-000-start.spec.ts';
// The control that sets the server's clock, back as well as forward.
const CLOCK_CONTROL = '/api/test/clock';
const CLOCK_PROBLEM = `names ${CLOCK_CONTROL}: the clock moves through e2e/fixtures/ticks.ts, which never sets it back`;

/**
 * Reads the folder of the Lot 2 installation journeys, `folder`: every file under
 * e2e/lot2-installation/, subfolders included, and its text. Gives the problems that
 * `orderedFolderProblems` finds in any folder of ordered journeys, and those of this folder
 * alone: 000 on another file than journey-000-start.spec.ts, that file missing, and a file,
 * helpers included, that names the clock control. Test support of the end-to-end tests: it cites
 * no requirement.
 */
export function lot2JourneyFolderProblems(folder: JourneyFolder): readonly string[] {
  return orderedFolderProblems(folder, {
    folder: 'e2e/lot2-installation',
    project: 'phone-lot2-installation',
    reserved: [{ numbers: ['000'], files: [START], holder: `${START} holds` }],
    required: [[START, 'is missing: it opens the run at the earliest instant']],
    ownProblem: (_, source) => (source.includes(CLOCK_CONTROL) ? CLOCK_PROBLEM : undefined),
  });
}
