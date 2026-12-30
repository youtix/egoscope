import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { eq } from 'drizzle-orm';
import { IDBFactory } from 'fake-indexeddb';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { requireSession } from '@/lib/auth';
import {
  createTestDatabase,
  eventTypes,
  getDb,
  parameterOverrides,
  serveTestDatabase,
} from '@/lib/db';
import { draftKey } from '@/lib/device-drafts';
import { guardScreen } from '@/lib/navigation';
import { reject, seedCandidateTypes } from '@/lib/taxonomy';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { assertNoBettingWords, definition } from '@/lib/wording';
import researchResult from '@data/fixtures/ai-exchange/exploration/research-result.json';
import fixture from '@data/fixtures/taxonomy/exploration-types.json';

import ExploreNewTypesPage from './page';

import type { Database } from '@/lib/db';
import type { DraftUpload } from '@/lib/device-drafts';

// The guard proves itself on a database of its own (screen-guard.test.ts): the page owns
// the path it passes, and a redirect of the guard stops it.
vi.mock(import('@/lib/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  guardScreen: vi.fn(),
}));
vi.mock(import('next/navigation'), async (importOriginal) => ({
  ...(await importOriginal()),
  redirect: vi.fn(() => {
    throw new Error('NEXT_REDIRECT');
  }),
}));
vi.mock(import('@/lib/auth'), () => ({ requireSession: vi.fn() }));
// The real function, watched: a test sees whether the page asked for the database.
vi.mock(import('@/lib/db'), async (importOriginal) => {
  const original = await importOriginal();
  return { ...original, getDb: vi.fn(original.getDb) };
});

// The route's draft actions, over a map, each taking a turn of the event loop as a call
// over the network does; draft-actions.test.ts proves the real ones.
const network = vi.hoisted(() => ({ underWay: 0, held: new Map<string, DraftUpload>() }));
vi.mock(import('./draft-actions'), () => {
  const overTheNetwork = async (): Promise<void> => {
    network.underWay += 1;
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    network.underWay -= 1;
  };
  return {
    checkDrafts: async (sent) => {
      await overTheNetwork();
      return {
        withdrawnEventCount: 0,
        retentionDays: 7,
        copies: sent.map((target) => ({
          target,
          updatedAt: network.held.get(draftKey(target))?.updatedAt ?? null,
          requestImported: false,
        })),
      };
    },
    loadDraft: async (target) => {
      await overTheNetwork();
      const upload = network.held.get(draftKey(target));
      return upload === undefined
        ? null
        : { text: upload.text, updatedAt: upload.updatedAt, originDevice: 'Phone' };
    },
    saveDraftCopy: async (upload) => {
      await overTheNetwork();
      network.held.set(draftKey(upload.target), upload);
      return {
        ok: true,
        value: { withdrawnEventCount: 0, wasWritten: true, updatedAt: upload.updatedAt },
      };
    },
    discardDraftCopy: async (target) => {
      await overTheNetwork();
      network.held.delete(draftKey(target));
    },
  };
});

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const START = toEpochMs(Date.UTC(2026, 10, 26, 9, 0));
const SESSION = {
  id: 4,
  device: 'Phone',
  openedAt: toEpochMs(Date.UTC(2026, 10, 26, 8)),
  passwordStatus: 'chosen',
} as const;
const { feud: FEUD, standoff: STANDOFF } = fixture.types;
const TWO_TYPES = `{"format": "egoscope-exploration", "format_version": "1.0", "proposed_types": ${JSON.stringify([FEUD, STANDOFF])}}`;
const RESEARCH_RESULT = researchResult.pasted.join('\n');
const OFFLINE = 'Unavailable offline: connect to the internet to do this.';
// The four steps of the round trip, in their order (IHM-31).
const HOW_TO: readonly string[] = [
  'Copy the prompt.',
  'Paste it into your research AI and run the research.',
  'Copy the whole answer of the AI.',
  'Come back here and paste it below.',
];

/** Waits, between two turns of the event loop, until no call of the drafts runs. */
async function workEnded(): Promise<void> {
  do {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  } while (network.underWay > 0);
}

/**
 * A database of the test's own at a fixed instant, with the seeded proposals, served by
 * `serveTestDatabase` as the process database, so that the page reads it and its actions
 * run in a real transaction.
 */
