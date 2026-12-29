import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { paths } from '@/lib/navigation';
import { Button, Form } from '@/lib/ui';

import { CandidateList } from './candidate-list';

import type { CandidateSearch } from './candidate-list';
import type { FieldErrors } from '@/lib/ui';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const FIELD = 'identity';
const GROUP = { name: 'Candidates in the stats source' };
const NONE_FITS = 'None of them: establish the mapping later';
const FOLLOWED_LIST = { name: 'Already among your players' };
const FOLLOWED_ID = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';

// Two namesakes, whom their teams and seasons tell apart (JOU-10).
const FIRST = {
  value: 'p02',
  label: 'Dario Castell, Redstone Comets, Pine Valley Lynx, seasons 2024-25 to 2025-26',
};
const SECOND = { value: 'p03', label: 'Dario Castell, Lakeport Otters, season 2025-26' };
const FOLLOWED = {
  line: 'Dario Castel, Seaport Gulls, season 2024-25, already followed as Dario Castel',
  page: paths.player(FOLLOWED_ID),
};

const NOT_SEARCHED: CandidateSearch = { status: 'not_searched' };
const LOADING: CandidateSearch = { status: 'loading' };
const NOTHING_FOUND: CandidateSearch = { status: 'searched', choices: [], followed: [] };
const NAMESAKES: CandidateSearch = { status: 'searched', choices: [FIRST, SECOND], followed: [] };
const MIXED: CandidateSearch = {
  status: 'searched',
  choices: [FIRST, SECOND],
  followed: [FOLLOWED],
};
const ALL_FOLLOWED: CandidateSearch = { status: 'searched', choices: [], followed: [FOLLOWED] };

/** An action whose submissions a test does not read. */
const ignore = vi.fn<(formData: FormData) => void>();

/** The list in the form that sends the identity chosen. */
function Addition({
  search,
  action = ignore,
  errors,
}: Readonly<{
  search: CandidateSearch;
  action?: (formData: FormData) => void;
  errors?: FieldErrors;
}>): ReactNode {
  return (
    <Form action={action} errors={errors} errorSummaryTitle="The player was not added">
      <CandidateList name={FIELD} search={search} />
      <Button type="submit" label="Add" />
    </Form>
  );
}

/** The values of the choices of the group, in their order. */
const offeredValues = () =>
  within(screen.getByRole('radiogroup', GROUP))
    .getAllByRole('radio')
    .map((radio) => radio.getAttribute('value'));

describe('CandidateList', () => {
  it('[JOU-10] says nothing and offers nothing before a search', () => {
    render(<Addition search={NOT_SEARCHED} />);

    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('[IHM-66] [CL-STA-29] says that the directory is still loading, and shows no candidate', () => {
    render(<Addition search={LOADING} />);

    expect(screen.getByRole('status')).toHaveTextContent(
      /^The stats source's player directory is still loading\. Candidates appear once it is ready\.$/u,
    );
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('[JOU-10] says that no candidate was found, and what to do then', () => {
    render(<Addition search={NOTHING_FOUND} />);

    expect(screen.getByRole('status')).toHaveTextContent(
      /^No player of the stats source has a name close to these: check the spelling, or add him now and confirm his identity later\.$/u,
    );
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('[IHM-66] [JOU-10] offers one choice per identity, then that none fits, chosen at first', () => {
    render(<Addition search={NAMESAKES} />);

    expect(screen.getByRole('status')).toHaveTextContent(/^2 candidates found$/u);
    expect(offeredValues()).toStrictEqual([FIRST.value, SECOND.value, '']);
    expect(screen.getByRole('radiogroup', GROUP)).toHaveTextContent(
      `${GROUP.name}${FIRST.label}${SECOND.label}${NONE_FITS}`,
    );
    expect(screen.getByRole('radio', { name: NONE_FITS })).toBeChecked();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('[IHM-61] announces the result in the region that was there before the search', () => {
    const { rerender } = render(<Addition search={NOT_SEARCHED} />);
    const region = screen.getByRole('status');

    rerender(<Addition search={{ status: 'searched', choices: [FIRST], followed: [] }} />);

    expect(screen.getByRole('status')).toBe(region);
    expect(region).toHaveTextContent(/^1 candidate found$/u);
  });

  it('[JOU-10] sends no identity at first, then the one chosen, under the name of the field', async () => {
    const user = userEvent.setup();
    const action = vi.fn<(formData: FormData) => void>();
    render(<Addition search={NAMESAKES} action={action} />);

    await user.click(screen.getByRole('button', { name: 'Add' }));
    await user.click(screen.getByRole('radio', { name: SECOND.label }));
    await user.click(screen.getByRole('button', { name: 'Add' }));

    expect(action.mock.calls.map(([formData]) => formData.getAll(FIELD))).toStrictEqual([
      [''],
      [SECOND.value],
    ]);
  });

  it('[JOU-10] goes back to no identity chosen when another search finds other candidates', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Addition search={NAMESAKES} />);
    await user.click(screen.getByRole('radio', { name: SECOND.label }));

    rerender(<Addition search={{ status: 'searched', choices: [FIRST], followed: [] }} />);

    expect(screen.getByRole('radio', { name: NONE_FITS })).toBeChecked();
  });

  it('[IHM-66] [JOU-10] [CL-JOU-04] shows an identity already followed as a link to his page, never as a choice', () => {
    render(<Addition search={MIXED} />);

    expect(screen.getByRole('status')).toHaveTextContent(/^3 candidates found$/u);
    expect(offeredValues()).toStrictEqual([FIRST.value, SECOND.value, '']);
    const followed = screen.getByRole('list', FOLLOWED_LIST);
    expect(within(followed).getAllByRole('listitem')).toHaveLength(1);
    expect(within(followed).getByRole('link', { name: FOLLOWED.line })).toHaveAttribute(
      'href',
      `/players/${FOLLOWED_ID}`,
    );
    expect(within(followed).queryByRole('radio')).not.toBeInTheDocument();
  });

  it('[JOU-10] [CL-JOU-04] offers no choice when every identity found is followed already', () => {
    render(<Addition search={ALL_FOLLOWED} />);

    expect(screen.getByRole('status')).toHaveTextContent(/^1 candidate found$/u);
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('list', FOLLOWED_LIST)).getByRole('link', { name: FOLLOWED.line }),
    ).toBeVisible();
  });

  it('[IHM-61] shows in the group the error that the form holds for its field', () => {
    const error = 'This identity is no longer in the directory: search again.';
    render(<Addition search={NAMESAKES} errors={{ [FIELD]: error }} />);

    const group = screen.getByRole('radiogroup', GROUP);
    expect(group).toBeInvalid();
    expect(group).toHaveAccessibleDescription(error);
  });

  it.each([
    ['before a search', NOT_SEARCHED],
    ['while the directory loads', LOADING],
    ['with nothing found', NOTHING_FOUND],
    ['with choices', NAMESAKES],
    ['with choices and a followed identity', MIXED],
    ['with every identity followed', ALL_FOLLOWED],
  ])('[IHM-61] passes the WCAG 2.2 AA rules %s', async (_state, search) => {
    const { container } = render(<Addition search={search} />);

    const audit = await axe.run(container, WCAG_22_AA);
    expect(audit.violations).toStrictEqual([]);
  });
});
