import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { FilterForm } from './filter-form';

import type { FilterField } from './filter-form';
import type { FieldErrors } from './form-context';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const SOURCES = [
  { value: '', label: 'Every source' },
  { value: 'harbor', label: 'Harbor Gazette' },
  { value: 'courier', label: 'Evening Courier' },
];

/** What the address applies to each field of the sample filter. */
type Applied = Readonly<{ source: string; title: string; from: string; to: string; late: boolean }>;

const UNFILTERED: Applied = { source: '', title: '', from: '', to: '', late: false };
const FILTERED: Applied = {
  source: 'courier',
  title: 'rookie',
  from: '2026-11-01',
  to: '2026-11-30',
  late: true,
};

const REFUSAL = {
  title: 'The filters were not applied',
  errors: {
    source: 'Choose a source of the list.',
    to: 'Choose an end date on or after the start date.',
  } satisfies FieldErrors,
};

/** The fields of a filter of collection runs, showing `applied`. */
function runFields(applied: Applied, hint?: string): readonly FilterField[] {
  return [
    { kind: 'choice', name: 'source', label: 'Source', options: SOURCES, value: applied.source },
    { kind: 'search', name: 'title', label: 'Title contains', value: applied.title },
    {
      kind: 'period',
      legend: 'Period',
      ...(hint !== undefined && { hint }),
      from: { name: 'from', label: 'Start date', value: applied.from },
      to: { name: 'to', label: 'End date', value: applied.to },
    },
    { kind: 'flag', name: 'late', label: 'Late runs only', checked: applied.late },
  ];
}

type RunFilterProps = Readonly<{
  applied?: Applied;
  hint?: string;
  resetLabel?: string;
  refusal?: typeof REFUSAL;
}>;

/** The filter of collection runs, on the address that applies `applied`. */
function RunFilter({
  applied = UNFILTERED,
  hint = 'Days in Paris time',
  ...rest
}: RunFilterProps): ReactNode {
  return (
    <FilterForm
      label="Runs"
      path="/players"
      fields={runFields(applied, hint)}
      applyLabel="Apply the filters"
      {...rest}
    />
  );
}

// The path of the screen, which the link back to the unfiltered view loads bare.
const SCREEN_PATH = '/players';

/** Puts the browser on the screen's address that applies `applied`, followed by `rest`, such as a page. */
function openAddress(applied: Applied, rest = ''): void {
  const { late, ...values } = applied;
  const query = new URLSearchParams({ ...values, ...(late && { late: 'on' }) }).toString();
  globalThis.history.replaceState(null, '', `${SCREEN_PATH}?${query}${rest}`);
}

/** Puts the browser on the screen's bare address, as the link back to the unfiltered view does. */
function openBareAddress(): void {
  globalThis.history.replaceState(null, '', SCREEN_PATH);
}

/** The form element of the filter of runs. */
function filterForm(): HTMLFormElement {
  const form = screen.getByRole('search', { name: 'Runs' });
  if (!(form instanceof HTMLFormElement)) {
    throw new TypeError('The filter is a form.');
  }
  return form;
}

// What applying Evening Courier alone sends, and the address that loads it.
const COURIER: Applied = { ...UNFILTERED, source: 'courier' };

/** Cancels the browser's own submission, which `next/form` leaves to it outside the router. */
function cancelSubmission(event: Event): void {
  event.preventDefault();
}

/** Lets the test submit the filter without the browser carrying the submission out, until it ends. */
function holdSubmissions(): void {
  globalThis.addEventListener('submit', cancelSubmission);
  onTestFinished(() => {
    globalThis.removeEventListener('submit', cancelSubmission);
  });
}

type User = ReturnType<typeof userEvent.setup>;

/** Chooses `option` as the source, as the owner does. */
async function chooseSource(user: User, option: string): Promise<void> {
  await user.selectOptions(screen.getByRole('combobox', { name: 'Source' }), option);
}

/** Applies Evening Courier on the bare address, then chooses Harbor Gazette before that application loads. */
async function applyCourierThenChooseHarbor(user: User): Promise<void> {
  await chooseSource(user, 'Evening Courier');
  await user.click(screen.getByRole('button', { name: 'Apply the filters' }));
  await chooseSource(user, 'Harbor Gazette');
}

