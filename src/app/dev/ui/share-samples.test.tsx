import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ShareOutcomeSample } from './share-samples';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

/** Gives the page a share sheet that completes the share, or fails with `failure`. */
function installShareSheet(failure?: DOMException): void {
  const share = async (): Promise<void> => {
    await Promise.resolve();
    if (failure !== undefined) {
      throw failure;
    }
  };
  Object.defineProperty(navigator, 'share', { value: share, configurable: true });
}

function renderSample(): void {
  render(<ShareOutcomeSample text="A sample text." selectTargetId="sample-target" />);
}

describe('ShareOutcomeSample', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'share');
  });

  it('[BKT-20] [CL-BKT-12] writes the last outcome of the share under the button', async () => {
    const user = userEvent.setup();
    renderSample();
    expect(screen.getByText('Last share: none yet')).toBeVisible();

    installShareSheet();
    await user.click(screen.getByRole('button', { name: 'Share' }));
    expect(await screen.findByText('Last share: shared')).toBeVisible();

    installShareSheet(new DOMException('Closed', 'AbortError'));
    await user.click(screen.getByRole('button', { name: 'Share' }));
    expect(await screen.findByText('Last share: canceled')).toBeVisible();

    installShareSheet(new DOMException('No target', 'NotAllowedError'));
    await user.click(screen.getByRole('button', { name: 'Share' }));
    expect(await screen.findByText('Last share: copied')).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('Text copied, to paste where you want');
  });

  it('[BKT-20] [CL-BKT-12] keeps the last outcome when the clipboard is refused too', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('Refused'));
    renderSample();

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(await screen.findByRole('status')).toHaveTextContent('Copy refused');
    expect(screen.getByText('Last share: none yet')).toBeVisible();
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules', async () => {
    const { container } = render(
      <ShareOutcomeSample text="A sample text." selectTargetId="sample-target" />,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
