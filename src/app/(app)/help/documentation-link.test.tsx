import { act, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { assertNoBettingWords } from '@/lib/wording';

import { DocumentationLink } from './documentation-link';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ADDRESS = 'https://docs.example.test/project/tree/main/docs/guide';
const LINK = 'Documentation (opens outside the app)';
const OFFLINE_SENTENCE = 'The documentation link needs a connection.';

/** Renders the link while the device is online. */
function setUp(): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  render(<DocumentationLink href={ADDRESS} />);
}

/** Cuts the connection of the device, which the browser announces. */
function goOffline(): void {
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  act(() => {
    globalThis.dispatchEvent(new Event('offline'));
  });
}

/** The identifiers of the accessibility rules that the page breaks. */
async function accessibilityViolations(): Promise<readonly string[]> {
  const results = await axe.run(document.body, WCAG_22_AA);
  return results.violations.map((violation) => violation.id);
}

describe('DocumentationLink', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('[TRV-79] links to the documentation, marked as opening outside the app, in a new tab', () => {
    setUp();

    const link = screen.getByRole('link', { name: LINK });
    expect(link).toHaveAttribute('href', ADDRESS);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('[CL-IHM-09] says nothing about a connection while the device is online', () => {
    setUp();

    expect(screen.queryByText(OFFLINE_SENTENCE)).not.toBeInTheDocument();
  });

  it('[CL-IHM-09] says that the link needs a connection while the device is offline', () => {
    setUp();
    goOffline();

    expect(screen.getByText(OFFLINE_SENTENCE)).toBeVisible();
    expect(screen.getByRole('link', { name: LINK })).toHaveAttribute('href', ADDRESS);
  });

  it('[IHM-61] passes the accessibility rules and says no betting word online', async () => {
    setUp();

    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(document.body.textContent);
  });

  it('[IHM-61] passes the accessibility rules and says no betting word offline', async () => {
    setUp();
    goOffline();

    expect(screen.getByText(OFFLINE_SENTENCE)).toBeVisible();
    expect(await accessibilityViolations()).toStrictEqual([]);
    assertNoBettingWords(document.body.textContent);
  });
});