const VERDICT_DEFINITION =
  'The conclusion of a profile or a trend: probable, possible or inconclusive.';
const PLAYER_DEFINITION = 'An NBA player you put on the follow list.';
const FRAGILE_DEFINITION =
  'A verdict whose level or direction changes when the case that supports it most is set aside; the profile confidence then drops one level.';

/** A choice, a search and a mark, each the first label of a glossary term when `hasTerms`. */
function termFields(hasTerms: boolean): readonly FilterField[] {
  return [
    {
      kind: 'choice',
      name: 'verdict',
      label: 'Verdict',
      term: hasTerms ? 'verdict' : undefined,
      options: [{ value: '', label: 'Every verdict' }],
      value: '',
    },
    {
      kind: 'search',
      name: 'player',
      label: 'Player',
      term: hasTerms ? 'followedPlayer' : undefined,
      value: 'north',
    },
    {
      kind: 'flag',
      name: 'fragile',
      label: 'Fragile',
      term: hasTerms ? 'fragileVerdict' : undefined,
      checked: true,
    },
  ];
}

/** A filter of profiles, with the fields that `termFields` gives. */
function ProfileFilter({ hasTerms }: Readonly<{ hasTerms: boolean }>): ReactNode {
  return (
    <FilterForm
      label="Profiles"
      path="/players"
      fields={termFields(hasTerms)}
      applyLabel="Apply the filters"
    />
  );
}

/** The data that the filter of profiles sends. */
function profileData(): [string, FormDataEntryValue][] {
  const form = screen.getByRole('search', { name: 'Profiles' });
  if (!(form instanceof HTMLFormElement)) {
    throw new TypeError('The filter is a form.');
  }
  return [...new FormData(form)];
}

/**
 * Shows the definitions, as a browser shows one that is open. jsdom has no popover API, so
 * a definition is never open here: its own style sheet gives an unopened one `display:
 * none`, and this rule shows it, to see what names and describes a control while it shows.
 * A real browser opens and closes it in e2e/ui-gallery-terms.spec.ts.
 */
function showDefinitions(): void {
  const rule = document.createElement('style');
  rule.textContent = '[popover] { display: block !important; }';
  document.head.append(rule);
  onTestFinished(() => {
    rule.remove();
  });
}

