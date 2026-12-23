import { render, screen, waitFor } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { CurrentStatus } from './current-status';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

/** Axe's violations on the whole document. */
async function violations() {
  const audit = await axe.run(document.body, WCAG_22_AA);
  return audit.violations;
}

/** The element that takes the focus: the one around the written status. */
function focusTarget(status: string): HTMLElement | null {
  return screen.getByText(status).closest('[tabindex="-1"]');
}

describe('CurrentStatus', () => {
  it('[IHM-61] writes the status in words and takes no focus at the first render', async () => {
    render(<CurrentStatus label="Active" />);

    expect(screen.getByText('Active')).toBeVisible();
    expect(focusTarget('Active')).not.toHaveFocus();
    expect(document.body).toHaveFocus();
    expect(await violations()).toStrictEqual([]);
  });

  it('[CL-IHM-08] gives the focus to the new status once a change refreshed the page, so that the focus order goes on from the block (WCAG 2.4.3)', async () => {
    const { rerender } = render(<CurrentStatus label="Active" />);

    rerender(<CurrentStatus label="Withdrawn" />);

    await waitFor(() => {
      expect(focusTarget('Withdrawn')).toHaveFocus();
    });
    expect(screen.queryByText('Active')).not.toBeInTheDocument();
    expect(await violations()).toStrictEqual([]);
  });

  it('[CL-IHM-08] leaves the focus where it is when the page renders the same status again', () => {
    const { rerender } = render(<CurrentStatus label="Paused" />);

    rerender(<CurrentStatus label="Paused" />);

    expect(document.body).toHaveFocus();
  });
});
