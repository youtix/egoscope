import { render, screen, within } from '@testing-library/react';
import { headers } from 'next/headers';
import { describe, expect, it, vi } from 'vitest';

import { InstallationBlock } from './installation-block';

vi.mock(import('next/headers'), async (importOriginal) => ({
  ...(await importOriginal()),
  headers: vi.fn(),
}));

const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';
const DESKTOP_CHROME =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const BROWSER_NAME = /^(?:iPhone and iPad|Android|Computer),/u;

/** Renders the block for a request with these headers, and gives the browsers it lists, each with whether it is open. */
async function listing(headerList: Headers): Promise<readonly (readonly [string, boolean])[]> {
  vi.mocked(headers).mockResolvedValue(headerList);
  render(await InstallationBlock());
  return screen
    .getAllByRole('group')
    .map((group) => [
      within(group).getByText(BROWSER_NAME).textContent,
      group.hasAttribute('open'),
    ]);
}

describe('InstallationBlock', () => {
  it('[IHM-02] reads the browser from the user-agent header of the request, Chrome on Android first', async () => {
    const browsers = await listing(new Headers({ 'user-agent': ANDROID_CHROME }));

    expect(browsers[0]).toStrictEqual(['Android, Chrome (your browser)', true]);
    expect(browsers).toHaveLength(6);
  });

  it('[IHM-02] reads Chrome on a computer first for the agent of a computer', async () => {
    const browsers = await listing(new Headers({ 'user-agent': DESKTOP_CHROME }));

    expect(browsers[0]).toStrictEqual(['Computer, Chrome (your browser)', true]);
  });

  it('[IHM-02] marks no browser as the current one for a request without a user agent', async () => {
    const browsers = await listing(new Headers());

    expect(browsers[0]).toStrictEqual(['iPhone and iPad, Safari', false]);
    expect(
      browsers.filter(([name, isOpen]) => isOpen || name.includes('your browser')),
    ).toStrictEqual([]);
  });
});
