import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { checklistFor } from '@/lib/taxonomy';

import { SplitScreen } from './split-form';
import { splitFields } from './split-read';

import type { SplitTarget } from './schema';
import type { OriginalType } from './split-form';
import type { SplitState } from './split-refusals';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const FEUD: OriginalType = {
  id: 'public-feud',
  sheetHref: '/types/public-feud',
  name: 'Public feud',
  definition: 'A public dispute between the player and a named person.',
  version: 3,
  status: 'validated',
  isCalendarDerived: false,
};
// The eight points of the checklist of a research type, in their order (TAX-12).
const POINTS = checklistFor({ calendarDerivation: null });
const IDLE: SplitState = { status: 'idle' };
const SPLIT_TYPE = 'Split the type';
const ADD_SHEET = 'Add a sheet';
const REMOVE_SHEET = 'Remove this sheet';
const OFFLINE_REASON = 'Unavailable offline: connect to the internet to do this.';
const WITHDRAWN = 'Withdrawn type: only a validated type can be split.';
const CALENDAR_DERIVED =
  'This type is derived from the calendar, and such a type takes part in no split.';
const COVERS_MORE = 'The new types together cover more than this type';
const DONE: SplitState = {
  status: 'split',
  original: { id: 'public-feud', name: 'Public feud' },
  types: [
    { id: 'answer-to-a-coach', name: 'Answer to a coach', href: '/types/answer-to-a-coach' },
    {
      id: 'answer-to-a-columnist',
      name: 'Answer to a columnist',
      href: '/types/answer-to-a-columnist',
    },
  ],
  toDistribute: { count: 1, href: '/types/public-feud/review-events' },
};

/** The screen of `original`, its action answering each attempt with the next of `answers`, and what it received. */
function shown(original: OriginalType, ...answers: readonly SplitState[]) {
  const sent: Readonly<{ target: SplitTarget; data: FormData }>[] = [];
  const action = vi.fn(async (target: SplitTarget, _previous: SplitState, data: FormData) => {
    sent.push({ target, data });
    await Promise.resolve();
    return answers[sent.length - 1] ?? IDLE;
  });
  const screenAt = (read: OriginalType) => (
    <SplitScreen action={action} original={read} {...splitFields(false)} />
  );
  const view = render(screenAt(original));
  // The page read again, as the owner returns to the app or its network returns (IHM-04):
  // the type as it now stands, `change` over what the screen first showed.
  const readAgain = (change: Partial<OriginalType>) => {
    view.rerender(screenAt({ ...original, ...change }));
  };
  return { ...view, sent, readAgain };
}

// The answer of an attempt whose second sheet, at index 1, has no name.
const SECOND_REFUSED: SplitState = {
  status: 'sheet_refused',
  prefix: 'sheet-1-',
  errors: { 'sheet-1-name': 'Enter a name for the type.' },
};

// The answer of an attempt on a version that is no longer the type's: the type now stands at 5.
const CHANGED: SplitState = {
  status: 'changed_elsewhere',
  message:
    'This changed on another device or in a scheduled task. Your input is kept below: compare it with the current version, then save again.',
  current: { version: 5, name: 'Public feud', definition: 'A dispute in public.' },
};

/** The WCAG 2.2 AA violations of `element`. */
async function violations(element: Element): Promise<readonly unknown[]> {
  const results = await axe.run(element, WCAG_22_AA);
  return results.violations;
}

/** The name field of the sheet titled "Sheet `n`". */
const nameOf = (n: number) =>
  within(screen.getByRole('region', { name: `Sheet ${String(n)}` })).getByRole('textbox', {
    name: 'Name',
  });

/** What the name field of each sheet shown holds, in the order of the screen. */
const namesTyped = () =>
  screen.getAllByRole<HTMLInputElement>('textbox', { name: 'Name' }).map((field) => field.value);

/** The names of the eight points of the checklist of the sheet `prefix`, in their order (TAX-12). */
const checklistNames = (prefix: string) => POINTS.map((point) => `${prefix}confirmed-${point}`);

const sheetRefused = (n: number) =>
  `Sheet ${String(n)} cannot be validated yet: put right what is listed below.`;

