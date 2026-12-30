import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { Gallery } from './gallery';

// The gallery's own address, with no parameter.
vi.mock(import('next/navigation'), async (importOriginal) => {
  const navigation = await importOriginal();
  return { ...navigation, useSearchParams: () => new navigation.ReadonlyURLSearchParams() };
});

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

// Axe reads every element of the whole gallery, which takes a few seconds in jsdom,
// grows with the gallery, and exceeds Vitest's default of 5 seconds under coverage
// on a busy machine.
const WHOLE_GALLERY_TIMEOUT_MS = 30_000;

describe('Gallery', () => {
  it('shows every part of the design system, each under its own heading', () => {
    render(<Gallery />);

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: /^Component gallery, with the term Type sheet/u,
      }),
    ).toBeVisible();
    expect(screen.getByRole('link', { name: 'Back to Home' })).toHaveAttribute('href', '/');
    expect(
      screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent),
    ).toStrictEqual([
      'Actions',
      'Long texts, copy and share',
      'Fields',
      'Changed elsewhere',
      'Paste area',
      'Dialogs',
      'Notices',
      'Blocks',
      'Lists',
      'Filters',
      'Figures',
      'Case list and verdict history',
      'Long words',
    ]);
  });

  it('shows each action in each of its states', () => {
    render(<Gallery />);

    const actions = screen.getByRole('region', { name: 'Actions' });
    expect(
      within(actions)
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toStrictEqual([
      'Main action',
      'Other action',
      'Erase',
      'Later',
      'Save',
      'Send the sample',
      'End the wait',
    ]);
    expect(within(actions).getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(within(actions).getByRole('button', { name: 'Send the sample' })).toBeEnabled();
    expect(
      within(actions)
        .getAllByRole('link')
        .map((link) => link.textContent),
    ).toStrictEqual(['Open Home', 'Open the outside tool', 'back to Home']);
  });

  it('[IHM-58] shows a confirmation that is unavailable, described by its reason', () => {
    render(<Gallery />);

    const dialogs = screen.getByRole('region', { name: 'Dialogs' });
    const trigger = within(dialogs).getByRole('button', { name: 'Remove the sample' });
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAccessibleDescription('Removing the sample needs a connection.');
    expect(within(dialogs).getByText('Removing the sample needs a connection.')).toBeVisible();
  });

  it('[BKT-20] shows that no share has happened yet, under the share button', () => {
    render(<Gallery />);

    const texts = screen.getByRole('region', { name: 'Long texts, copy and share' });
    expect(within(texts).getByRole('button', { name: 'Share' })).toBeEnabled();
    expect(within(texts).getByText('Last share: none yet')).toBeVisible();
  });

  it('shows each notice, status pill and badge, in every tone', () => {
    render(<Gallery />);

    const notices = screen.getByRole('region', { name: 'Notices' });
    expect(within(notices).getAllByRole('status')).toHaveLength(5);
    expect(within(notices).getByRole('alert')).toHaveTextContent('The sample was refused.');
    expect(within(notices).getByText('State to watch')).toBeVisible();
  });

  it('shows the blocks: a card, a closed disclosure, an empty state and a loading placeholder', () => {
    render(<Gallery />);

    const blocks = screen.getByRole('region', { name: 'Blocks' });
    expect(within(blocks).getByRole('heading', { name: 'A card' })).toBeVisible();
    expect(within(blocks).getByText('Show the detail of the sample')).toBeVisible();
    expect(
      within(blocks).getByText('The detail of the sample, shown on demand.'),
    ).not.toBeVisible();
    expect(within(blocks).getByRole('heading', { name: 'Nothing here yet' })).toBeVisible();
    expect(within(blocks).getByRole('status')).toHaveTextContent('Loading the samples');
  });

  it('[IHM-15] shows a card titled by the first label of a glossary term', () => {
    render(<Gallery />);

    const heading = within(screen.getByRole('region', { name: 'Blocks' })).getByRole('heading', {
      name: 'Events',
    });
    expect(within(heading).getByRole('button', { name: 'Events' })).toBeVisible();
  });

  it("[IHM-15] shows the card's facts, the first term the first label of a glossary term", () => {
    render(<Gallery />);

    const blocks = screen.getByRole('region', { name: 'Blocks' });
    const terms = within(blocks).getAllByRole('term');
    expect(terms.map((term) => term.firstChild?.textContent)).toStrictEqual([
      'Player',
      'Name',
      'State',
      'A longer term that wraps',
    ]);
    expect(terms[0]).toContainElement(within(blocks).getByRole('button', { name: 'Player' }));
  });

  it('shows the lists: a table, tabs, a paged list and an empty one', () => {
    render(<Gallery />);

    const lists = screen.getByRole('region', { name: 'Lists' });
    expect(within(lists).getByRole('table', { name: 'Sample sources' })).toBeInTheDocument();
    expect(within(lists).getByRole('tablist', { name: 'Sample panels' })).toBeVisible();
    expect(within(lists).getByRole('list', { name: 'Samples' })).toBeVisible();
    expect(within(lists).getByRole('navigation', { name: 'Pages of the samples' })).toBeVisible();
    expect(within(lists).getByRole('heading', { name: 'No closed sample' })).toBeVisible();
  });

  it('shows the first and the last slice of a list, each with its one link', () => {
    render(<Gallery />);

    const lists = screen.getByRole('region', { name: 'Lists' });
    const slices = ['The first slice', 'The last slice'].map((name) =>
      within(within(lists).getByRole('navigation', { name }))
        .getAllByRole('link')
        .map((link) => link.textContent),
    );
    expect(slices).toStrictEqual([['Next page'], ['Previous page']]);
  });

  it('shows a filter of several fields on its own address', () => {
    render(<Gallery />);

    const filters = screen.getByRole('region', { name: 'Filters' });
    expect(within(filters).getByRole('search', { name: 'Sample runs' })).toHaveAttribute(
      'action',
      '/dev/ui',
    );
    expect(within(filters).getByRole('search', { name: 'Sample cases' })).toHaveAttribute(
      'action',
      '/dev/ui',
    );
  });

  it('[IHM-24] [SEN-37] shows the case lists and the verdict histories under their own heading', () => {
    render(<Gallery />);

    const cases = screen.getByRole('region', { name: 'Case list and verdict history' });
    expect(within(cases).getAllByRole('heading', { level: 3, name: /^Cases/u })).toHaveLength(4);
    expect(
      within(cases).getAllByRole('heading', { level: 3, name: 'Verdict history' }),
    ).toHaveLength(2);
    // A journey finds the filter of the "Filters" section by its name on the whole page, and
    // a name matches by substring: no filter of this section may hold it.
    expect(screen.getAllByRole('search', { name: /Sample cases/u })).toHaveLength(1);
  });

  it(
    '[IHM-61] passes the WCAG 2.2 AA rules as a whole',
    { timeout: WHOLE_GALLERY_TIMEOUT_MS },
    async () => {
      const { container } = render(<Gallery />);

      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    },
  );
});
