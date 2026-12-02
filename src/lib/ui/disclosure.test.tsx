import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { Disclosure } from './disclosure';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const SUMMARY = 'Show the content before and after the change';
const BODY = 'Before: a short definition. After: a longer definition.';

// Testing Library gives a summary no role, so it is found as a person finds it, by its text.
function summary(): HTMLElement {
  return screen.getByText(SUMMARY);
}

describe('Disclosure', () => {
  it('[IHM-61] starts closed, with its body hidden and its summary shown', () => {
    render(<Disclosure summary={SUMMARY}>{BODY}</Disclosure>);

    expect(summary()).toBeVisible();
    expect(screen.getByText(BODY)).not.toBeVisible();
    expect(screen.getByRole('group')).not.toHaveAttribute('open');
  });

  it('[IHM-61] starts open when told, with its body shown', () => {
    render(
      <Disclosure summary={SUMMARY} defaultOpen>
        {BODY}
      </Disclosure>,
    );

    expect(screen.getByRole('group')).toHaveAttribute('open');
    expect(screen.getByText(BODY)).toBeVisible();
  });

  it('[IHM-61] opens by a click on its summary and closes by another', async () => {
    const user = userEvent.setup();
    render(<Disclosure summary={SUMMARY}>{BODY}</Disclosure>);

    await user.click(summary());
    expect(screen.getByRole('group')).toHaveAttribute('open');
    expect(screen.getByText(BODY)).toBeVisible();

    await user.click(summary());
    expect(screen.getByRole('group')).not.toHaveAttribute('open');
    expect(screen.getByText(BODY)).not.toBeVisible();
  });

  // user-event turns neither Enter nor Space on a summary into the click that a browser
  // makes of it, so the keyboard opening is driven in a browser, by the gallery's journey
  // (e2e/ui-gallery.spec.ts); here the summary is shown to take the focus from the tab key.
  it('[IHM-61] takes the focus of the tab key on its summary', async () => {
    const user = userEvent.setup();
    render(<Disclosure summary={SUMMARY}>{BODY}</Disclosure>);

    await user.tab();

    expect(summary()).toHaveFocus();
  });

  it('[IHM-61] closes by a click when it started open', async () => {
    const user = userEvent.setup();
    render(
      <Disclosure summary={SUMMARY} defaultOpen>
        {BODY}
      </Disclosure>,
    );

    await user.click(summary());
    expect(screen.getByText(BODY)).not.toBeVisible();
  });

  it('[IHM-60] [IHM-61] keeps the summary a touch target whose text wraps, inside a group for its turning chevron', () => {
    render(<Disclosure summary={SUMMARY}>{BODY}</Disclosure>);

    expect(summary()).toHaveClass('min-h-touch', 'cursor-pointer', 'wrap-anywhere');
    expect(summary()).not.toHaveClass('truncate');
    expect(screen.getByRole('group')).toHaveClass('group');
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules, closed and open', async () => {
    const user = userEvent.setup();
    const { container } = render(<Disclosure summary={SUMMARY}>{BODY}</Disclosure>);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    await user.click(summary());
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
