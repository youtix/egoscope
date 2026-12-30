// The life of one event type through every type screen: explored, proposed, validated,
// corrected, merged, narrowed, split and withdrawn, then a type derived from the calendar,
// which takes part in neither a split nor a merge. Each screen has a journey of its own, on
// rows seeded in the state it needs; this one proves that each screen leaves the type in the
// state that the next one needs. It validates, merges, splits and withdraws types of the
// installation, so it runs on the account server, after every journey of a lower number. It
// logs in with the password that the access journeys leave and changes nothing of the
// account. It leaves the types of its instances and of its exploration, a request to do of
// its own player, and no general draft.
import completeResponse from '@data/fixtures/ai-exchange/exploration/complete-response.json' with { type: 'json' };

import { expect, test } from '../fixtures/test';
import { logInAsOwner } from './account-state';

import type { Locator, Page } from '@playwright/test';

// Nine steps over some forty screens, each checked by the accessibility watch: about two
// minutes on a quiet machine, and close to four on a busy one.
const JOURNEY_TIMEOUT_MS = 360_000;
// How long a requested recalculation may take, and how long one read of the sheet waits for
// its trend before the journey reads the sheet again.
const RECALCULATION_TIMEOUT_MS = 30_000;
const TREND_READ_TIMEOUT_MS = 2000;
// What this journey creates in each group: the two proposals of its exploration.
const EXPLORED = 2;

const NARROWING_REASON = 'A request that the player denies no longer counts.';
const WITHDRAWAL_REASON = 'Covered by the other new type.';

/** The groups of the Types screen that the journey reads. */
type Group = 'Proposed' | 'Validated' | 'Withdrawn';

/** The names of the two types of the exploration. */
type Explored = Readonly<{ complete: string; incomplete: string }>;

/** The item `index` of `list`, which a seed or a fixture writes: a missing one is a bug there. */
function nth<T>(list: readonly T[], index: number): T {
  const item = list[index];
  if (item === undefined) {
    throw new Error(`No item ${String(index)} in this list.`);
  }
  return item;
}

/** The exploration response of the fixtures, each of its types named with `key`. */
function explorationNamedWith(key: string): Readonly<{ text: string; names: Explored }> {
  const response = structuredClone(completeResponse);
  for (const type of response.proposed_types) {
    type.name = `${type.name} ${key}`;
  }
  const [complete, incomplete] = response.proposed_types;
  if (complete === undefined || incomplete === undefined) {
    throw new Error('The exploration response of the fixtures holds fewer than two types.');
  }
  return {
    text: JSON.stringify(response),
    names: { complete: complete.name, incomplete: incomplete.name },
  };
}

// --- The moves from screen to screen, each by the link that the owner follows ------------

const groupOf = (page: Page, group: Group): Locator =>
  page.getByRole('region', { name: group, exact: true });

/** Opens the Types screen from the navigation of the app. */
async function openTypes(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Types', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Types' })).toBeVisible();
}

/** Waits for the sheet of the type named `name`, whose first fact is its name. */
async function expectSheet(page: Page, name: string): Promise<void> {
  await expect(page.getByRole('heading', { level: 1, name: 'Type sheet' })).toBeVisible();
  await expect(page.getByRole('definition').first()).toHaveText(name);
}

/** Opens the sheet of the type named `name` from its group of the Types screen. */
async function openSheetFromTypes(page: Page, group: Group, name: string): Promise<void> {
  await openTypes(page);
  await groupOf(page, group).getByRole('link', { name, exact: true }).click();
  await expectSheet(page, name);
}

/** Follows the link of a result or of an empty state back to the sheet of `name`. */
async function returnToSheet(page: Page, name: string): Promise<void> {
  await page.getByRole('link', { name: 'Open the type sheet' }).click();
  await expectSheet(page, name);
}

