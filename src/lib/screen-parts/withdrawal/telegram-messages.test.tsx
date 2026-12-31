import { render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { TelegramOutcome } from './telegram-messages';

import type { DeletionOutcome, MessageLeft } from '@/lib/withdrawal';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PARIS = 'Europe/Paris';

/** A message sent in November 2026, on `day` at `hour`:30 UTC. */
const sent = (day: number, hour: number, isDigest = false): MessageLeft => ({
  sentAt: toEpochMs(Date.UTC(2026, 10, day, hour, 30)),
  isDigest,
});

/** The outcome shown in `zone`: its paragraphs, then its lines, in their order. */
function shown(outcome: DeletionOutcome, zone = PARIS) {
  const { container } = render(<TelegramOutcome outcome={outcome} zone={zone} />);
  return {
    container,
    paragraphs: screen.queryAllByRole('paragraph').map(({ textContent }) => textContent),
    lines: screen.queryAllByRole('listitem').map(({ textContent }) => textContent),
  };
}

describe('TelegramOutcome', () => {
  it('[TEL-38] [CL-TEL-09] renders nothing at all when no message was deleted and none is left', () => {
    const { container } = shown({ deletedCount: 0, refused: [], unreachable: [] });

    expect(container).toBeEmptyDOMElement();
  });

  it('[TEL-38] [CL-TEL-09] says how many messages were deleted, with no list when none is left', () => {
    const { container, paragraphs } = shown({ deletedCount: 1, refused: [], unreachable: [] });

    expect(paragraphs).toStrictEqual(['1 Telegram message deleted.']);
    expect(container).toHaveTextContent(/^1 Telegram message deleted\.$/u);
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('[TEL-38] [CL-TEL-09] says that none was deleted when one is left, with its send date, time and zone', () => {
    const { paragraphs, lines } = shown({
      deletedCount: 0,
      refused: [sent(18, 0)],
      unreachable: [],
    });

    expect(paragraphs).toStrictEqual([
      '0 Telegram messages deleted.',
      '1 message stays in the chat for you to delete, since Telegram did not delete it.',
    ]);
    expect(lines).toStrictEqual(['Wednesday 18 November 2026, 01:30 Paris time']);
  });

  it('[TEL-38] [CL-TEL-09] lists the refused and the unreachable messages together, in the order in which they were sent, a digest named, two that read alike each on a line of its own', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const { container, paragraphs, lines } = shown({
      deletedCount: 2,
      refused: [sent(20, 11, true), sent(17, 12)],
      unreachable: [sent(18, 0), sent(16, 8), sent(18, 0)],
    });

    expect(paragraphs).toStrictEqual([
      '2 Telegram messages deleted.',
      '5 messages stay in the chat for you to delete, since Telegram did not delete them.',
    ]);
    expect(lines).toStrictEqual([
      'Monday 16 November 2026, 09:30 Paris time',
      'Tuesday 17 November 2026, 13:30 Paris time',
      'Wednesday 18 November 2026, 01:30 Paris time',
      'Wednesday 18 November 2026, 01:30 Paris time',
      'Friday 20 November 2026, 12:30 Paris time, a digest',
    ]);
    expect(consoleError).not.toHaveBeenCalled();
    const results = await axe.run(container, WCAG_22_AA);
    expect(results.violations).toStrictEqual([]);
  });

  it('[TEL-38] [CL-TEL-09] writes the send instants in the zone of the owner, which each line names', () => {
    const { lines } = shown(
      { deletedCount: 0, refused: [sent(18, 0, true)], unreachable: [sent(18, 12)] },
      'America/New_York',
    );

    expect(lines).toStrictEqual([
      'Tuesday 17 November 2026, 19:30 New York time, a digest',
      'Wednesday 18 November 2026, 07:30 New York time',
    ]);
  });
});
