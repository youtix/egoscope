// The content of a preview, driven through `check`, which hands it the answer of every step:
// the retained coverage, the parameters in force, the instant of the check, the owner's
// decisions and everything that the digest is made of.
import { eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase, eventCorrections, events } from '@/lib/db';
import {
  DATABASE_TEST_TIMEOUT_MS,
  insertEventType,
  insertHistoricalEvent,
  insertImport,
  insertPlayer,
  insertRequest,
  leaguePlayerId,
  MEDIA_STORM,
  setOwnerParam,
} from '@/lib/testing';
import { fixedClock, installFakeClock, toEpochMs } from '@/lib/time';

import { check } from './preview';
import { previewDigest, textDigest } from './preview-sample';

import type { CheckRefusal } from './preview';
import type { CheckDecisions, Preview } from './preview-content';
import type { Database } from '@/lib/db';
import type { Result } from '@/lib/result';

// The instant of every check, and the days before and after it.
const START = toEpochMs(Date.UTC(2026, 11, 1, 9));
const DAY_BEFORE_CHECK = '2026-11-30';
const DAY_AFTER_CHECK = '2026-12-02';
const PLAYER = leaguePlayerId('p04');
const DISPUTE = 'public-dispute';
const RUMOR = 'trade-rumor';
// A type that no request holds.
const CAMP = 'summer-camp';
// The period that the request asks and the results declare covered.
const PERIOD_START = '2020-10-01';
const PERIOD_END = '2021-06-30';
// The day of a result's event, with the days before and after it, inside the window of a
// correspondence, and a day far from them.
const EVENT_DAY = '2020-11-09';
const DAY_BEFORE = '2020-11-08';
const DAY_AFTER = '2020-11-10';
const FAR_DAY = '2021-03-01';
// Five days a week apart, beyond any correspondence window.
const DAYS = ['2020-11-02', EVENT_DAY, '2020-11-16', '2020-11-23', '2020-11-30'];
// The parameters set by the owner, each below its default: 3 sources, 200 characters, 2 MB.
const DRAWN = 2;
const MAX_TEXT = 80;
const MAX_MEGABYTES = 0.5;
const MAX_PASTED_BYTES = 500_000;
// The keys of format 1.0 that object literals cannot spell.
const FORMAT_VERSION = 'format_version';
const REQUEST_REFERENCE = 'request_reference';
const COVERED_TYPES = 'covered_types';
const COVERED_PERIOD = 'covered_period';
const EVENT_TYPE = 'event_type';
const PUBLIC_DATE = 'public_date';
const PUBLICATION_DATE = 'publication_date';
const INJURY_RETURN = 'injury_return';
const GAME_STAKES = 'game_stakes';
const UNVERIFIED_LEADS = 'unverified_leads';

const NO_DECISION: CheckDecisions = {
  mode: undefined,
  splitChoices: [],
  answers: [],
  declined: [],
  verdicts: [],
};

/** The preview of a check that gives one, or the test fails. */
function previewOf(checked: Result<Preview, CheckRefusal>): Preview {
  if (!checked.ok) {
    throw new Error(`The check refused the result: ${JSON.stringify(checked.error)}`);
  }
  return checked.value;
}