/** Opens the page of the paused player named `name`, found from the Players screen. */
async function openPausedPlayer(page: Page, name: string): Promise<void> {
  await page.getByRole('link', { name: 'Players', exact: true }).click();
  await expect(page).toHaveURL('/players');
  await page.getByRole('combobox', { name: 'Status' }).selectOption({ label: 'Paused' });
  await page.getByRole('searchbox', { name: 'Search by name' }).fill(name);
  await page.getByRole('button', { name: 'Show the players' }).click();
  await expect(page).toHaveURL(/[?&]status=paused(?:&|$)/u);
  await page.getByRole('link', { name, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Player page' })).toBeVisible();
}

// --- What the screens show ---------------------------------------------------------------

/** The count of `group` on the Types screen, "3 types". */
const countIn = (page: Page, group: Group): Locator =>
  groupOf(page, group).getByText(/^\d+ types?$/u);

/** The number that the count of `group` writes. */
async function numberIn(page: Page, group: Group): Promise<number> {
  const count = await countIn(page, group).innerText();
  return Number(count.replace(/ types?$/u, ''));
}

/**
 * Expects the notice of the screen that shows to say `text`. The router keeps the screens it
 * came from, hidden, with the notice that each showed: a role finds none of those.
 */
async function expectSaved(page: Page, text: string): Promise<void> {
  await expect(page.getByRole('status').filter({ hasText: text })).toBeVisible();
}

/** The version `number` of the sheet that shows, an item of the list of its versions. */
function versionOf(page: Page, number: number): Locator {
  const title = new RegExp(`^Sheet version.* ${String(number)}$`, 'u');
  return page.getByRole('listitem').filter({ has: page.getByText(title) });
}

/** Expects the sheet to show one version per kind of `kinds`, numbered from 1, and no other. */
async function expectVersions(page: Page, kinds: readonly string[]): Promise<void> {
  await expect(page.getByRole('listitem').filter({ hasText: /^Sheet version/u })).toHaveCount(
    kinds.length,
  );
  for (const [index, kind] of kinds.entries()) {
    await expect(versionOf(page, index + 1)).toContainText(kind);
  }
}

/** Expects `version` to count the events that conform, reassigned and erased as `counts` (TAX-26). */
async function expectCounts(
  version: Locator,
  counts: readonly [conforms: string, reassigned: string, erased: string],
): Promise<void> {
  // Its date and its reason come before the counts, its supplements after them.
  await expect(version.getByRole('definition')).toHaveText([/\d/u, /./u, ...counts, /^\d+$/u]);
}

/** Expects the status of the sheet that shows to be withdrawn, with its archived mark. */
async function expectWithdrawn(page: Page): Promise<void> {
  const status = page
    .getByRole('definition')
    .filter({ has: page.getByText('Archived', { exact: true }) });
  await expect(status).toContainText('Withdrawn');
}

/**
 * Reads the sheet that shows again until it has a trend and no recalculation in progress: a
 * type has a trend only once a recalculation gave a case to one of its events.
 */
async function waitForTrend(page: Page): Promise<void> {
  await expect(async () => {
    await page.reload();
    await expect(page.getByRole('term').filter({ hasText: /^Players$/u })).toBeVisible({
      timeout: TREND_READ_TIMEOUT_MS,
    });
    await expect(page.getByText('Recalculation in progress', { exact: true })).toHaveCount(0, {
      timeout: TREND_READ_TIMEOUT_MS,
    });
  }).toPass({ timeout: RECALCULATION_TIMEOUT_MS });
}

// --- The forms ---------------------------------------------------------------------------

/** Confirms each point of the checklist of `scope`. */
async function confirmChecklist(scope: Page | Locator): Promise<void> {
  const points = scope
    .getByRole('group', { name: 'Clean and datable checklist' })
    .getByRole('checkbox');
  await expect(points.first()).toBeVisible();
  const boxes = await points.all();
  for (const point of boxes) {
    await point.check();
  }
}

/** Validates the type of the validation screen that shows, whose sheet is complete. */
async function validate(page: Page): Promise<void> {
  await confirmChecklist(page);
  await page.getByRole('button', { name: 'Validate this type' }).click();
  await expectSaved(page, 'This type is validated.');
}

/** Follows "Validate this type" of a proposal's sheet, which its decisions and its versions offer. */
async function openValidation(page: Page): Promise<void> {
  await page.getByRole('link', { name: 'Validate this type' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'Validation' })).toBeVisible();
}

/** Answers `answer` to the question of the merged sheet that starts with `question`. */
async function answerMerge(page: Page, question: RegExp, answer: 'Yes' | 'No'): Promise<void> {
  await page
    .getByRole('radiogroup', { name: question })
    .getByRole('radio', { name: answer, exact: true })
    .check();
}

/** Qualifies the change typed in the edit screen, with its reason, and saves it. */
async function saveChange(page: Page, reason: string, scope?: string): Promise<void> {
  await page.getByRole('button', { name: 'Qualify the change' }).click();
  const kind = scope === undefined ? 'Formal change' : 'Substantive change';
  await expect(page.getByRole('radio', { name: kind })).toBeChecked();
  if (scope !== undefined) {
    await page.getByRole('radio', { name: scope }).check();
  }
  await page.getByRole('textbox', { name: /^Reason for the change/u }).fill(reason);
  await page.getByRole('button', { name: 'Save the change' }).click();
}

/** The event to review whose description is `description`, on the list of its type. */
const eventToReview = (page: Page, description: string): Locator =>
  page.getByRole('listitem').filter({ hasText: description });

/** Erases `event` for good, as one that fits no type, through both questions. */
async function erase(page: Page, event: Locator): Promise<void> {
  await event.getByRole('button', { name: 'Erase the event' }).click();
  await page
    .getByRole('alertdialog', { name: 'Erase this event?' })
    .getByRole('button', { name: 'Continue erasing' })
    .click();
  await page
    .getByRole('alertdialog', { name: 'Erase this event for good?' })
    .getByRole('button', { name: 'Erase the event for good' })
    .click();
}

/** Writes a complete sheet named `name` in `sheet`, and confirms its checklist. */
async function writeSheet(sheet: Locator, name: string): Promise<void> {
  const texts = {
    Name: name,
    Definition: 'A dated request of the player about their team.',
    'Inclusion criteria': 'A dated article reports the request.',
    'Exclusion criteria': 'A rumor that names no request.',
    'Dating rule': 'The day of the first article that reports the request.',
    Example: 'A national outlet reports the request of player A.',
  };
  for (const [field, text] of Object.entries(texts)) {
    await sheet.getByRole('textbox', { name: field }).fill(text);
  }
  await sheet.getByRole('combobox', { name: 'Documentation difficulty' }).selectOption('Medium');
  await confirmChecklist(sheet);
}

// --- The steps ---------------------------------------------------------------------------

/** Step 1: explores, creates both proposed types, and finds them in the list. */
async function explore(page: Page, response: string, types: Explored): Promise<void> {
  await page.getByRole('link', { name: 'Explore new types' }).click();
  await page.getByRole('button', { name: 'Generate the prompt' }).click();
  await page.getByRole('textbox', { name: 'Pasted text' }).fill(response);
  await page.getByRole('button', { name: 'Check the response' }).click();
  for (const title of ['Proposed type 1', 'Proposed type 2']) {
    await page
      .getByRole('region', { name: title })
      .getByRole('checkbox', { name: 'Create a proposal from this type' })
      .check();
  }
  await page.getByRole('button', { name: 'Create the ticked proposals' }).click();
  await expect(page.getByText('2 proposals created')).toBeVisible();

  await openTypes(page);
  for (const name of [types.complete, types.incomplete]) {
    await expect(groupOf(page, 'Proposed').getByRole('link', { name, exact: true })).toBeVisible();
  }
}

/** Step 2: validates `type`, accepts the supplement of `player`, and finds it on their page. */
async function validateAndAsk(page: Page, type: string, player: string): Promise<void> {
  await openSheetFromTypes(page, 'Proposed', type);
  await openValidation(page);
  await validate(page);
  const accept = page
    .getByRole('listitem')
    .filter({ hasText: player })
    .getByRole('button', { name: 'Accept the supplement' });
  await accept.click();
  await expect(accept).toHaveCount(0);

  await openPausedPlayer(page, player);
  const request = page
    .getByRole('region', { name: 'Backtest', exact: true })
    .getByRole('list', { name: 'Backtest requests' })
    .getByRole('listitem')
    .filter({ hasText: 'Type validated' });
  await expect(request).toContainText('To do');
  await request.getByRole('link').click();
  await expect(
    page.getByRole('definition').filter({ hasText: 'Type validated' }).getByRole('link'),
  ).toHaveText(type);
}

/** Step 3: completes the sheet of `type` from the refusal of its validation, then validates it. */
async function completeAndValidate(page: Page, type: string): Promise<void> {
  await openSheetFromTypes(page, 'Proposed', type);
  await openValidation(page);
  await expect(page.getByText('Missing: Exclusion criteria, Example.')).toBeVisible();
  await page.getByRole('link', { name: 'Edit the type sheet' }).click();
  await page
    .getByRole('textbox', { name: /^Exclusion criteria/u })
    .fill('A player whom an injury keeps out of the game.');
  await page
    .getByRole('textbox', { name: /^Example/u })
    .fill('The league announces the rosters without player A.');
  await page.getByRole('button', { name: 'Save the proposal' }).click();
  await expectSaved(page, 'Proposal saved. It still has no version.');
  await returnToSheet(page, type);
  await openValidation(page);
  await validate(page);
}

/** Step 4: makes a formal change of `type`, which its sheet keeps in its history alone. */
async function changeFormally(page: Page, type: string): Promise<void> {
  const reason = 'A clearer example.';
  await openSheetFromTypes(page, 'Validated', type);
  await page.getByRole('link', { name: 'Edit the type sheet' }).click();
  await page
    .getByRole('textbox', { name: /^Example/u })
    .fill('A national outlet reports that player A asked to leave team X.');
  await saveChange(page, reason);
  await expectSaved(page, 'Formal change saved, without a new version.');
  await returnToSheet(page, type);
  await expectVersions(page, ['Validation']);
  await expect(page.getByRole('listitem').filter({ hasText: reason })).toContainText(
    'Formal change',
  );
}

/** Step 5: merges `absorbed` into `survivor`, whose merged sheet covers every one of theirs. */
async function merge(page: Page, survivor: string, absorbed: readonly string[]): Promise<void> {
  await openTypes(page);
  await page.getByRole('link', { name: 'Merge', exact: true }).click();
  for (const name of [survivor, ...absorbed]) {
    await page.getByRole('checkbox', { name, exact: true }).check();
  }
  await page.getByRole('radio', { name: survivor, exact: true }).check();
  await page.getByRole('button', { name: 'Choose these types' }).click();
  await answerMerge(page, /^Does the merged sheet cover at least/u, 'Yes');
  await answerMerge(page, /^Does the merged sheet also cover/u, 'No');
  await confirmChecklist(page);
  await page.getByRole('button', { name: 'Merge these types' }).click();
  await expect(page.getByText(`The sheet of ${survivor} is now at version 2.`)).toBeVisible();

  await page.getByRole('link', { name: 'Type sheet', exact: true }).click();
  await expectSheet(page, survivor);
  await expectVersions(page, ['Validation', 'Merge']);
  await page.getByRole('link', { name: 'Review the events of this type' }).click();
  await expect(page.getByRole('heading', { name: 'No events to review' })).toBeVisible();

  await openSheetFromTypes(page, 'Withdrawn', nth(absorbed, 0));
  await expectWithdrawn(page);
  await page
    .getByRole('definition')
    .filter({ hasText: `Merged into ${survivor}` })
    .getByRole('link', { name: survivor, exact: true })
    .click();
  await expectSheet(page, survivor);
  // The recalculation that the merge requests gives the events their cases, and so raises the
  // versions of their rows: a choice made on a list read before it would be refused.
  await waitForTrend(page);
}

/** Step 6: narrows `type`, whose sheet shows, and settles its three events by one choice of each kind. */
async function narrow(
  page: Page,
  type: string,
  choices: Readonly<{
    conforming: string;
    reassigned: Readonly<{ event: string; to: string }>;
    erased: string;
  }>,
): Promise<void> {
  await page.getByRole('link', { name: 'Edit the type sheet' }).click();
  await page
    .getByRole('textbox', { name: /^Definition/u })
    .fill('A public report, which the player confirms, that they asked their team for a trade.');
  await saveChange(page, NARROWING_REASON, 'Narrows the type');
  await expectSaved(page, 'Substantive change saved as version 3.');
  await expect(page.getByText('3 events to requalify under the new version.')).toBeVisible();
  await page.getByRole('link', { name: 'Review the events to requalify' }).click();

  const keep = eventToReview(page, choices.conforming);
  await keep.getByRole('radio', { name: 'Conforms to the new version' }).check();
  await keep.getByRole('button', { name: 'Save the choice' }).click();
  await expect(keep).toHaveCount(0);

  const move = eventToReview(page, choices.reassigned.event);
  await move.getByRole('radio', { name: 'Reassigned to another validated type' }).check();
  await move
    .getByRole('combobox', { name: 'Validated type' })
    .selectOption({ label: choices.reassigned.to });
  await move.getByRole('button', { name: 'Save the choice' }).click();
  await expect(move).toHaveCount(0);

  await erase(page, eventToReview(page, choices.erased));
  await expect(page.getByRole('heading', { name: 'No events to review' })).toBeVisible();
  await returnToSheet(page, type);
  await expectVersions(page, ['Validation', 'Merge', 'Narrows the type']);
  await expectCounts(versionOf(page, 2), ['0', '0', '0']);
  await expectCounts(versionOf(page, 3), ['1', '1', '1']);
}

/** Step 7: splits `type`, whose sheet shows, into `into`, and gives its one event to the first. */
async function split(
  page: Page,
  type: string,
  { into, event }: Readonly<{ into: readonly [string, string]; event: string }>,
): Promise<void> {
  await page.getByRole('link', { name: 'Split this type' }).click();
  await writeSheet(page.getByRole('region', { name: 'Sheet 1' }), into[0]);
  await writeSheet(page.getByRole('region', { name: 'Sheet 2' }), into[1]);
  await page.getByRole('button', { name: 'Split the type' }).click();
  await page.getByRole('link', { name: '1 event to distribute' }).click();

  const give = eventToReview(page, event);
  await give.getByRole('combobox', { name: 'New type' }).selectOption({ label: into[0] });
  await give.getByRole('button', { name: 'Give the event this type' }).click();
  await expect(page.getByRole('heading', { name: 'No events to review' })).toBeVisible();
  await returnToSheet(page, type);
  await expectWithdrawn(page);

  await openTypes(page);
  for (const name of into) {
    await expect(groupOf(page, 'Validated').getByRole('link', { name, exact: true })).toBeVisible();
  }
}

/** Expects the page of `player` to list one event per type of `types`, newest first, and no other. */
async function expectEvents(page: Page, player: string, types: readonly string[]): Promise<void> {
  await openPausedPlayer(page, player);
  const events = page
    .getByRole('listitem')
    .filter({ has: page.getByText('Reference date', { exact: true }) });
  await expect(events.getByRole('link')).toHaveText([...types]);
}

/** Step 8: withdraws `type`, which has a trend, and finds the trend still there, archived. */
async function withdrawWithTrend(page: Page, type: string): Promise<void> {
  await openSheetFromTypes(page, 'Validated', type);
  await waitForTrend(page);
  await page.getByRole('textbox', { name: 'Reason', exact: true }).fill(WITHDRAWAL_REASON);
  await page.getByRole('button', { name: 'Withdraw this type' }).click();
  await expectWithdrawn(page);
  await expect(page.getByRole('definition').filter({ hasText: WITHDRAWAL_REASON })).toBeVisible();

  await page.getByRole('link', { name: 'Open the general trend' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^General trend/u })).toBeVisible();
  // The router keeps the sheet it came from, hidden, beside the trend.
  const trend = page.getByRole('main').filter({ visible: true });
  await expect(
    trend.getByText('Archived', { exact: true }).filter({ visible: true }),
  ).toBeVisible();
  await expect(trend.getByRole('link', { name: 'Open the case' })).toHaveCount(1);
}

