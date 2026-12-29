import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ProfilesBlock } from './profiles-block';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock(import('@/lib/db'), async (importOriginal) => ({ ...(await importOriginal()), getDb }));
const reads = vi.hoisted(() => ({
  getProfile: vi.fn(),
  listProfiles: vi.fn(),
  validatedSheets: vi.fn(),
  coverage: vi.fn(),
  plannedEnds: vi.fn(),
  remainingRefusalSum: vi.fn(),
  getParam: vi.fn(),
}));
vi.mock(import('@/lib/sensitivity'), () => ({
  getProfile: reads.getProfile,
  listProfiles: reads.listProfiles,
}));
vi.mock(import('@/lib/taxonomy'), () => ({ validatedSheets: reads.validatedSheets }));
vi.mock(import('@/lib/backtests'), async (importOriginal) => ({
  ...(await importOriginal()),
  coverage: reads.coverage,
  plannedEnds: reads.plannedEnds,
}));
vi.mock(import('@/lib/imports'), () => ({ remainingRefusalSum: reads.remainingRefusalSum }));
vi.mock(import('@/lib/params'), () => ({ getParam: reads.getParam }));

const PLAYER_ID = '5f0c6a3e-9b1d-4c2a-8e7f-1a2b3c4d5e6f';
const NOTICE = 'A measure of the past, an unproven hypothesis, no betting recommendation';

// Of a type's sheet and of a line of the profile list, the block reads these alone.
const FAN_VOTE = { id: 'fan-vote', name: 'Fan vote' };
const MEDIA_STORM = { id: 'media-storm', name: 'Media storm' };
const ARCHIVED = { eventTypeId: 'old-type', typeName: 'Old type', isArchived: true };

type Listed = Readonly<{
  types: readonly (typeof FAN_VOTE)[];
  archived: readonly (typeof ARCHIVED)[];
}>;

/** Renders the player's block, with a line per validated type and per archived profile. */
async function renderBlock({ types, archived }: Listed) {
  getDb.mockResolvedValue({ ok: true, db: {} });
  reads.validatedSheets.mockResolvedValue(types);
  reads.listProfiles.mockResolvedValue({ profiles: archived });
  reads.getProfile.mockResolvedValue(null);
  reads.coverage.mockResolvedValue([]);
  reads.plannedEnds.mockResolvedValue(new Map());
  reads.remainingRefusalSum.mockResolvedValue(0);
  reads.getParam.mockResolvedValue('Europe/Paris');
  return render(await ProfilesBlock({ playerId: PLAYER_ID }));
}

describe('the method notice of the profiles block', () => {
  it.each<[string, Listed]>([
    ['two lines', { types: [FAN_VOTE, MEDIA_STORM], archived: [] }],
    ['a line and an archived profile', { types: [FAN_VOTE], archived: [ARCHIVED] }],
    ['an archived profile alone', { types: [], archived: [ARCHIVED] }],
  ])(
    '[IHM-50] closes %s with the short notice and its link to the method, once',
    async (_name, listed) => {
      await renderBlock(listed);

      const notice = screen.getByText(NOTICE);
      const last = screen.getAllByRole('listitem').at(-1);
      expect(last?.compareDocumentPosition(notice)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(screen.getByRole('link', { name: 'Method and limits' })).toHaveAttribute(
        'href',
        '/method',
      );
    },
  );

  it('[IHM-50] shows no notice while it has no line', async () => {
    await renderBlock({ types: [], archived: [] });

    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Method and limits' })).not.toBeInTheDocument();
  });
});
