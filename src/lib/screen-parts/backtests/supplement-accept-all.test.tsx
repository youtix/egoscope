import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { Button } from '@/lib/ui';

import { allSupplementsRefusal, SupplementAcceptAll } from './supplement-accept-all';

import type { SupplementAcceptAllProps } from './supplement-accept-all';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ACCEPT_ALL = 'Accept all the supplements';
const NOT_PROPOSED =
  'These supplements are no longer proposed. Reload the page to see what is proposed now.';
const NOT_STARTED =
  'The first NBA game of each of these players comes after today, so there is nothing to research yet.';
const LEFT_OUT =
  'The first NBA game of the players left comes after today, so there is nothing to research for them yet.';

/** The control as a route renders it, idle but for `props`. */
function renderControl(props: Partial<SupplementAcceptAllProps> = {}) {
  return render(
    <SupplementAcceptAll
      action={vi.fn()}
      submit={(label) => <Button type="submit" label={label} />}
      refusal={undefined}
      arePlayersLeft={false}
      {...props}
    />,
  );
}

describe('SupplementAcceptAll', () => {
  it('[BKT-05] [CL-BKT-25] accepts at the press of its button alone, without a confirmation, and says nothing before', async () => {
    const action = vi.fn();
    const { container } = renderControl({ action });

    expect(container).toHaveTextContent(new RegExp(`^${ACCEPT_ALL}$`, 'u'));
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    expect(action).not.toHaveBeenCalled();

    await userEvent.setup().click(screen.getByRole('button', { name: ACCEPT_ALL }));

    expect(action).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('[BKT-05] shows the refusal that the route gives it, under its title', async () => {
    const { container } = renderControl({ refusal: NOT_PROPOSED });

    const summary = screen.getByRole('alert', { name: 'No supplement was accepted' });
    expect(within(summary).getByText(NOT_PROPOSED)).toBeVisible();
    expect(screen.getByRole('button', { name: ACCEPT_ALL })).toBeEnabled();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[CL-BKT-10] says why players are left when the route tells that some are', async () => {
    const { container } = renderControl({ arePlayersLeft: true });

    expect(screen.getByRole('status')).toHaveTextContent(LEFT_OUT);
    expect(screen.getByRole('button', { name: ACCEPT_ALL })).toBeEnabled();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});

describe('allSupplementsRefusal', () => {
  it.each([
    ['career_not_started', NOT_STARTED],
    ['not_proposed', NOT_PROPOSED],
    ['player_not_found', NOT_PROPOSED],
    ['player_withdrawn', NOT_PROPOSED],
  ] as const)('[BKT-05] [CL-BKT-10] writes %s for all the players', (refusal, text) => {
    expect(allSupplementsRefusal(refusal)).toBe(text);
  });
});
