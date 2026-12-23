import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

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
const IDLE: SplitState = { status: 'idle' };
const SPLIT_TYPE = 'Split the type';
const ADD_SHEET = 'Add a sheet';
const REMOVE_SHEET = 'Remove this sheet';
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
  // The page read again, which shows the type at a later version.
  const readAgain = (version: number) => {
    view.rerender(screenAt({ ...original, version }));
  };
  return { ...view, sent, readAgain };
}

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

  it('[TAX-29] [TAX-12] [CL-TAX-09] offers two sheets, each with the eight points of its checklist, and one coverage question for the act', () => {
    shown(FEUD);

    const checklists = screen
      .getAllByRole('region', { name: /^Sheet \d+$/u })
      .map(
        (sheet) =>
          within(
            within(sheet).getByRole('group', { name: 'Clean and datable checklist' }),
          ).getAllByRole('checkbox').length,
      );
    expect(checklists).toStrictEqual([8, 8]);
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
    const { container } = shown(FEUD, {
      status: 'failed',
      message: 'Sheet 2 cannot be validated yet: put right what is listed below.',
      errors: { 'sheet-1-name': 'Enter a name for the type.' },
    });
    await user.type(nameOf(1), 'Answer to a coach');

    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));

    expect(
      await screen.findByText('Sheet 2 cannot be validated yet: put right what is listed below.'),
    ).toBeVisible();
    expect(nameOf(2)).toHaveAccessibleDescription(/Enter a name for the type\./u);
    expect(nameOf(1)).toHaveValue('Answer to a coach');
    expect(await violations(container)).toStrictEqual([]);
  });

  it('[CL-IHM-18] shows the type as it now stands after a change elsewhere, then splits the version it showed', async () => {
    const user = userEvent.setup();
    const { container, sent } = shown(FEUD, CHANGED, {
      status: 'failed',
      message: 'Sheet 1 cannot be validated yet: put right what is listed below.',
      errors: {},
    });

    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));

    expect(await screen.findByText('A dispute in public.')).toBeVisible();
    expect(screen.getAllByRole('button', { name: 'Type' })).toHaveLength(1);
    expect(await violations(container)).toStrictEqual([]);

    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));
    expect(await screen.findByText(/^Sheet 1 cannot be validated yet/u)).toBeVisible();
    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));

    expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([3, 5, 5]);
  });

  it('[CL-IHM-18] splits the version that the page shows once it is later than the one the notice showed', async () => {
    const user = userEvent.setup();
    const { sent, readAgain } = shown(FEUD, CHANGED);
    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));
    expect(await screen.findByText('A dispute in public.')).toBeVisible();

    readAgain(7);
    await user.click(screen.getByRole('button', { name: SPLIT_TYPE }));

    expect(sent.map(({ target }) => target.expectedVersion)).toStrictEqual([3, 7]);
  });

  it.each([
    [{ ...FEUD, status: 'withdrawn' }, 'Withdrawn type: only a validated type can be split.'],
    [
      { ...FEUD, isCalendarDerived: true },
      'This type is derived from the calendar, and such a type takes part in no split.',
    ],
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