/** The refusal on the screen: the sentence of the summary, and whether the name of each sheet is refused. */
function refusalShown() {
  const names = screen.getAllByRole('textbox', { name: 'Name' });
  return {
    summary: screen.queryByRole('alert')?.querySelector('p')?.textContent ?? null,
    refusedNames: names.map((field) => field.getAttribute('aria-invalid') === 'true'),
  };
}

/** The button that removes the sheet titled "Sheet `n`". */
const removeButtonOf = (n: number) =>
  within(screen.getByRole('region', { name: `Sheet ${String(n)}` })).getByRole('button', {
    name: REMOVE_SHEET,
  });

describe('the split screen', () => {
  it('[TAX-29] [IHM-31] shows the name and the definition of the type to split, with a link to its sheet, and passes axe', async () => {
    const { container } = shown(FEUD);

    expect(screen.getByRole('link', { name: 'Open the sheet of this type' })).toHaveAttribute(
      'href',
      '/types/public-feud',
    );
    expect(screen.getByText('Public feud')).toBeVisible();
    expect(
      screen.getByText('A public dispute between the player and a named person.'),
    ).toBeVisible();
    expect(await violations(container)).toStrictEqual([]);
  });

  it('[TAX-29] [TAX-12] [CL-TAX-09] offers two sheets, each with the eight points of its checklist under its own names, and one coverage question for the act', () => {
    shown(FEUD);

    const points = screen
      .getAllByRole('group', { name: 'Clean and datable checklist' })
      .map((checklist) =>
        within(checklist)
          .getAllByRole('checkbox')
          .map((box) => box.getAttribute('name')),
      );
    expect(points).toStrictEqual([checklistNames('sheet-0-'), checklistNames('sheet-1-')]);
    expect(screen.getAllByRole('checkbox', { name: COVERS_MORE })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: REMOVE_SHEET })).not.toBeInTheDocument();
  });

  it('[IHM-15] opens the definition of each term at its first label only', () => {
    shown(FEUD);

    expect(screen.getByRole('button', { name: 'Type sheet' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Dating rule' })).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Type' })).toHaveLength(1);
    expect(
      screen.getByText(
        'The part of a type sheet that says how an event of the type gets its reference date, and whether its events are known in advance.',
      ),
    ).toBeInTheDocument();
  });

  it('[TAX-29] adds a sheet, then removes one, keeping what was typed in the others, never below two', async () => {
    const user = userEvent.setup();
    const { container } = shown(FEUD);

    await user.click(screen.getByRole('button', { name: ADD_SHEET }));
    await user.type(nameOf(1), 'Answer to a coach');
    await user.type(nameOf(2), 'Answer to a columnist');
    await user.type(nameOf(3), 'Answer to a referee');
    expect(await violations(container)).toStrictEqual([]);

    const secondSheet = screen.getByRole('region', { name: 'Sheet 2' });
    await user.click(within(secondSheet).getByRole('button', { name: REMOVE_SHEET }));

    // The third sheet becomes the second on the screen, its fields keeping their names.
    expect(nameOf(1)).toHaveValue('Answer to a coach');
    expect(nameOf(2)).toHaveAttribute('name', 'sheet-2-name');
    expect(nameOf(2)).toHaveValue('Answer to a referee');
    expect(screen.queryByRole('button', { name: REMOVE_SHEET })).not.toBeInTheDocument();
  });

  it('[TAX-29] offers ten sheets at most, then says why no other can be added, and a removed sheet comes back empty', async () => {
    const user = userEvent.setup();
    shown(FEUD);
    const addSheet = () => screen.getByRole('button', { name: ADD_SHEET });
    await user.click(addSheet());
    await user.type(nameOf(2), 'Answer to a columnist');
    await user.click(
      within(screen.getByRole('region', { name: 'Sheet 2' })).getByRole('button', {
        name: REMOVE_SHEET,
      }),
    );
    await user.click(addSheet());
    // The new third sheet takes the fields of the removed one, emptied.
    expect(nameOf(3)).toHaveAttribute('name', 'sheet-1-name');
    expect(nameOf(3)).toHaveValue('');

    for (let added = 3; added < 10; added += 1) {
      await user.click(addSheet());
    }

    expect(screen.getAllByRole('region', { name: /^Sheet \d+$/u })).toHaveLength(10);
    expect(addSheet()).toBeDisabled();
    expect(addSheet()).toHaveAccessibleDescription(
      'A split takes 10 sheets at most: remove one to add another.',
    );
  });

  it('[TAX-29] sends every sheet and the coverage answer, with the type and the version shown, then shows the new types and the events to distribute', async () => {
    const user = userEvent.setup();
    const { container, sent } = shown(FEUD, DONE);
    await user.type(nameOf(1), 'Answer to a coach');
    await user.type(nameOf(2), 'Answer to a columnist');
    await user.click(screen.getByRole('checkbox', { name: COVERS_MORE }));

    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));

    expect(
      await screen.findByText('Public feud is withdrawn, split into these types:'),
    ).toBeVisible();
    expect(
      sent.map(({ target, data }) => ({
        target,
        sent: [data.get('sheet-0-name'), data.get('sheet-1-name'), data.get('covers-more')],
      })),
    ).toStrictEqual([
      {
        target: { typeId: 'public-feud', expectedVersion: 3 },
        sent: ['Answer to a coach', 'Answer to a columnist', 'on'],
      },
    ]);
    expect(
      screen.getAllByRole('link').map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual([
      ['Open the sheet of this type', '/types/public-feud'],
      ['Answer to a coach', '/types/answer-to-a-coach'],
      ['Answer to a columnist', '/types/answer-to-a-columnist'],
      ['1 event to distribute', '/types/public-feud/review-events'],
    ]);
    expect(screen.queryByRole('button', { name: SPLIT_TYPE })).not.toBeInTheDocument();
    expect(await violations(container)).toStrictEqual([]);
  });

  it('[TAX-29] [TAX-12] keeps every sheet as typed when the split is refused, with the error beside its field', async () => {
    const user = userEvent.setup();
    const { container } = shown(FEUD, SECOND_REFUSED);
    await user.type(nameOf(1), 'Answer to a coach');

    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));

    const summary = await screen.findByRole('alert', { name: 'The type was not split' });
    expect(within(summary).getByText(sheetRefused(2))).toBeVisible();
    expect(nameOf(2)).toHaveAccessibleDescription(/Enter a name for the type\./u);
    expect(nameOf(1)).toHaveValue('Answer to a coach');
    expect(await violations(container)).toStrictEqual([]);
  });

  it('[CL-IHM-18] shows the type as it now stands after a change elsewhere, then splits the version it showed', async () => {
    const user = userEvent.setup();
    const { container, sent } = shown(FEUD, CHANGED, {
      status: 'failed',
      message: 'The app cannot split this type right now: try again in a few minutes.',
    });

    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));

    expect(await screen.findByText('A dispute in public.')).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Type' })).toHaveLength(1);
    expect(await violations(container)).toStrictEqual([]);

    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));
    expect(await screen.findByText(/^The app cannot split this type right now/u)).toBeVisible();
    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));

    expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([3, 5, 5]);
  });

  it('[CL-IHM-18] splits the version that the page shows once it is later than the one the notice showed', async () => {
    const user = userEvent.setup();
    const { sent, readAgain } = shown(FEUD, CHANGED);
    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));
    expect(await screen.findByText('A dispute in public.')).toBeVisible();

    readAgain({ version: 7 });
    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));

    expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([3, 7]);
  });

  it('[TAX-29] [IHM-04] keeps the result of the split once the page reads the type again, withdrawn by it', async () => {
    const user = userEvent.setup();
    const { container, readAgain } = shown(FEUD, DONE);
    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));
    await screen.findByRole('link', { name: '1 event to distribute' });

    readAgain({ status: 'withdrawn', version: 4 });

    expect(screen.getByText('Public feud is withdrawn, split into these types:')).toBeVisible();
    expect(screen.getAllByRole('link').map((link) => link.textContent)).toStrictEqual([
      'Open the sheet of this type',
      'Answer to a coach',
      'Answer to a columnist',
      '1 event to distribute',
    ]);
    expect(screen.queryByText(WITHDRAWN)).not.toBeInTheDocument();
    expect(await violations(container)).toStrictEqual([]);
  });

  it('[TAX-29] [IHM-04] [CL-IHM-18] keeps every sheet as typed once the type is withdrawn elsewhere, and says on the submit why it can no longer be split', async () => {
    const user = userEvent.setup();
    const { container, readAgain } = shown(FEUD);
    await user.click(screen.getByRole('button', { name: ADD_SHEET }));
    await user.type(nameOf(1), 'Answer to a coach');
    await user.type(nameOf(3), 'Answer to a referee');

    readAgain({ status: 'withdrawn', version: 4 });

    expect(namesTyped()).toStrictEqual(['Answer to a coach', '', 'Answer to a referee']);
    const submit = screen.getByRole('button', { name: SPLIT_TYPE });
    expect(submit).toBeDisabled();
    expect(submit).toHaveAccessibleDescription(WITHDRAWN);
    expect(await violations(container)).toStrictEqual([]);
  });

  it('[TAX-29] [IHM-04] splits the sheets kept while the type was withdrawn, once it is validated again', async () => {
    const user = userEvent.setup();
    const { sent, readAgain } = shown(FEUD);
    await user.type(nameOf(1), 'Answer to a coach');
    readAgain({ status: 'withdrawn', version: 4 });
    readAgain({ version: 5 });

    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));

    expect(
      sent.map(({ target, data }) => [target.expectedVersion, data.get('sheet-0-name')]),
    ).toStrictEqual([[5, 'Answer to a coach']]);
  });

  it('[TAX-29] [IHM-04] offers the form of a type validated since the page opened, and keeps its sheets once it is withdrawn again', async () => {
    const user = userEvent.setup();
    const { readAgain } = shown({ ...FEUD, status: 'withdrawn' });
    readAgain({ status: 'validated', version: 4 });
    await user.type(nameOf(1), 'Answer to a coach');

    readAgain({ status: 'withdrawn', version: 5 });

    expect(namesTyped()).toStrictEqual(['Answer to a coach', '']);
  });

  it('[TAX-29] shows no refusal of a sheet once it is removed, neither in the summary, nor on the sheet that takes its place, nor on the new one that takes its fields', async () => {
    const user = userEvent.setup();
    shown(FEUD, SECOND_REFUSED);
    await user.click(screen.getByRole('button', { name: ADD_SHEET }));
    await user.type(nameOf(3), 'Answer to a referee');
    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));
    await screen.findByRole('alert');
    expect(refusalShown()).toStrictEqual({
      summary: sheetRefused(2),
      refusedNames: [false, true, false],
    });

    await user.click(removeButtonOf(2));

    expect(namesTyped()).toStrictEqual(['', 'Answer to a referee']);
    expect(refusalShown()).toStrictEqual({ summary: null, refusedNames: [false, false] });

    await user.click(screen.getByRole('button', { name: ADD_SHEET }));

    // The new third sheet takes the fields of the removed one, without its error.
    expect(nameOf(3)).toHaveAttribute('name', 'sheet-1-name');
    expect(refusalShown()).toStrictEqual({ summary: null, refusedNames: [false, false, false] });
  });

  it('[TAX-29] shows no refusal of a removed sheet once another one is removed after it', async () => {
    const user = userEvent.setup();
    shown(FEUD, SECOND_REFUSED);
    await user.click(screen.getByRole('button', { name: ADD_SHEET }));
    await user.click(screen.getByRole('button', { name: ADD_SHEET }));
    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));
    await screen.findByRole('alert');
    expect(refusalShown()).toStrictEqual({
      summary: sheetRefused(2),
      refusedNames: [false, true, false, false],
    });

    await user.click(removeButtonOf(2));
    await user.click(removeButtonOf(2));

    expect(refusalShown()).toStrictEqual({ summary: null, refusedNames: [false, false] });
  });

  it('[TAX-29] names a refused sheet by the position it takes once a sheet before it is removed, its error still on its field', async () => {
    const user = userEvent.setup();
    shown(FEUD, SECOND_REFUSED);
    await user.click(screen.getByRole('button', { name: ADD_SHEET }));
    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));
    await screen.findByRole('alert');

    await user.click(removeButtonOf(1));

    expect(refusalShown()).toStrictEqual({ summary: sheetRefused(1), refusedNames: [true, false] });
  });

  it('[TAX-29] shows the refusal of a sheet that took the fields of a removed one, once an attempt refuses it in its turn', async () => {
    const user = userEvent.setup();
    shown(FEUD, SECOND_REFUSED, SECOND_REFUSED);
    await user.click(screen.getByRole('button', { name: ADD_SHEET }));
    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));
    await screen.findByRole('alert');
    await user.click(removeButtonOf(2));
    await user.click(screen.getByRole('button', { name: ADD_SHEET }));

    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));

    await screen.findByRole('alert');
    expect(refusalShown()).toStrictEqual({
      summary: sheetRefused(3),
      refusedNames: [false, false, true],
    });
  });

  it('[TAX-29] shows no refusal of a sheet removed while the attempt that sent it was still running', async () => {
    const user = userEvent.setup();
    const attempt = Promise.withResolvers<SplitState>();
    render(
      <SplitScreen action={async () => attempt.promise} original={FEUD} {...splitFields(false)} />,
    );
    await user.click(screen.getByRole('button', { name: ADD_SHEET }));
    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));
    await user.click(removeButtonOf(2));
    await user.click(screen.getByRole('button', { name: ADD_SHEET }));

    await act(async () => {
      attempt.resolve(SECOND_REFUSED);
      await attempt.promise;
    });

    await waitFor(() => {
      expect(screen.getByRole('button', { name: SPLIT_TYPE })).not.toHaveAttribute('aria-disabled');
    });
    expect(refusalShown()).toStrictEqual({ summary: null, refusedNames: [false, false, false] });
  });

  it('[TAX-29] [CL-BKT-06] [CL-TAX-14] says above the sheets what each is for, what the coverage question asks and the bounds of the threshold', () => {
    shown(FEUD);

    expect(
      screen.getByText(
        'Write one for each new type, two or more: they are all validated in the same act, each after its checklist.',
      ),
    ).toBeVisible();
    expect(
      screen.getByText(
        'Each new type is a research type: its events are dated by the press, as the rule of its sheet says.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('checkbox', { name: COVERS_MORE })).toHaveAccessibleDescription(
      'Check this when the new sheets take in facts that this type left out: the backtests already imported did not look for them, so a supplement is proposed for each player concerned.',
    );
    expect(
      screen.getAllByText(
        'Leave both empty for no threshold, or give 2 to 10 distinct outlets within 1 to 7 days.',
      ),
    ).toHaveLength(2);
  });

  it('[CL-IHM-18] titles the notice of a type changed elsewhere, with its current version and a link to its sheet', async () => {
    const user = userEvent.setup();
    shown(FEUD, CHANGED);
    await user.type(nameOf(1), 'Answer to a coach');

    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));

    expect(await screen.findByText('Changed elsewhere')).toBeVisible();
    expect(screen.getByText(/^This changed on another device/u)).toBeVisible();
    expect(screen.getByText('Current version')).toBeVisible();
    expect(
      screen
        .getAllByRole('link', { name: 'Open the sheet of this type' })
        .map((link) => link.getAttribute('href')),
    ).toStrictEqual(['/types/public-feud', '/types/public-feud']);
    expect(namesTyped()).toStrictEqual(['Answer to a coach', '']);
  });

  it('[IHM-58] makes the split unavailable offline, with its reason, and sends nothing', async () => {
    const user = userEvent.setup();
    const { container, sent } = shown(FEUD);
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    act(() => {
      globalThis.dispatchEvent(new Event('offline'));
    });

    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));

    expect(screen.getByRole('button', { name: SPLIT_TYPE })).toBeDisabled();
    expect(screen.getByRole('button', { name: SPLIT_TYPE })).toHaveAccessibleDescription(
      OFFLINE_REASON,
    );
    expect(sent).toStrictEqual([]);
    expect(await violations(container)).toStrictEqual([]);
  });

  it.each([
    [{ ...FEUD, status: 'withdrawn' }, WITHDRAWN],
    [{ ...FEUD, isCalendarDerived: true }, CALENDAR_DERIVED],
    [{ ...FEUD, status: 'withdrawn', isCalendarDerived: true }, CALENDAR_DERIVED],
  ] as const)(
    '[CL-TAX-20] [TAX-29] says why a type offers no split, and shows no form: %o',
    async (original, reason) => {
      const { container } = shown({ ...original, definition: null });

      expect(screen.getByText(reason)).toBeVisible();
      expect(screen.queryByRole('button', { name: SPLIT_TYPE })).not.toBeInTheDocument();
      expect(screen.queryByText('Definition')).not.toBeInTheDocument();
      expect(await violations(container)).toStrictEqual([]);
    },
  );
});