/** Step 9: validates `derived`, derived from the calendar, which no split nor merge offers, unlike `research`. */
async function validateCalendarType(page: Page, derived: string, research: string): Promise<void> {
  await openSheetFromTypes(page, 'Proposed', derived);
  await openValidation(page);
  await validate(page);
  await returnToSheet(page, derived);
  await expect(page.getByRole('link', { name: 'Edit the type sheet' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Split this type' })).toHaveCount(0);

  await openTypes(page);
  await page.getByRole('link', { name: 'Merge', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: research, exact: true })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: derived, exact: true })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: derived, exact: true })).toHaveCount(0);
}

test.describe('the life of a type', () => {
  test('[IHM-31] [TAX-26] [SEN-19] follows one type from its exploration to its withdrawal by the links of the screens', async ({
    page,
    instance,
  }) => {
    test.setTimeout(JOURNEY_TIMEOUT_MS);
    const { types, player, events } = await instance.seed('own-types-to-merge');
    const { calendarDerived } = await instance.seed('own-types-to-validate');
    const { text, names } = explorationNamedWith(instance.key);
    const newTypes = [
      `Trade request confirmed ${instance.key}`,
      `Trade request withdrawn ${instance.key}`,
    ] as const;
    const choices = {
      conforming: nth(events, 0).description,
      reassigned: { event: nth(events, 1).description, to: names.incomplete },
      erased: nth(events, 2).description,
    };
    await logInAsOwner(page);
    await openTypes(page);
    const before = {
      proposed: await numberIn(page, 'Proposed'),
      validated: await numberIn(page, 'Validated'),
    };

    await test.step('explores and creates both proposed types', async () => {
      await explore(page, text, names);
      await expect(countIn(page, 'Proposed')).toHaveText(
        `${String(before.proposed + EXPLORED)} types`,
      );
    });

    await test.step('validates the complete type and asks a researched player', async () => {
      await validateAndAsk(page, names.complete, player.name);
    });

    await test.step('completes the other type from its refusal, then validates it', async () => {
      await completeAndValidate(page, names.incomplete);
      await openTypes(page);
      await expect(countIn(page, 'Validated')).toHaveText(
        `${String(before.validated + EXPLORED)} types`,
      );
    });

    await test.step('changes the first type formally, without a version', async () => {
      await changeFormally(page, names.complete);
    });

    await test.step('merges two types with events into it', async () => {
      await merge(page, names.complete, [nth(types, 0).name, nth(types, 1).name]);
    });

    await test.step('narrows it, and settles the events that the merge brought', async () => {
      await narrow(page, names.complete, choices);
    });

    await test.step('splits it, and reads the events left on the page of the player', async () => {
      await split(page, names.complete, { into: newTypes, event: choices.conforming });
      // The reassigned event is the later of the two.
      await expectEvents(page, player.name, [names.incomplete, newTypes[0]]);
    });

    await test.step('withdraws the first new type, whose trend stays, archived', async () => {
      await withdrawWithTrend(page, newTypes[0]);
    });

    await test.step('keeps a type derived from the calendar out of the split and the merge', async () => {
      await validateCalendarType(page, calendarDerived.name, names.incomplete);
    });
  });
});
