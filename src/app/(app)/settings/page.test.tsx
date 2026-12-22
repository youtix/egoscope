import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';

import SettingsPage from './page';

import type { Lot } from '@/lib/env';

// The guard proves itself on a database of its own (screen-guard.test.ts), and the lot gate on
// the environment (lots.test.ts): the page owns the path it passes, that a refusal of the guard
// stops it, and the lot that it asks for each section.
const harness = vi.hoisted(() => ({
  guardScreen: vi.fn(),
  isLotActive: vi.fn<(lot: Lot) => boolean>(),
}));
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: harness.guardScreen,
  isLotActive: harness.isLotActive,
}));

const LOT_1_SECTIONS = [
  {
    title: 'Account',
    summary: 'Change your password, or log out of this device or of all devices.',
    link: 'Open the account settings',
    href: '/settings/account',
  },
  {
    title: 'Display',
    summary: 'Choose the time zone of every date and time, and your research tool address.',
    link: 'Open the display settings',
    href: '/settings/display',
  },
  {
    title: 'Parameters',
    summary: 'Read and adjust each parameter of the app, with its default value.',
    link: 'Open the parameters',
    href: '/settings/parameters',
  },
];
const NOTIFICATIONS = {
  title: 'Notifications',
  summary: 'Link your Telegram chat and choose the messages it receives.',
  link: 'Open the notification settings',
  href: '/settings/notifications',
};
const HELP = {
  title: 'Help',
  summary:
    'Install the app, read the glossary, reopen the getting-started guide, or find the documentation and the version.',
  link: 'Open Help',
  href: '/help',
};

/** Serves the lots up to `lot`, as a build of that lot does. */
function activeLot(lot: Lot): void {
  harness.isLotActive.mockImplementation((asked) => asked <= lot);
}

/** The sections of the rendered hub, in their order: each heading, sentence and link. */
function shownSections() {
  const titles = screen.getAllByRole('heading', { level: 2 }).map((title) => title.textContent);
  const summaries = screen.getAllByText(/\.$/u).map((summary) => summary.textContent);
  const links = screen.getAllByRole('link');
  return titles.map((title, index) => ({
    title,
    summary: summaries[index],
    link: links[index]?.textContent,
    href: links[index]?.getAttribute('href'),
  }));
}

describe('SettingsPage', () => {
  beforeEach(() => {
    harness.guardScreen.mockReset();
    harness.isLotActive.mockReset();
    harness.guardScreen.mockResolvedValue({
      id: 4,
      device: 'Phone',
      openedAt: toEpochMs(Date.UTC(2026, 10, 23, 9)),
      passwordStatus: 'chosen',
    });
  });

  it('[IHM-37] [CL-IHM-09] checks the session, then lists Account, Display and Parameters, each with its sentence and its link, and links to the one Help screen, without Notifications in Lot 1', async () => {
    activeLot(1);

    render(await SettingsPage());

    expect(harness.guardScreen).toHaveBeenCalledExactlyOnceWith('/settings');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Settings');
    expect(shownSections()).toStrictEqual([...LOT_1_SECTIONS, HELP]);
  });

  it('[IHM-37] lists Notifications, with its link, before Help in Lot 2', async () => {
    activeLot(2);

    render(await SettingsPage());

    expect(shownSections()).toStrictEqual([...LOT_1_SECTIONS, NOTIFICATIONS, HELP]);
  });

  it('[TRV-58] shows nothing when the guard refuses the device', async () => {
    harness.guardScreen.mockRejectedValue(new Error('NEXT_REDIRECT'));

    await expect(SettingsPage()).rejects.toThrow('NEXT_REDIRECT');
  });
});