async function servedDatabase(): Promise<Database> {
  onTestFinished(installFakeClock(fixedClock(START)));
  const database = await createTestDatabase();
  onTestFinished(database.close);
  onTestFinished(serveTestDatabase(database));
  await seedCandidateTypes(database.db, START);
  return database.db;
}

type User = ReturnType<typeof userEvent.setup>;

/** Opens the screen, chooses `mode` and generates the prompt. */
async function generate(user: User, choose?: (user: User) => Promise<void>): Promise<void> {
  render(await ExploreNewTypesPage());
  await choose?.(user);
  await user.click(screen.getByRole('button', { name: 'Generate the prompt' }));
}

/** Pastes `text` into the paste area of the response and checks it. */
async function pasteAndCheck(user: User, text: string): Promise<void> {
  const field = await screen.findByRole('textbox', { name: 'Pasted text' });
  await user.click(field);
  await user.paste(text);
  await user.click(screen.getByRole('button', { name: 'Check the response' }));
}

describe('ExploreNewTypesPage', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let isOnline = true;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(guardScreen).mockResolvedValue(SESSION);
    vi.mocked(requireSession).mockResolvedValue({ ok: true, value: SESSION });
    network.held.clear();
    vi.stubGlobal('indexedDB', new IDBFactory());
    isOnline = true;
    vi.spyOn(navigator, 'onLine', 'get').mockImplementation(() => isOnline);
    return async () => {
      await workEnded();
      vi.unstubAllGlobals();
    };
  });

  it('[IHM-31] [TAX-16] [IHM-39] passes its path to the guard and gives the general prompt, its copy button and the four steps', async () => {
    await servedDatabase();
    const user = userEvent.setup();

    await generate(user);

    expect(guardScreen).toHaveBeenCalledExactlyOnceWith('/types/explore');
    expect(screen.getByRole('heading', { level: 1, name: /Explore new types/u })).toBeVisible();
    const prompt = await screen.findByRole('region', { name: 'Prompt' });
    assertNoBettingWords(prompt.textContent);
    expect(prompt).toHaveTextContent('egoscope-exploration');
    const items = screen.getAllByRole('listitem').map((item) => item.textContent);
    expect([
      items.filter((item) => HOW_TO.includes(item)),
      screen.queryAllByRole('button', { name: 'Copy the prompt' }).length,
    ]).toStrictEqual([HOW_TO, 1]);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[IHM-15] gives the exploration prompt its definition at the title of the screen', async () => {
    await servedDatabase();
    render(await ExploreNewTypesPage());

    const heading = screen.getByRole('heading', { level: 1 });
    expect(within(heading).getByRole('button', { name: 'Explore new types' })).toBeVisible();
    expect(screen.getByText(definition('explorationPrompt').text)).toBeInTheDocument();
  });

  it('[TRV-71] [CL-IHM-04] states once the owner’s zone, in which it dates the kept draft', async () => {
    const db = await servedDatabase();
    await db
      .insert(parameterOverrides)
      .values({ parameterKey: 'display.timeZone', value: 'America/New_York' });
    const user = userEvent.setup();

    await generate(user);

    expect(screen.getAllByText('Times in New York time')).toHaveLength(1);
    expect(screen.queryByText(/^Draft saved at /u)).not.toBeInTheDocument();
    await user.click(await screen.findByRole('textbox', { name: 'Pasted text' }));
    await user.paste(TWO_TYPES);
    expect(await screen.findByText('Draft saved at Thu 26 Nov 2026, 04:00')).toBeVisible();
    expect(screen.getAllByText('Times in New York time')).toHaveLength(1);
  });

  it('[IHM-10] goes where the guard sends a device without a session', async () => {
    vi.mocked(guardScreen).mockImplementation(async () => {
      await Promise.resolve();
      redirect('/log-in?next=%2Ftypes%2Fexplore');
    });

    await expect(ExploreNewTypesPage()).rejects.toThrow('NEXT_REDIRECT');
    expect(getDb).not.toHaveBeenCalled();
  });

  it('[TAX-16] refuses a blank idea on its field and keeps the choice', async () => {
    await servedDatabase();
    const user = userEvent.setup();

    await generate(user, async () => {
      await user.click(screen.getByRole('radio', { name: 'Targeted' }));
    });

    const idea = screen.getByRole('textbox', { name: /Idea, in one sentence/u });
    await waitFor(() => {
      expect(idea).toHaveAccessibleDescription(
        /Describe your idea in one sentence, or choose a proposal to deepen\./u,
      );
    });
    expect(screen.getByRole('radio', { name: 'Targeted' })).toBeChecked();
    expect(screen.queryByRole('region', { name: 'Prompt' })).not.toBeInTheDocument();
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-16] answers a refused targeted choice with that choice, the values that its form returns to', async () => {
    const db = await servedDatabase();
    const user = userEvent.setup();
    const idea = 'A rival mocks the player in the press.';

    await generate(user, async () => {
      await user.click(screen.getByRole('radio', { name: 'Targeted' }));
      await user.selectOptions(
        screen.getByRole('combobox', { name: /What to deepen/u }),
        'Public humiliation',
      );
      await user.type(screen.getByRole('textbox', { name: /Idea, in one sentence/u }), idea);
      await db.transaction(async (tx) =>
        reject(tx, 'public-humiliation', { reason: 'not_clean', expectedVersion: 1 }),
      );
    });

    const aim = screen.getByRole('combobox', { name: /What to deepen/u });
    await waitFor(() => {
      expect(aim).toHaveAccessibleDescription(
        /This type is no longer a proposal: choose another one, or deepen an idea\./u,
      );
    });
    const ideaField = screen.getByRole<HTMLInputElement>('textbox', {
      name: /Idea, in one sentence/u,
    });
    act(() => {
      ideaField.form?.reset();
    });
    expect(screen.getByRole('radio', { name: 'Targeted' })).toBeChecked();
    expect(ideaField).toHaveValue(idea);
  });

  it('[TAX-16] [IHM-31] [CL-DSN-17] gives a prompt without betting words in each targeted mode, with the draft and the response form of its target', async () => {
    await servedDatabase();
    const user = userEvent.setup();
    await generate(user);
    await user.click(await screen.findByRole('textbox', { name: 'Pasted text' }));
    await user.paste(TWO_TYPES);
    await screen.findByText(/^Draft saved at /u);
    const aim = screen.getByRole('combobox', { name: /What to deepen/u });
    const prompt = async (): Promise<string> => {
      const region = await screen.findByRole('region', { name: 'Prompt' });
      return region.textContent;
    };

    await user.click(screen.getByRole('radio', { name: 'Targeted' }));
    await user.selectOptions(aim, 'Public humiliation');
    await user.click(screen.getByRole('button', { name: 'Generate the prompt' }));
    await waitFor(async () => {
      expect(await prompt()).toContain('Public humiliation');
    });
    const onProposal = await prompt();
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Pasted text' })).toHaveValue('');
    });
    await pasteAndCheck(user, TWO_TYPES);
    await screen.findByRole('region', { name: 'Public humiliation' });
    await user.selectOptions(aim, 'An idea of my own');
    await user.type(
      screen.getByRole('textbox', { name: /Idea, in one sentence/u }),
      'A player mocks a rival in the press.',
    );
    await user.click(screen.getByRole('button', { name: 'Generate the prompt' }));
    await waitFor(async () => {
      expect(await prompt()).toContain('A player mocks a rival in the press.');
    });

    assertNoBettingWords(onProposal);
    assertNoBettingWords(await prompt());
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Pasted text' })).toHaveValue(TWO_TYPES);
    });
  });

  it('[TAX-17] [CA-TAX-08] [IHM-42] keeps the pasted response as the draft, previews it and creates only the ticked type', async () => {
    const db = await servedDatabase();
    const user = userEvent.setup();
    await generate(user);

    await pasteAndCheck(user, TWO_TYPES);
    const feud = await screen.findByRole('region', { name: 'Proposed type 1' });
    expect(
      network.held.get(draftKey({ kind: 'exploration_response', eventTypeId: null }))?.text,
    ).toBe(TWO_TYPES);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    await user.click(
      within(feud).getByRole('checkbox', { name: 'Create a proposal from this type' }),
    );
    await user.click(screen.getByRole('button', { name: 'Create the ticked proposals' }));

    await screen.findByText('1 proposal created');
    const created = await db
      .select({ name: eventTypes.name, status: eventTypes.status })
      .from(eventTypes)
      .where(eq(eventTypes.origin, 'exploration'));
    expect([
      created,
      screen.getAllByRole('link', { name: 'Locker room feud' }).length,
    ]).toStrictEqual([[{ name: 'Locker room feud', status: 'proposed' }], 1]);
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Pasted text' })).toHaveValue('');
    });
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-17] asks to tick a type before creating, keeping the preview', async () => {
    await servedDatabase();
    const user = userEvent.setup();
    await generate(user);
    await pasteAndCheck(user, TWO_TYPES);
    await screen.findByRole('region', { name: 'Proposed type 1' });

    await user.click(screen.getByRole('button', { name: 'Create the ticked proposals' }));

    expect(
      await screen.findByText('Tick at least one type to create, or abandon the preview.'),
    ).toBeVisible();
    expect(screen.getByRole('region', { name: 'Proposed type 2' })).toBeVisible();
  });

  it('[CA-TAX-17] refuses a backtest result with what is wrong, showing no preview', async () => {
    await servedDatabase();
    const user = userEvent.setup();
    await generate(user);

    await pasteAndCheck(user, RESEARCH_RESULT);

    expect(await screen.findByText('This text is not an exploration response.')).toBeVisible();
    expect(screen.queryByRole('heading', { name: 'Preview' })).not.toBeInTheDocument();
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-17] [CL-DSN-17] previews the response beside the targeted proposal and copies the picked element', async () => {
    const db = await servedDatabase();
    const user = userEvent.setup();
    await generate(user, async () => {
      await user.click(screen.getByRole('radio', { name: 'Targeted' }));
      await user.selectOptions(
        screen.getByRole('combobox', { name: /What to deepen/u }),
        'Public humiliation',
      );
    });

    await pasteAndCheck(user, TWO_TYPES);
    const feud = await screen.findByRole('region', { name: 'Proposed type 1' });
    expect(screen.getByRole('region', { name: 'Public humiliation' })).toBeVisible();
    await user.click(within(feud).getByRole('checkbox', { name: 'Definition' }));
    await user.click(
      screen.getByRole('button', {
        name: 'Create the ticked proposals and copy the chosen elements',
      }),
    );

    expect(
      await screen.findByText('The chosen elements were copied into the proposal.'),
    ).toBeVisible();
    expect(screen.queryByText('0 proposals created')).not.toBeInTheDocument();
    const [target] = await db
      .select({ definition: eventTypes.definition })
      .from(eventTypes)
      .where(eq(eventTypes.id, 'public-humiliation'));
    expect(target?.definition).toBe(FEUD.definition);
  });

  it('[IHM-58] offline, keeps the draft and waits with the reason', async () => {
    await servedDatabase();
    const user = userEvent.setup();
    await generate(user);
    await pasteAndCheck(user, TWO_TYPES);
    await screen.findByRole('region', { name: 'Proposed type 1' });

    isOnline = false;
    globalThis.dispatchEvent(new Event('offline'));

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Create the ticked proposals' }),
      ).toHaveAccessibleDescription(OFFLINE);
    });
    expect(screen.getByRole('button', { name: 'Abandon the preview' })).toHaveAccessibleDescription(
      OFFLINE,
    );
    expect(screen.getByRole('textbox', { name: 'Pasted text' })).toHaveValue(TWO_TYPES);
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[TAX-17] [DSN-32] abandons the preview after two confirmations, discarding the draft', async () => {
    await servedDatabase();
    const user = userEvent.setup();
    await generate(user);
    await pasteAndCheck(user, TWO_TYPES);
    await screen.findByRole('region', { name: 'Proposed type 1' });

    await user.click(screen.getByRole('button', { name: 'Abandon the preview' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', {
        name: 'Continue abandoning',
      }),
    );
    await user.click(
      within(
        await screen.findByRole('alertdialog', { name: 'Discard the draft for good?' }),
      ).getByRole('button', { name: 'Discard the draft for good' }),
    );

    expect(
      await screen.findByText('Preview abandoned: the pasted response is discarded.'),
    ).toBeVisible();
    expect(await screen.findByRole('textbox', { name: 'Pasted text' })).toHaveValue('');
    expect(network.held.size).toBe(0);
    expect(screen.getByRole('button', { name: 'Check the response' })).toHaveAccessibleDescription(
      'Paste the response first.',
    );
    await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