describe('FilterForm with glossary terms', () => {
  it.each([
    ['Verdict', VERDICT_DEFINITION],
    ['Player', PLAYER_DEFINITION],
    ['Fragile', FRAGILE_DEFINITION],
  ])(
    '[IHM-15] [CL-IHM-26] gives the field "%s" a button named by its label, outside it, which opens its definition',
    (label, text) => {
      render(<ProfileFilter hasTerms />);

      const button = screen.getByRole('button', { name: label });
      const definition = screen.getByText(text, { exact: true });

      expect(button).toHaveAttribute('popovertarget', definition.id);
      const control = screen.getByLabelText<HTMLInputElement | HTMLSelectElement>(label);
      expect(control.labels).toHaveLength(1);
      expect(control.labels?.[0]).not.toContainElement(button);
    },
  );

  it('[IHM-18] sends the same data as the same fields without terms', () => {
    const { unmount } = render(<ProfileFilter hasTerms={false} />);
    const without = profileData();
    unmount();

    render(<ProfileFilter hasTerms />);

    expect(without).toStrictEqual([
      ['verdict', ''],
      ['player', 'north'],
      ['fragile', 'on'],
    ]);
    expect(profileData()).toStrictEqual(without);
  });

  it('[IHM-15] takes no term on a period, whose labels are no glossary term', () => {
    const period: FilterField = {
      kind: 'period',
      legend: 'Period',
      from: { name: 'from', label: 'First day', value: '' },
      to: { name: 'to', label: 'Last day', value: '' },
      // @ts-expect-error -- a period takes no term.
      term: 'verdict',
    };

    render(<FilterForm label="Days" path="/players" fields={[period]} applyLabel="Apply" />);

    expect(screen.getByRole('button', { name: 'Apply' })).toBeVisible();
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it('[IHM-15] [IHM-61] passes the WCAG 2.2 AA rules, the definitions shown', async () => {
    showDefinitions();
    render(<ProfileFilter hasTerms />);

    expect(screen.getByText(VERDICT_DEFINITION)).toBeVisible();
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});

describe('FilterForm', () => {
  beforeEach(() => {
    openBareAddress();
  });

  it('[IHM-18] [IHM-62] shows each field with the value that the address applies, named by its label', () => {
    render(<RunFilter applied={FILTERED} />);

    const filter = screen.getByRole('search', { name: 'Runs' });
    expect(within(filter).getByRole('combobox', { name: 'Source' })).toHaveValue('courier');
    expect(within(filter).getByRole('searchbox', { name: 'Title contains' })).toHaveValue('rookie');
    expect(within(filter).getByRole('checkbox', { name: 'Late runs only' })).toBeChecked();
    expect(within(filter).getByRole('button', { name: 'Apply the filters' })).toHaveAttribute(
      'type',
      'submit',
    );
  });

  it('[IHM-62] groups the two dates of a period under its legend, described by its hint', () => {
    render(<RunFilter applied={FILTERED} />);

    const period = screen.getByRole('group', { name: 'Period' });
    expect(period).toHaveAccessibleDescription('Days in Paris time');
    expect(
      ['Start date', 'End date'].map((name) => {
        const date = within(period).getByLabelText(name);
        return [date.getAttribute('type'), date.getAttribute('name')];
      }),
    ).toStrictEqual([
      ['date', 'from'],
      ['date', 'to'],
    ]);
    expect(within(period).getByLabelText('Start date')).toHaveValue('2026-11-01');
    expect(within(period).getByLabelText('End date')).toHaveValue('2026-11-30');
  });

  it('[IHM-62] leaves a period without a hint undescribed', () => {
    render(
      <FilterForm
        label="Runs"
        path="/players"
        fields={runFields(UNFILTERED)}
        applyLabel="Apply the filters"
      />,
    );

    expect(screen.getByRole('group', { name: 'Period' })).not.toHaveAttribute('aria-describedby');
  });

  it("[IHM-18] sends every field, an empty one included, to the screen's own address, checked by the server", async () => {
    const user = userEvent.setup();
    render(<RunFilter />);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Source' }), 'Harbor Gazette');
    await user.type(screen.getByLabelText('Start date'), '2026-11-18');
    await user.type(screen.getByLabelText('End date'), '2026-11-20');
    await user.click(screen.getByRole('checkbox', { name: 'Late runs only' }));

    const form = filterForm();
    expect([...new FormData(form)]).toStrictEqual([
      ['source', 'harbor'],
      ['title', ''],
      ['from', '2026-11-18'],
      ['to', '2026-11-20'],
      ['late', 'on'],
    ]);
    expect(form).toHaveAttribute('action', '/players');
    expect(form).toHaveAttribute('novalidate');
  });

  it('[IHM-18] sends nothing for a mark left unticked', () => {
    render(<RunFilter />);

    expect([...new FormData(filterForm())].map(([name]) => name)).toStrictEqual([
      'source',
      'title',
      'from',
      'to',
    ]);
  });

  it('[IHM-18] offers the way back to the unfiltered view when the screen names it', () => {
    const { rerender } = render(<RunFilter applied={FILTERED} resetLabel="Clear the filters" />);

    expect(screen.getByRole('link', { name: 'Clear the filters' })).toHaveAttribute(
      'href',
      '/players',
    );

    rerender(<RunFilter />);

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('[IHM-61] heads the form with what the address asked and the screen refused, each error linked to its field', async () => {
    render(<RunFilter applied={{ ...UNFILTERED, from: '2026-11-20' }} refusal={REFUSAL} />);

    const summary = screen.getByRole('alert', { name: 'The filters were not applied' });
    await waitFor(() => {
      expect(summary).toHaveFocus();
    });
    expect(
      within(summary)
        .getAllByRole('link')
        .map((link) => [link.textContent, link.getAttribute('href')]),
    ).toStrictEqual([
      ['Choose a source of the list.', `#${screen.getByRole('combobox', { name: 'Source' }).id}`],
      [
        'Choose an end date on or after the start date.',
        `#${screen.getByLabelText('End date').id}`,
      ],
    ]);
  });

  it('[IHM-61] [IHM-62] marks each refused field invalid, described by its error, and no other', () => {
    render(<RunFilter refusal={REFUSAL} />);

    expect(screen.getByRole('combobox', { name: 'Source' })).toHaveAccessibleDescription(
      'Choose a source of the list.',
    );
    expect(screen.getByLabelText('End date')).toHaveAccessibleDescription(
      'Choose an end date on or after the start date.',
    );
    expect(
      [
        screen.getByRole('combobox', { name: 'Source' }),
        screen.getByRole('searchbox', { name: 'Title contains' }),
        screen.getByLabelText('Start date'),
        screen.getByLabelText('End date'),
        screen.getByRole('checkbox', { name: 'Late runs only' }),
      ].map((control) => control.getAttribute('aria-invalid')),
    ).toStrictEqual(['true', null, null, 'true', null]);
  });

  it('[IHM-18] shows in every field what the address applies whenever it changes, over what the owner typed', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<RunFilter applied={FILTERED} />);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Source' }), 'Harbor Gazette');
    await user.type(screen.getByRole('searchbox', { name: 'Title contains' }), ' draft');
    await user.clear(screen.getByLabelText('Start date'));
    await user.type(screen.getByLabelText('End date'), '2026-12-24');
    await user.click(screen.getByRole('checkbox', { name: 'Late runs only' }));

    openAddress(UNFILTERED);
    rerender(<RunFilter />);

    expect(filterForm()).toHaveFormValues(UNFILTERED);

    openAddress(FILTERED);
    rerender(<RunFilter applied={FILTERED} />);

    expect(filterForm()).toHaveFormValues(FILTERED);
  });

  it('[IHM-18] shows what the address applies over what the owner typed on a new address with the same values, as a page link gives', async () => {
    const user = userEvent.setup();
    openAddress(FILTERED);
    const { rerender } = render(<RunFilter applied={FILTERED} />);
    await user.type(screen.getByRole('searchbox', { name: 'Title contains' }), ' draft');
    await user.click(screen.getByRole('checkbox', { name: 'Late runs only' }));

    openAddress(FILTERED, '&page=2');
    rerender(<RunFilter applied={FILTERED} />);

    expect(filterForm()).toHaveFormValues(FILTERED);
  });

  it('[IHM-18] empties every field on the bare address of the way back, then shows the filter again on the return to it, as the back button gives', () => {
    openAddress(FILTERED);
    const { rerender } = render(<RunFilter applied={FILTERED} />);

    openBareAddress();
    rerender(<RunFilter />);

    expect(filterForm()).toHaveFormValues(UNFILTERED);

    openAddress(FILTERED);
    rerender(<RunFilter applied={FILTERED} />);

    expect(filterForm()).toHaveFormValues(FILTERED);
  });

  it('[IHM-18] keeps what the owner typed while the address stays the same', async () => {
    const user = userEvent.setup();
    openAddress(FILTERED);
    const { rerender } = render(<RunFilter applied={FILTERED} />);
    await user.type(screen.getByRole('searchbox', { name: 'Title contains' }), ' draft');
    await user.click(screen.getByRole('checkbox', { name: 'Late runs only' }));

    rerender(<RunFilter applied={FILTERED} />);

    expect(filterForm()).toHaveFormValues({ ...FILTERED, title: 'rookie draft', late: false });
  });

  it("[IHM-18] keeps what the owner typed before the page's code loaded", async () => {
    const user = userEvent.setup();
    openAddress(UNFILTERED);
    const container = document.createElement('div');
    container.innerHTML = renderToString(<RunFilter />);
    document.body.append(container);
    onTestFinished(() => {
      container.remove();
    });
    await user.selectOptions(screen.getByRole('combobox', { name: 'Source' }), 'Harbor Gazette');
    await user.type(screen.getByRole('searchbox', { name: 'Title contains' }), 'rookie');
    await user.type(screen.getByLabelText('Start date'), '2026-11-18');
    await user.click(screen.getByRole('checkbox', { name: 'Late runs only' }));

    const hydrationErrors: unknown[] = [];
    const root = await act(() =>
      hydrateRoot(container, <RunFilter />, {
        onRecoverableError: (error) => {
          hydrationErrors.push(error);
        },
      }),
    );
    onTestFinished(() => {
      act(() => {
        root.unmount();
      });
    });

    expect(filterForm()).toHaveFormValues({
      source: 'harbor',
      title: 'rookie',
      from: '2026-11-18',
      to: '',
      late: true,
    });
    expect(hydrationErrors).toStrictEqual([]);
  });

  it('[IHM-18] shows the first option of a choice whose applied value is none of its options', async () => {
    const user = userEvent.setup();
    const bogus = { ...UNFILTERED, source: 'bogus' };
    openAddress(bogus);
    const { rerender } = render(<RunFilter applied={bogus} />);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Source' }), 'Harbor Gazette');

    openAddress(bogus, '&page=2');
    rerender(<RunFilter applied={bogus} />);

    expect([...new FormData(filterForm())][0]).toStrictEqual(['source', '']);
  });

  it('keeps a change made after applying, once the address of that application loads', async () => {
    const user = userEvent.setup();
    holdSubmissions();
    const { container, rerender } = render(<RunFilter />);
    await applyCourierThenChooseHarbor(user);

    openAddress(COURIER);
    rerender(<RunFilter applied={COURIER} />);

    expect(filterForm()).toHaveFormValues({ ...COURIER, source: 'harbor' });
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('keeps a change made after applying when its address loads with the same parameters in another order', async () => {
    const user = userEvent.setup();
    holdSubmissions();
    const { rerender } = render(<RunFilter />);
    await applyCourierThenChooseHarbor(user);

    globalThis.history.replaceState(null, '', `${SCREEN_PATH}?to=&from=&title=&source=courier`);
    rerender(<RunFilter applied={COURIER} />);

    expect(filterForm()).toHaveFormValues({ ...COURIER, source: 'harbor' });
  });

  it('shows what the address applies when nothing changed since the application', async () => {
    const user = userEvent.setup();
    holdSubmissions();
    const { rerender } = render(<RunFilter />);
    await chooseSource(user, 'Evening Courier');
    await user.click(screen.getByRole('button', { name: 'Apply the filters' }));

    openAddress(COURIER);
    rerender(<RunFilter />);

    expect(screen.getByRole('combobox', { name: 'Source' })).toHaveValue('');
  });

  it('shows another address over a change made after applying, as the back button gives', async () => {
    const user = userEvent.setup();
    holdSubmissions();
    const { rerender } = render(<RunFilter />);
    await applyCourierThenChooseHarbor(user);

    openAddress(FILTERED);
    rerender(<RunFilter applied={FILTERED} />);

    expect(filterForm()).toHaveFormValues(FILTERED);
  });

  it('follows the next addresses again once the application has loaded', async () => {
    const user = userEvent.setup();
    holdSubmissions();
    const { rerender } = render(<RunFilter />);
    await applyCourierThenChooseHarbor(user);
    openAddress(COURIER);
    rerender(<RunFilter applied={COURIER} />);

    openBareAddress();
    rerender(<RunFilter />);

    expect(filterForm()).toHaveFormValues(UNFILTERED);

    openAddress(COURIER);
    rerender(<RunFilter applied={COURIER} />);

    expect(screen.getByRole('combobox', { name: 'Source' })).toHaveValue('courier');
  });

  it.each([
    ['unfiltered', <RunFilter key="unfiltered" />],
    [
      'filtered, with its way back',
      <RunFilter key="filtered" applied={FILTERED} resetLabel="Clear the filters" />,
    ],
    ['refused', <RunFilter key="refused" refusal={REFUSAL} />],
  ])('[IHM-61] passes the WCAG 2.2 AA rules %s', async (_state, filter) => {
    const { container } = render(filter);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
