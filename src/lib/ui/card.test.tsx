import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished } from 'vitest';

import { Button } from './button';
import { Card } from './card';
import { GlossaryTerm } from './figures/glossary-term';

import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const EVENT_DEFINITION =
  'A public, dated fact about a followed player that may touch his ego, filed under one event type and dated by the moment it became public.';

/**
 * Shows the definitions, as a browser shows one that is open. jsdom has no popover API, so
 * a definition is never open here: its own style sheet gives an unopened one `display:
 * none`, and this rule shows it. A real browser opens and closes it in
 * e2e/ui-gallery.spec.ts.
 */
function showDefinitions(): void {
  const rule = document.createElement('style');
  rule.textContent = '[popover] { display: block !important; }';
  document.head.append(rule);
  onTestFinished(() => {
    rule.remove();
  });
}

/** A card titled by the first label of the term "event" on its screen, in its plural form. */
function EventsCard(): ReactNode {
  return (
    <main>
      <Card title={<GlossaryTerm term="event" label="Events" />}>
        <p>2 events.</p>
      </Card>
    </main>
  );
}

describe('Card', () => {
  it('titles its content at the level of the outline it fits in, and offers its actions', () => {
    render(
      <Card
        title="Season baseline"
        headingLevel="h3"
        actions={<Button label="Fetch the statistics" />}
      >
        <p>82 games played.</p>
      </Card>,
    );

    expect(screen.getByRole('heading', { level: 3, name: 'Season baseline' })).toBeVisible();
    expect(screen.getByText('82 games played.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Fetch the statistics' })).toBeVisible();
  });

  it('titles its content at the second level unless told otherwise, and needs no title', () => {
    render(
      <>
        <Card title="Backtest">
          <p>No backtest yet.</p>
        </Card>
        <Card>
          <p>Untitled block.</p>
        </Card>
      </>,
    );

    expect(screen.getAllByRole('heading').map((heading) => heading.tagName)).toStrictEqual(['H2']);
    expect(screen.getByText('Untitled block.')).toBeVisible();
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules', async () => {
    const { container } = render(
      <Card title="Season baseline" actions={<Button label="Fetch the statistics" />}>
        <p>82 games played.</p>
      </Card>,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  describe('with a glossary term in its title', () => {
    it("[IHM-15] [IHM-61] is a heading named by the term's label, whose button opens the term's definition", async () => {
      const { container } = render(<EventsCard />);

      const heading = screen.getByRole('heading', { level: 2 });
      expect(heading).toHaveAccessibleName('Events');
      await userEvent.tab();
      const term = within(heading).getByRole('button', { name: 'Events' });
      expect(term).toHaveFocus();
      expect(term).toHaveAttribute(
        'popovertarget',
        screen.getByText(EVENT_DEFINITION, { exact: true }).id,
      );
      expect(screen.getByText(EVENT_DEFINITION, { exact: true })).not.toBeVisible();
      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    });

    it('[IHM-15] [IHM-61] shows the definition in its heading, and passes the WCAG 2.2 AA rules so', async () => {
      showDefinitions();
      const { container } = render(<EventsCard />);

      expect(screen.getByText(EVENT_DEFINITION, { exact: true })).toBeVisible();
      expect(screen.getByRole('heading', { level: 2 })).toHaveAccessibleName(
        `Events ${EVENT_DEFINITION}`,
      );
      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    });
  });
});
