import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { eq } from 'drizzle-orm';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createTestDatabase, eventTypes, importEventOutcomes } from '@/lib/db';
import { check } from '@/lib/imports';
import { err, ok } from '@/lib/result';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';
import { definition } from '@/lib/wording';
import requestToDo from '@data/fixtures/testing/research-results/request-to-do.json';

import { ImportComposition } from './import-composition';
import { shownPreview } from './queries';
import { SavedSummary } from './saved-summary';
import { importSummary } from './summary-queries';

import type { ShownPreview } from './queries';
import type { ImportActions } from './use-import-flow';
import type { Database } from '@/lib/db';
import type { DraftServer } from '@/lib/device-drafts';
import type { CheckDecisions, CheckInput } from '@/lib/imports';
import type { RequestRow } from '@/lib/testing';
import type { DefinedTerm } from '@/lib/wording';
import type { UserEvent } from '@testing-library/user-event';
import type { ReactNode } from 'react';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const AT = toEpochMs(Date.UTC(2026, 11, 1, 9));
const ZONE = 'Europe/Paris';
const PLAYER = leaguePlayerId('p09');
const DISPUTE = 'public-dispute';
const FEUD = 'public-feud';
const PERIOD = { startOn: '2023-10-24', endOn: '2026-11-08' };
const NONEXISTENT_DAY = '2025-02-30';
// Days a month apart, beyond any correspondence window: the first one holds a saved storm,
// the second one a saved feud, and nothing is saved on the others.
const SAVED_STORM_DAY = '2024-01-10';
const SAVED_FEUD_DAY = '2024-02-10';
const FREE_DAYS = ['2024-03-10', '2024-04-10', '2024-05-10', '2024-06-10'] as const;
// The keys of format 1.0 that object literals cannot spell.
const REQUEST_REFERENCE = 'request_reference';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';
const NO_DECISION: CheckDecisions = {
  mode: undefined,
  splitChoices: [],
  answers: [],
  declined: [],
  verdicts: [],
};

// jsdom replaces the bytes of Node, of which a Buffer is made and which the database wants for
// the fingerprints that the check looks up.
const NODE_BYTES: unknown = Object.getPrototypeOf(Buffer);

type Fact = Readonly<{ on: string; typeId?: string; context?: object | undefined }>;
// The context of an event, whose absence is a warning.
const CONTEXT = requestToDo.events[0]?.context;
// One event of each outcome, in this order: ignored, refused, awaiting its type, a duplicate,
// not recorded, added with a warning and a possible duplicate, and added.
const EVERY_OUTCOME: readonly Fact[] = [
  { on: FREE_DAYS[0], typeId: FEUD },
  { on: NONEXISTENT_DAY },
  { on: FREE_DAYS[1], typeId: DISPUTE },
  { on: SAVED_STORM_DAY },
  { on: FREE_DAYS[2] },
  { on: SAVED_FEUD_DAY, context: undefined },
  { on: FREE_DAYS[3] },
];
const DECLINED_POSITION = 5;

/** The result of the fixture with these events, each with one source of its day. */
function resultText(reference: string, facts: readonly Fact[]): string {
  return JSON.stringify({
    ...requestToDo,
    [REQUEST_REFERENCE]: reference,
    events: facts.map(({ on, typeId = MEDIA_STORM, ...given }, index) => ({
      [EVENT_TYPE]: typeId,
      [PUBLIC_DATE]: on,
      description: 'The press covers the player for two days.',
      sources: [
        {
          url: `https://www.national-sports.example/news/${String(index)}`,
          outlet: 'A national sports outlet (fictitious)',
          title: 'A day of wide coverage',
          [PUBLICATION_DATE]: on === NONEXISTENT_DAY ? FREE_DAYS[0] : on,
        },
      ],
      context: CONTEXT,
      confidence: 'high',
      ...given,
    })),
  });
}

/** A server that holds no draft and takes each one, which the paste area keeps on the device. */
const draftServer: DraftServer = {
  check: vi.fn<DraftServer['check']>().mockResolvedValue({
    withdrawnEventCount: 0,
    retentionDays: 7,
    copies: [],
  }),
  load: vi.fn<DraftServer['load']>().mockResolvedValue(null),
  save: async ({ updatedAt }) => {
    await Promise.resolve();
    return ok({ withdrawnEventCount: 0, wasWritten: true, updatedAt });
  },
  discard: vi.fn<DraftServer['discard']>().mockResolvedValue(undefined),
};

/** The previews that the real check gives, by what they hold. */
type Previews = Readonly<Record<'everyOutcome' | 'savable' | 'refusedWhole', ShownPreview>>;

/** Everything that the states of the screen are made of. */
type World = Readonly<{
  previews: Previews;
  actions: Readonly<{
    [Name in keyof ImportActions<ShownPreview>]: ReturnType<
      typeof vi.fn<ImportActions<ShownPreview>[Name]>
    >;
  }>;
  user: UserEvent;
  /** The screen, at the address of the saved import or without one. */
  at: (address: 'saved' | 'unsaved') => ReactNode;
}>;

