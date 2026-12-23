import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, onTestFinished } from 'vitest';

import { GlossaryTerm, TermDefinitionButton } from './glossary-term';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const GAP_DEFINITION =
  "How far the measured game's performance index is from the season mean, in season standard deviations.";
const VERDICT_DEFINITION =
  'The conclusion of a profile or a trend: probable, possible or inconclusive.';
const RANGE_DEFINITION =
  'Twice the expected noise on either side of the mean gap, shown with it to show the uncertainty that comes from the number of cases.';

const DETECTED_EVENT_DEFINITION = 'An event that the daily detection found in the press.';

/**
 * Shows the definitions, as a browser shows one that is open. jsdom has no popover API, so
 * a definition is never open here: its own style sheet gives an unopened one `display:
 * none`, and this rule shows it, to see the heading that holds it. A real browser opens
 * and closes it in e2e/ui-gallery.spec.ts.
 */
function showDefinitions(): void {
  const rule = document.createElement('style');
  rule.textContent = '[popover] { display: block !important; }';
  document.head.append(rule);
  onTestFinished(() => {
    rule.remove();
  });
}

describe('GlossaryTerm', () => {
  it('[IHM-15] [CL-IHM-26] is a button named by the term label, which opens the definition of glossary section 7.7', () => {
    render(
      <h2>
        <GlossaryTerm term="normalizedGap" />
      </h2>,
    );

    const button = screen.getByRole('button', { name: 'Gap' });
    const opened = screen.getByText(GAP_DEFINITION, { exact: true });

    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('popovertarget', opened.id);
    expect(opened).toHaveAttribute('popover', 'auto');
  });

  it('[IHM-15] gives each term on a screen a definition of its own', () => {
    render(
      <p>
        <GlossaryTerm term="verdict" /> <GlossaryTerm term="plausibleRange" />
      </p>,
    );

    expect(screen.getByRole('button', { name: 'Verdict' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(VERDICT_DEFINITION, { exact: true }).id,
    );
    expect(screen.getByRole('button', { name: 'Range' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(RANGE_DEFINITION, { exact: true }).id,
    );
    expect(screen.getByText(VERDICT_DEFINITION).id).not.toBe(screen.getByText(RANGE_DEFINITION).id);
  });

  it('[IHM-15] [IHM-61] passes the WCAG 2.2 AA rules, in a heading as beside a value', async () => {
    const { container } = render(
      <div>
        <h2>
          <GlossaryTerm term="sensitivityProfile" />
        </h2>
        <p>
          <GlossaryTerm term="validCase" />: 7
        </p>
      </div>,
    );

    const results = await axe.run(container, WCAG_22_AA);

    expect(results.violations).toStrictEqual([]);
  });

  it('[IHM-15] [CL-IHM-26] writes a plain term as its label, with no button and no definition in the page', () => {
    render(
      <p>
        <GlossaryTerm term="normalizedGap" plain />
      </p>,
    );

    expect(screen.getByText('Gap', { exact: true }).tagName).toBe('SPAN');
    expect(screen.queryByRole('button', { name: 'Gap' })).not.toBeInTheDocument();
    expect(screen.queryByText(GAP_DEFINITION, { exact: true })).not.toBeInTheDocument();
  });

  it('[IHM-15] [CL-IHM-26] opens the definition when plain is false or absent', () => {
    render(
      <p>
        <GlossaryTerm term="normalizedGap" plain={false} />
        <GlossaryTerm term="verdict" plain={undefined} />
      </p>,
    );

    expect(screen.getByRole('button', { name: 'Gap' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(GAP_DEFINITION, { exact: true }).id,
    );
    expect(screen.getByRole('button', { name: 'Verdict' })).toHaveAttribute(
      'popovertarget',
      screen.getByText(VERDICT_DEFINITION, { exact: true }).id,
    );
  });

  it('[IHM-15] [IHM-61] passes the WCAG 2.2 AA rules, plain as well', async () => {
    const { container } = render(
      <p>
        <GlossaryTerm term="normalizedGap" plain />: 7
      </p>,
    );

    const results = await axe.run(container, WCAG_22_AA);

    expect(results.violations).toStrictEqual([]);
  });

  describe('with the words of the screen in `label`', () => {
    it('[IHM-15] [CL-IHM-26] is one button named by the words, which opens the definition of the term itself', () => {
      render(
        <p>
          <GlossaryTerm term="detectedEvent" label="Detected events" />
        </p>,
      );

      const button = screen.getByRole('button', { name: 'Detected events' });
      const opened = screen.getByText(DETECTED_EVENT_DEFINITION, { exact: true });

      expect(screen.getAllByRole('button')).toHaveLength(1);
      expect(screen.queryByRole('button', { name: 'Detected event' })).not.toBeInTheDocument();
      expect(button).toHaveAttribute('popovertarget', opened.id);
      expect(opened).toHaveAttribute('popover', 'auto');
    });

    it('[IHM-15] [CL-IHM-26] keeps the definition of the term whatever the words are', () => {
      render(
        <p>
          <GlossaryTerm term="normalizedGap" label="Gaps" />
        </p>,
      );

      expect(screen.getByRole('button', { name: 'Gaps' })).toHaveAttribute(
        'popovertarget',
        screen.getByText(GAP_DEFINITION, { exact: true }).id,
      );
    });

    it('[IHM-15] [CL-IHM-26] names a heading by the words while the definition is closed', async () => {
      render(
        <main>
          <h1>
            <GlossaryTerm term="detectedEvent" label="Detected events" />
          </h1>
        </main>,
      );

      const heading = screen.getByRole('heading', { level: 1 });
      expect(heading).toHaveAccessibleName('Detected events');
      await userEvent.tab();

      expect(within(heading).getByRole('button', { name: 'Detected events' })).toHaveFocus();
      expect(screen.getByText(DETECTED_EVENT_DEFINITION, { exact: true })).not.toBeVisible();
    });

    it('[IHM-15] [CL-IHM-26] writes a plain term as the words, with no button and no definition in the page', () => {
      render(
        <p>
          <GlossaryTerm term="detectedEvent" label="Detected events" plain />
        </p>,
      );

      expect(screen.getByText('Detected events', { exact: true }).tagName).toBe('SPAN');
      expect(screen.queryByRole('button')).not.toBeInTheDocument();
      expect(
        screen.queryByText(DETECTED_EVENT_DEFINITION, { exact: true }),
      ).not.toBeInTheDocument();
    });

    it("[IHM-15] [CL-IHM-26] writes the glossary's own label when the words are absent", () => {
      render(
        <p>
          <GlossaryTerm term="detectedEvent" label={undefined} />
          <GlossaryTerm term="verdict" label={undefined} plain />
        </p>,
      );

      expect(screen.getByRole('button', { name: 'Detected event' })).toBeVisible();
      expect(screen.getByText('Verdict', { exact: true }).tagName).toBe('SPAN');
    });

    it('[IHM-15] [IHM-61] passes the WCAG 2.2 AA rules in a heading while the definition is closed', async () => {
      const { container } = render(
        <main>
          <h1>
            <GlossaryTerm term="detectedEvent" label="Detected events" />
          </h1>
        </main>,
      );

      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    });

    it('[IHM-15] [IHM-61] passes the WCAG 2.2 AA rules in a heading while the definition is shown', async () => {
      showDefinitions();
      const { container } = render(
        <main>
          <h1>
            <GlossaryTerm term="detectedEvent" label="Detected events" />
          </h1>
        </main>,
      );

      expect(screen.getByText(DETECTED_EVENT_DEFINITION, { exact: true })).toBeVisible();
      expect(screen.getByRole('heading', { level: 1 })).toHaveAccessibleName(
        `Detected events ${DETECTED_EVENT_DEFINITION}`,
      );
      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    });

    it('[IHM-15] [IHM-61] passes the WCAG 2.2 AA rules, plain as well', async () => {
      const { container } = render(
        <p>
          <GlossaryTerm term="detectedEvent" label="Detected events" plain />: 7
        </p>,
      );

      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    });
  });
});

describe('TermDefinitionButton', () => {
  it("[IHM-15] [CL-IHM-26] is a button named by the label's words, which never sends a form and opens the definition of the term", () => {
    render(<TermDefinitionButton term="detectedEvent" label="Detected events" />);

    const button = screen.getByRole('button', { name: 'Detected events' });
    const opened = screen.getByText(DETECTED_EVENT_DEFINITION, { exact: true });

    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveAttribute('popovertarget', opened.id);
    expect(opened).toHaveAttribute('popover', 'auto');
    expect(button).not.toContainElement(opened);
  });

  it('[IHM-61] draws an icon hidden from screen readers beside its hidden words', () => {
    render(<TermDefinitionButton term="normalizedGap" label="Gap" />);

    const button = screen.getByRole('button', { name: 'Gap' });
    expect(button).toHaveProperty(
      'innerHTML',
      expect.stringMatching(/^<svg aria-hidden="true" focusable="false"/u),
    );
    expect(within(button).getByText('Gap')).toHaveClass('sr-only');
  });

  it('[IHM-15] [IHM-61] passes the WCAG 2.2 AA rules, closed, then shown', async () => {
    const { container } = render(
      <main>
        <TermDefinitionButton term="normalizedGap" label="Gap" />
      </main>,
    );
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);

    showDefinitions();

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
