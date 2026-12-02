import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished } from 'vitest';

import { DefinitionList } from './definition-list';
import { GlossaryTerm } from './figures/glossary-term';
import { StatusPill } from './status-pill';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const PLAYER_DEFINITION = 'An NBA player you put on the follow list.';

const FACTS = [
  { term: 'Team', details: 'Harbor City Gulls' },
  { term: 'State', details: <StatusPill label="Active" tone="success" /> },
];

/** Facts whose first term is the first label of a glossary term on the screen (IHM-15). */
const WITH_GLOSSARY_TERM = [
  { term: <GlossaryTerm term="followedPlayer" />, key: 'Player', details: 'Kade Orrin' },
  ...FACTS,
];

/**
 * Shows the definitions as the browser shows an open one. jsdom's own style sheet hides a
 * popover that is not open, as a browser's does, but jsdom has no popover API, so a tap
 * never opens it here: a real browser opens and closes it in e2e/ui-gallery.spec.ts.
 */
function showDefinitionsAsOpen(): void {
  const rule = document.createElement('style');
  // The selector of jsdom's own rule, which a rule of the page outweighs.
  rule.textContent =
    '[popover]:not(:popover-open):not(dialog[open]) { display: block !important; }';
  document.head.append(rule);
  onTestFinished(() => {
    rule.remove();
  });
}

describe('DefinitionList', () => {
  it('pairs each term with its value, in their order', () => {
    render(<DefinitionList items={FACTS} />);

    expect(screen.getAllByRole('term').map((term) => term.textContent)).toStrictEqual([
      'Team',
      'State',
    ]);
    expect(screen.getAllByRole('definition').map((value) => value.textContent)).toStrictEqual([
      'Harbor City Gulls',
      'Active',
    ]);
  });

  it('[IHM-15] takes a term that is not a text, such as the first label of a glossary term, keyed by its text', async () => {
    render(<DefinitionList items={WITH_GLOSSARY_TERM} />);

    const [first] = screen.getAllByRole('term');
    expect(screen.getAllByRole('term').map((term) => term.textContent)).toStrictEqual([
      `Player${PLAYER_DEFINITION}`,
      'Team',
      'State',
    ]);
    await userEvent.tab();

    const term = screen.getByRole('button', { name: 'Player' });
    expect(first).toContainElement(term);
    expect(term).toHaveFocus();
    expect(term).toHaveAttribute(
      'popovertarget',
      screen.getByText(PLAYER_DEFINITION, { exact: true }).id,
    );
    expect(screen.getByText(PLAYER_DEFINITION, { exact: true })).not.toBeVisible();
  });

  it('[IHM-15] [IHM-61] passes the WCAG 2.2 AA rules with a glossary term, its definition closed', async () => {
    const { container } = render(<DefinitionList items={WITH_GLOSSARY_TERM} />);

    expect(screen.getByText(PLAYER_DEFINITION, { exact: true })).not.toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-15] [IHM-61] passes the WCAG 2.2 AA rules with a glossary term, its definition shown as an open one is', async () => {
    showDefinitionsAsOpen();
    const { container } = render(<DefinitionList items={WITH_GLOSSARY_TERM} />);

    expect(screen.getByText(PLAYER_DEFINITION, { exact: true })).toBeVisible();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules', async () => {
    const { container } = render(<DefinitionList items={FACTS} />);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
