import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { ShareButton } from './share-button';

import type { ShareOutcome } from './share-button';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };

const PROMPT = 'You are a research assistant. Return JSON.';

/** Gives the page the phone's share sheet, which `share` stands for. */
function installShareSheet(share: (data: ShareData) => Promise<void>): void {
  Object.defineProperty(navigator, 'share', { value: share, configurable: true });
}

/** The share button of a request, with the callback that hears its outcomes if there is one. */
function renderShare(onOutcome?: (outcome: ShareOutcome) => void): void {
  render(
    <ShareButton
      text={PROMPT}
      label="Share"
      copiedMessage="Prompt copied, to paste where you want"
      fallbackMessage="Copy refused: copy the prompt with a long press."
      {...(onOutcome === undefined ? {} : { onOutcome })}
    />,
  );
}

describe('ShareButton', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'share');
  });

  it("hands the whole text to the phone's share sheet", async () => {
    const user = userEvent.setup();
    const share = vi.fn<(data: ShareData) => Promise<void>>(async () => {
      await Promise.resolve();
    });
    installShareSheet(share);
    renderShare();

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(share).toHaveBeenCalledWith({ text: PROMPT });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('copies the text instead where the phone has no share sheet, and says so', async () => {
    const user = userEvent.setup();
    renderShare();

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(await navigator.clipboard.readText()).toBe(PROMPT);
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Prompt copied, to paste where you want',
    );
  });

  it('copies the text instead when the share sheet fails', async () => {
    const user = userEvent.setup();
    installShareSheet(async () => {
      await Promise.reject(new DOMException('No target', 'NotAllowedError'));
    });
    renderShare();

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Prompt copied, to paste where you want',
    );
  });

  it('does nothing when the owner closes the share sheet', async () => {
    const user = userEvent.setup();
    const copy = vi.spyOn(navigator.clipboard, 'writeText');
    installShareSheet(async () => {
      await Promise.reject(new DOMException('Closed', 'AbortError'));
    });
    renderShare();

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(copy).not.toHaveBeenCalled();
  });

  it('[BKT-20] [CL-BKT-12] reports a completed share once, the clipboard untouched', async () => {
    const user = userEvent.setup();
    const onOutcome = vi.fn<(outcome: ShareOutcome) => void>();
    const copy = vi.spyOn(navigator.clipboard, 'writeText');
    installShareSheet(async () => {
      await Promise.resolve();
    });
    renderShare(onOutcome);

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(onOutcome.mock.calls).toStrictEqual([['shared']]);
    expect(copy).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('[BKT-20] [CL-BKT-12] reports a canceled share once, copying nothing and saying nothing', async () => {
    const user = userEvent.setup();
    const onOutcome = vi.fn<(outcome: ShareOutcome) => void>();
    const copy = vi.spyOn(navigator.clipboard, 'writeText');
    installShareSheet(async () => {
      await Promise.reject(new DOMException('Closed', 'AbortError'));
    });
    renderShare(onOutcome);

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(onOutcome.mock.calls).toStrictEqual([['canceled']]);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(copy).not.toHaveBeenCalled();
  });

  it('[BKT-20] [CL-BKT-12] reports a copy once where the phone has no share sheet', async () => {
    const user = userEvent.setup();
    const onOutcome = vi.fn<(outcome: ShareOutcome) => void>();
    renderShare(onOutcome);

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Prompt copied, to paste where you want',
    );
    expect(await navigator.clipboard.readText()).toBe(PROMPT);
    expect(onOutcome.mock.calls).toStrictEqual([['copied']]);
  });

  it('[BKT-20] [CL-BKT-12] reports a copy, never a share, when the share sheet fails', async () => {
    const user = userEvent.setup();
    const onOutcome = vi.fn<(outcome: ShareOutcome) => void>();
    installShareSheet(async () => {
      await Promise.reject(new DOMException('No target', 'NotAllowedError'));
    });
    renderShare(onOutcome);

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Prompt copied, to paste where you want',
    );
    expect(onOutcome.mock.calls).toStrictEqual([['copied']]);
  });

  it('[BKT-20] [CL-BKT-12] reports nothing when the clipboard is refused too', async () => {
    const user = userEvent.setup();
    const onOutcome = vi.fn<(outcome: ShareOutcome) => void>();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('Refused'));
    renderShare(onOutcome);

    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Copy refused: copy the prompt with a long press.',
    );
    expect(onOutcome).not.toHaveBeenCalled();
  });

  it('[BKT-20] [CL-BKT-12] takes a throwing callback for a bug of the screen, not for a failed share', async () => {
    const user = userEvent.setup();
    const bug = new Error('The screen could not record the share');
    const onOutcome = vi.fn<(outcome: ShareOutcome) => void>((outcome) => {
      if (outcome === 'shared') {
        throw bug;
      }
    });
    const copy = vi.spyOn(navigator.clipboard, 'writeText');
    installShareSheet(async () => {
      await Promise.resolve();
    });
    // The throw ends the promise of the press, which nobody awaits, so the test catches that
    // rejection itself: it takes the listeners of the process for the length of the test
    // (Vitest's own fails the run on any unhandled rejection), puts one of its own, and gives
    // the others back when the test ends, whatever its result.
    const saved = process.listeners('unhandledRejection');
    const heard = vi.fn<(reason: unknown) => void>();
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', heard);
    onTestFinished(() => {
      process.removeListener('unhandledRejection', heard);
      for (const listener of saved) {
        process.on('unhandledRejection', listener);
      }
    });
    renderShare(onOutcome);

    await user.click(screen.getByRole('button', { name: 'Share' }));

    await vi.waitFor(() => {
      expect(heard).toHaveBeenCalledOnce();
    });
    expect(heard.mock.calls[0]?.[0]).toBe(bug);
    expect(onOutcome.mock.calls).toStrictEqual([['shared']]);
    expect(copy).not.toHaveBeenCalled();
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('[BKT-20] reports each press, one after the other', async () => {
    const user = userEvent.setup();
    const onOutcome = vi.fn<(outcome: ShareOutcome) => void>();
    installShareSheet(async () => {
      await Promise.resolve();
    });
    renderShare(onOutcome);

    await user.click(screen.getByRole('button', { name: 'Share' }));
    await user.click(screen.getByRole('button', { name: 'Share' }));

    expect(onOutcome.mock.calls).toStrictEqual([['shared'], ['shared']]);
  });

  it('[IHM-61] passes the WCAG 2.2 AA rules', async () => {
    const { container } = render(
      <ShareButton
        text={PROMPT}
        label="Share"
        copiedMessage="Prompt copied"
        fallbackMessage="Copy refused."
        selectTargetId="prompt"
      />,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