describe('the content of a preview', { timeout: DATABASE_TEST_TIMEOUT_MS }, () => {
  let db: Database;
  let requestId: number;
  let reference: string;
  let importId: number;

  beforeEach(async () => {
    const database = await createTestDatabase();
    db = database.db;
    const restoreClock = installFakeClock(fixedClock(START));
    await insertEventType(db);
    await insertEventType(db, { id: DISPUTE, name: 'Public dispute' });
    await insertEventType(db, { id: RUMOR, name: 'Trade rumor' });
    await insertPlayer(db, { source: 'p04' });
    const earlier = await insertRequest(db, {
      playerId: PLAYER,
      overrides: { status: 'imported', importedAt: new Date(START), createdOn: '2026-10-01' },
    });
    ({ id: importId } = await insertImport(db, { request: earlier }));
    ({ id: requestId, reference } = await insertRequest(db, {
      playerId: PLAYER,
      types: [
        { eventTypeId: MEDIA_STORM, startOn: PERIOD_START, endOn: PERIOD_END },
        { eventTypeId: DISPUTE, startOn: PERIOD_START, endOn: PERIOD_END },
      ],
    }));
    return async () => {
      restoreClock();
      await database.close();
    };
  }, DATABASE_TEST_TIMEOUT_MS);

  /** A media storm of a result, with one source published on its day by default. */
  type Fact = Readonly<{ on: string; sourceDays?: readonly string[]; host?: string }>;

  /** A research result of format 1.0 for the request, one media storm per fact, the media storm alone declared covered by default. */
  const resultText = (
    facts: readonly Fact[],
    {
      coveredTypes = [MEDIA_STORM],
      leads = [],
    }: Readonly<{ coveredTypes?: readonly string[]; leads?: readonly unknown[] }> = {},
  ): string =>
    JSON.stringify({
      format: 'egoscope-backtest',
      [FORMAT_VERSION]: '1.0',
      [REQUEST_REFERENCE]: reference,
      player: { id: PLAYER },
      [COVERED_TYPES]: coveredTypes,
      [COVERED_PERIOD]: { start: PERIOD_START, end: PERIOD_END },
      events: facts.map(({ on, sourceDays = [on], host = 'news.example.com' }) => ({
        [EVENT_TYPE]: MEDIA_STORM,
        [PUBLIC_DATE]: on,
        description: 'The press covers the player for two days.',
        sources: sourceDays.map((day) => ({
          url: `https://${host}/${on}/${day}`,
          outlet: 'Courtside Daily',
          title: 'A day of wide coverage',
          [PUBLICATION_DATE]: day,
        })),
        context: { [INJURY_RETURN]: 'no', [GAME_STAKES]: 'normal' },
        confidence: 'high',
      })),
      [UNVERIFIED_LEADS]: leads,
      limitations: [],
    });

  const checked = async (
    text: string,
    decisions: Partial<CheckDecisions> = {},
  ): Promise<Result<Preview, CheckRefusal>> =>
    check(db, { requestId, text, decisions: { ...NO_DECISION, ...decisions } });

  /** Saves a historical event of the player on `on`, of an earlier import, and gives its identifier. */
  async function saved(on: string, eventTypeId = MEDIA_STORM): Promise<number> {
    const { id } = await insertHistoricalEvent(db, {
      playerId: PLAYER,
      originImportId: importId,
      overrides: { eventTypeId, sheetEventTypeId: eventTypeId, referenceDateOn: on },
    });
    return id;
  }

  it('[IMP-28] [IMP-29] [CL-IMP-20] takes the mode and what a replacement deletes from the declared types alone, never from a requested type that the result leaves out', async () => {
    const dispute = await saved(FAR_DAY, DISPUTE);
    await db
      .insert(eventCorrections)
      .values({ playerEventId: dispute, field: 'description' as const });
    const text = resultText([{ on: EVENT_DAY }]);

    const first = previewOf(await checked(text, { mode: 'replacement' }));
    await saved(FAR_DAY);
    const replacing = previewOf(await checked(text, { mode: 'replacement' }));

    expect(first).toMatchObject({
      mode: 'first_import',
      offeredModes: ['first_import'],
      replacement: null,
    });
    expect(replacing).toMatchObject({
      mode: 'replacement',
      offeredModes: ['addition', 'replacement'],
      replacement: { deletedCount: 1, correctedCount: 0 },
    });
  });

  it.each([
    { standing: 'proposed', columns: { status: 'proposed' } },
    {
      standing: 'withdrawn',
      columns: {
        status: 'withdrawn',
        withdrawalReasonKind: 'entered',
        withdrawalReason: 'No longer followed.',
      },
    },
  ] as const)(
    '[IMP-10] warns of a declared type that the request never held, $standing in the taxonomy',
    async ({ columns }) => {
      await insertEventType(db, { id: CAMP, name: 'Summer camp', ...columns });

      const { resultWarnings } = previewOf(
        await checked(resultText([], { coveredTypes: [MEDIA_STORM, CAMP] })),
      );

      expect(resultWarnings).toStrictEqual([
        { kind: 'declared_type_not_requested', detail: [CAMP] },
      ]);
    },
  );

  it('[IMP-03] [CL-IMP-33] changes the digest when an event alone changes, the duplicate of one saved event becoming that of another', async () => {
    const before = await saved(DAY_BEFORE);
    const after = await saved(DAY_AFTER);
    const text = resultText([{ on: EVENT_DAY }]);
    const first = previewOf(await checked(text));
    await db.update(events).set({ referenceDateOn: FAR_DAY }).where(eq(events.id, before));

    const second = previewOf(await checked(text));

    expect(first.events).toMatchObject([
      { outcome: 'duplicate_not_added', of: { playerEventId: before } },
    ]);
    expect(second.events).toMatchObject([
      { outcome: 'duplicate_not_added', of: { playerEventId: after } },
    ]);
    expect({ ...second, events: [], digest: '' }).toStrictEqual({
      ...first,
      events: [],
      digest: '',
    });
    expect(second.digest).not.toBe(first.digest);
  });

  it('[IMP-03] [IMP-23] digests the pasted text with everything else that the preview says', async () => {
    const text = resultText([{ on: EVENT_DAY }, { on: FAR_DAY }]);

    const { digest, ...said } = previewOf(await checked(text));

    expect(said.textDigest).toBe(textDigest(text));
    expect(digest).toBe(previewDigest(textDigest(text), said));
  });

  it('[IMP-23] [IMP-02] [CL-IMP-27] [IMP-15] [CL-IMP-26] draws, bounds the text and caps the leads with the parameters in force', async () => {
    await setOwnerParam(db, 'imports.spotCheckSources', DRAWN);
    await setOwnerParam(db, 'events.maxDescriptionLength', MAX_TEXT);
    await setOwnerParam(db, 'imports.maxPastedTextMegabytes', MAX_MEGABYTES);
    const lead = (length: number): unknown => ({
      [EVENT_TYPE]: MEDIA_STORM,
      description: 'x'.repeat(length),
      reason: 'No dated article found.',
    });
    const text = resultText(
      DAYS.map((on) => ({ on })),
      { leads: [lead(MAX_TEXT), lead(MAX_TEXT + 1)] },
    );

    const { spotCheck, leadsAndLimitations } = previewOf(await checked(text));

    expect(spotCheck.sample).toHaveLength(DRAWN);
    expect(leadsAndLimitations).toStrictEqual({
      leadCounts: { [MEDIA_STORM]: 1 },
      limitations: [],
      warnings: [{ kind: 'lead_ignored', detail: 2, length: MAX_TEXT + 1, maxLength: MAX_TEXT }],
    });
    expect(await checked('x'.repeat(MAX_PASTED_BYTES))).toMatchObject({
      error: { errors: [{ kind: 'no_result_found' }] },
    });
    expect(await checked('x'.repeat(MAX_PASTED_BYTES + 1))).toMatchObject({
      error: { errors: [{ kind: 'text_too_large' }] },
    });
  });

  it('[IMP-14] [IMP-25] [CL-IMP-14] judges the sources at the instant of the check, and gives each its cleaned link beside the link as written', async () => {
    const sourceDays = [DAY_BEFORE_CHECK, DAY_AFTER_CHECK];

    const preview = previewOf(
      await checked(resultText([{ on: EVENT_DAY, sourceDays, host: 'News.Example.com' }])),
    );

    const path = `${EVENT_DAY}/${DAY_BEFORE_CHECK}`;
    expect(preview.events).toMatchObject([
      {
        outcome: 'added_with_warning',
        warnings: [{ kind: 'source_dropped', position: 2, cause: 'publication_date_in_future' }],
        event: {
          sources: [
            {
              position: 1,
              url: `https://News.Example.com/${path}`,
              cleanedUrl: `https://news.example.com/${path}`,
            },
          ],
        },
      },
    ]);
  });

  it('[IMP-25] waits for the answer on each possible duplicate of an event, and makes it the duplicate of the one that is the same fact', async () => {
    const dispute = await saved(EVENT_DAY, DISPUTE);
    const rumor = await saved(EVENT_DAY, RUMOR);
    const text = resultText([{ on: EVENT_DAY }]);
    const distinct = { position: 1, playerEventId: dispute, answer: 'distinct_facts' } as const;
    const same = { position: 1, playerEventId: rumor, answer: 'same_fact' } as const;

    const waiting = previewOf(await checked(text, { answers: [distinct] }));
    const settled = previewOf(await checked(text, { answers: [distinct, same] }));

    expect(waiting.events).toMatchObject([
      {
        outcome: 'added',
        possibleDuplicates: [
          { playerEventId: dispute, answer: 'distinct_facts' },
          { playerEventId: rumor, answer: null },
        ],
      },
    ]);
    expect(waiting.tally).toMatchObject({ added: 1, awaitingAnswers: 1 });
    expect(settled.events).toMatchObject([
      { outcome: 'duplicate_not_added', of: { playerEventId: rumor } },
    ]);
    expect(settled.tally).toMatchObject({ added: 0, duplicates: 1, awaitingAnswers: 0 });
  });
});