const preview = () => screen.getByRole('region', { name: 'Result of the check' });
const button = (name: string) => screen.getByRole('button', { name });

/** Pastes a text in the empty paste area and checks it, which shows `shown`. */
async function checkText({ actions, at, user }: World, shown: ShownPreview): Promise<void> {
  actions.check.mockResolvedValue({ kind: 'shown', shown });
  render(at('unsaved'));
  await user.click(await screen.findByRole('textbox', { name: 'Pasted text' }));
  await user.paste('The text of the result.');
  await screen.findByText(/^Draft saved at /u);
  await user.click(button('Check'));
  await waitFor(preview);
}

/** Saves the preview shown, which has changed elsewhere and now holds every outcome. */
async function saveOutOfDate(world: World): Promise<void> {
  const { previews, actions, user } = world;
  await checkText(world, previews.savable);
  actions.save.mockResolvedValue({ kind: 'out_of_date', shown: previews.everyOutcome });
  await user.click(button('Save'));
  await screen.findByText('Changed elsewhere');
}

const PREVIEW_TERMS = [
  'followedPlayer',
  'coverage',
  'eventType',
  'researchConfidence',
  'precedence',
] as const;

type State = Readonly<{
  what: string;
  /** The terms whose definition the state opens. */
  terms: readonly DefinedTerm[];
  open: (world: World) => Promise<unknown>;
}>;
const STATES: readonly State[] = [
  {
    what: 'the summary of a saved import, above the paste area',
    terms: ['followedPlayer', 'remainingRefusals', 'coverage'],
    open: async ({ at }) => {
      render(at('saved'));
      const field = await screen.findByRole('textbox', { name: 'Pasted text' });
      const summary = screen.getByRole('region', { name: 'Summary' });
      expect(summary.compareDocumentPosition(field)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    },
  },
  {
    what: 'a preview that holds every outcome',
    terms: PREVIEW_TERMS,
    open: async (world) => checkText(world, world.previews.everyOutcome),
  },
  {
    what: 'a result refused whole',
    terms: [],
    open: async (world) => checkText(world, world.previews.refusedWhole),
  },
  { what: 'a preview out of date', terms: PREVIEW_TERMS, open: saveOutOfDate },
];

/** The accessible name of each button that opens a definition: that of a `GlossaryTerm` is the label of its term. */
const definitionButtons = (): readonly (string | null)[] =>
  screen
    .getAllByRole('button')
    .filter((each) => each.hasAttribute('popovertarget'))
    .map(({ textContent }) => textContent);

/** The ids that the document writes more than once. */
function repeatedIds(): readonly string[] {
  const written = new Set<string>();
  const repeated: string[] = [];
  for (const { id } of document.querySelectorAll('[id]')) {
    if (written.has(id)) {
      repeated.push(id);
    }
    written.add(id);
  }
  return repeated;
}

/** Unfolds every block, as the owner does to read it all. */
async function unfoldAll(user: UserEvent): Promise<void> {
  for (const summary of document.querySelectorAll('details:not([open]) > summary')) {
    await user.click(summary);
  }
}

/** Declines the one event of a preview, which then has to be updated. */
async function declineEvent(user: UserEvent): Promise<void> {
  await unfoldAll(user);
  await user.click(screen.getByRole('checkbox', { name: "Don't record — sensitive data" }));
}

/** Leaves the preview as it is, ready to be saved. */
async function changeNothing(): Promise<void> {
  await Promise.resolve();
}

describe('the whole import screen', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let request: RequestRow;
  let world: World;

  /** What the real check answers of a text, for a request that exists. */
  async function checkedOf(input: CheckInput): Promise<ShownPreview['checked']> {
    const checked = await check(db, input);
    if (checked.ok) {
      return checked;
    }
    if (checked.error.kind === 'request_not_found') {
      throw new Error('The request of the test is gone.');
    }
    return err(checked.error);
  }

  /** What the actions answer of a text: its preview, or the result refused whole. */
  async function shownOf(text: string, given: Partial<CheckDecisions> = {}): Promise<ShownPreview> {
    const input = { requestId: request.id, text, decisions: { ...NO_DECISION, ...given } };
    const shown = await shownPreview(db, { ...input, checked: await checkedOf(input) }, AT);
    if (!shown.ok) {
      throw new Error(`No preview: ${shown.error}`);
    }
    return shown.value;
  }

  /** The earlier import of the player, one event of which was refused, with its summary. */
  async function savedImport(): Promise<Readonly<{ importId: number; summary: ReactNode }>> {
    const imported = await insertRequest(db, { playerId: PLAYER });
    const { id: importId } = await insertImport(db, { request: imported });
    await db.insert(importEventOutcomes).values({
      importId,
      position: 2,
      outcome: 'refused',
      eventTypeAsRead: MEDIA_STORM,
      dateAsRead: NONEXISTENT_DAY,
      reason: 'public_date_nonexistent',
    });
    const summary = await importSummary(
      db,
      { requestId: imported.id, importId },
      { at: AT, timeZone: ZONE },
    );
    if (summary === null) {
      throw new Error('The import of the test has no summary.');
    }
    return {
      importId,
      summary: (
        <SavedSummary
          requestId={imported.id}
          summary={summary}
          timeZone={ZONE}
          acceptAction={vi.fn()}
        />
      ),
    };
  }

  /** The types, with one split into another, and the saved events of the player that a result resembles. */
  async function writeSavedEvents(originImportId: number): Promise<void> {
    await insertEventType(db, { id: FEUD, name: 'Public feud' });
    await db
      .update(eventTypes)
      .set({ status: 'withdrawn', withdrawalReasonKind: 'split_into' })
      .where(eq(eventTypes.id, DISPUTE));
    await insertEventType(db, {
      id: 'dispute-on-court',
      name: 'On court',
      splitFromTypeId: DISPUTE,
    });
    for (const [on, eventTypeId] of [
      [SAVED_STORM_DAY, MEDIA_STORM],
      [SAVED_FEUD_DAY, FEUD],
    ] as const) {
      await insertHistoricalEvent(db, {
        playerId: PLAYER,
        originImportId,
        overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
      });
    }
  }

  beforeEach(async () => {
    onTestFinished(installFakeClock(fixedClock(AT)));
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('Uint8Array', NODE_BYTES);
    const database = await createTestDatabase();
    onTestFinished(database.close);
    ({ db } = database);
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertPlayer(db, { source: 'p09' });
    const { importId, summary } = await savedImport();
    request = await insertRequest(db, {
      playerId: PLAYER,
      types: [MEDIA_STORM, DISPUTE].map((eventTypeId) => ({ eventTypeId, ...PERIOD })),
    });
    await writeSavedEvents(importId);
    const everyOutcome = resultText(request.reference, EVERY_OUTCOME);
    const actions = { check: vi.fn(), update: vi.fn(), save: vi.fn() };
    world = {
      previews: {
        everyOutcome: await shownOf(everyOutcome, { declined: [DECLINED_POSITION] }),
        savable: await shownOf(resultText(request.reference, [{ on: FREE_DAYS[0] }])),
        refusedWhole: await shownOf('Sorry, no result.'),
      },
      actions,
      user: userEvent.setup(),
      at: (address) => (
        <ImportComposition
          requestId={request.id}
          maxMegabytes={2}
          timeZone={ZONE}
          draftServer={draftServer}
          actions={actions}
          savedImportId={address === 'saved' ? importId : null}
          summary={address === 'saved' ? summary : null}
        />
      ),
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  it('reads the states below on a preview that holds every outcome', () => {
    expect(world.previews.everyOutcome.checked).toMatchObject({
      ok: true,
      value: {
        events: [
          { outcome: 'ignored' },
          { outcome: 'refused' },
          { outcome: 'awaiting_split_choice' },
          { outcome: 'duplicate_not_added' },
          { outcome: 'not_recorded_sensitive_data' },
          { outcome: 'added_with_warning', possibleDuplicates: [{ answer: null }] },
          { outcome: 'added' },
        ],
      },
    });
  });

  it.each(STATES)(
    '[IHM-15] [CL-IHM-26] [IHM-61] opens each definition once, writes no id twice and passes the WCAG 2.2 AA rules, with $what',
    async ({ terms, open }) => {
      await open(world);
      await unfoldAll(world.user);

      const labels = terms.map((term) => definition(term).label);
      expect(definitionButtons()).toHaveLength(labels.length);
      expect(definitionButtons()).toStrictEqual(expect.arrayContaining(labels));
      expect(repeatedIds()).toStrictEqual([]);
      await expect(axe.run(document.body, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    },
  );

  it('[IMP-03] [CL-IHM-18] gives the focus to each new preview, that of a check and that of a save out of date', async () => {
    const { previews, actions, user } = world;
    await checkText(world, previews.savable);
    await waitFor(() => {
      expect(preview()).toHaveFocus();
    });

    actions.save.mockResolvedValue({ kind: 'out_of_date', shown: previews.everyOutcome });
    await user.click(button('Save'));

    await screen.findByText('Changed elsewhere');
    await waitFor(() => {
      expect(preview()).toHaveFocus();
    });
  });

  it.each([
    {
      action: 'update',
      change: declineEvent,
      trigger: 'Update the preview',
      title: 'The preview was not updated',
    },
    {
      action: 'save',
      change: changeNothing,
      trigger: 'Save',
      title: 'The result was not saved',
    },
  ] as const)(
    '[IHM-29] [CL-IHM-18] gives the focus to the error summary of the form when the $action is refused, and keeps the preview',
    async ({ action, trigger, title, change }) => {
      const { previews, actions, user } = world;
      await checkText(world, previews.savable);
      actions[action].mockResolvedValue({ kind: 'refused', message: 'Answer the question.' });
      await change(user);

      await user.click(button(trigger));

      const errorSummary = await screen.findByRole('alert', { name: title });
      expect(errorSummary).toHaveTextContent('Answer the question.');
      await waitFor(() => {
        expect(errorSummary).toHaveFocus();
      });
      expect(preview()).toContainElement(errorSummary);
    },
  );
});
