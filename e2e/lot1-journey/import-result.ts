// The import of the result that the research tool answered: pasted, found again after the owner
// left the app, checked, saved, and its summary, which leads to the page of the player.
import { expect } from '../fixtures/test';

import type { Locator, Page } from '@playwright/test';

const EVENT_TYPE = { id: 'media-storm', name: 'Media storm' };
// The period that the result covers, up to the day of the journey: as the format writes it, then
// as the owner reads it.
const COVERED_PERIOD = { start: '2023-10-24', end: '2026-11-08' };
const COVERED_AS_READ = 'Tue 24 Oct 2023 to Sun 8 Nov 2026';
const IMPORTED_ON = 'Sun 8 Nov 2026';

// The dates of the events, each on the day before a game of the player in the season 2024-25 of
// the invented league, and more than two days from the next, so that none is a duplicate. The
// tally, the counts and the sources of the whole journey come from this list.
const DATES = [
  { publicDate: '2024-10-24', day: 'Thu 24 Oct 2024' },
  { publicDate: '2024-10-27', day: 'Sun 27 Oct 2024' },
  { publicDate: '2024-10-30', day: 'Wed 30 Oct 2024' },
  { publicDate: '2024-11-02', day: 'Sat 2 Nov 2024' },
  { publicDate: '2024-11-05', day: 'Tue 5 Nov 2024' },
];

const REFERENCE = /^REQ-\d{4}-\d{4}$/u;
const SAVED_IMPORT = /\/backtests\/\d+\/import\?import=\d+$/u;

/** An event of the result: its day as the owner reads it, and its one source. */
export type ImportedEvent = Readonly<{
  publicDate: string;
  day: string;
  sourceTitle: string;
  sourceUrl: string;
}>;

/** What the import saved: the type it covers, over which period, on which day, and its events. */
export type ImportedResult = Readonly<{
  eventType: string;
  coveredPeriod: string;
  importedOn: string;
  events: readonly ImportedEvent[];
}>;

/** The player and the request that the result answers. */
type Asked = Readonly<{ player: Readonly<{ id: string; name: string }>; requestId: number }>;

const EVENTS: readonly ImportedEvent[] = DATES.map(({ publicDate, day }) => ({
  publicDate,
  day,
  sourceTitle: `The story of ${publicDate} fills the front pages`,
  sourceUrl: `https://www.national-sports.example/news/${publicDate}`,
}));

/** An event as the format 1.0 writes it, its source published the same day. */
const writtenEvent = ({ publicDate, sourceTitle, sourceUrl }: ImportedEvent): string => `{
      "event_type": "${EVENT_TYPE.id}",
      "public_date": "${publicDate}",
      "description": "Every national outlet covers the player after a dispute at practice.",
      "sources": [
        {
          "url": "${sourceUrl}",
          "outlet": "A national sports outlet (fictitious)",
          "title": "${sourceTitle}",
          "publication_date": "${publicDate}"
        }
      ],
      "context": { "injury_return": "no", "game_stakes": "normal" },
      "confidence": "high"
    }`;

/** The answer of a research AI: the result, fenced over several lines between two sentences. */
const researchAnswer = (reference: string, player: Asked['player']): string =>
  `Here is the result of the research for request ${reference}, as one JSON object.

\`\`\`json
{
  "format": "egoscope-backtest",
  "format_version": "1.0",
  "request_reference": "${reference}",
  "player": { "id": "${player.id}", "name": "${player.name}" },
  "covered_types": ["${EVENT_TYPE.id}"],
  "covered_period": { "start": "${COVERED_PERIOD.start}", "end": "${COVERED_PERIOD.end}" },
  "events": [
    ${EVENTS.map((event) => writtenEvent(event)).join(',\n    ')}
  ],
  "unverified_leads": [],
  "limitations": ["Subscriber-only articles were not consulted."]
}
\`\`\`

Tell me if you want me to search another period.`;

const pasteArea = (page: Page): Locator => page.getByRole('textbox', { name: 'Pasted text' });

/** Pastes `text`, leaves the app once it is kept, and comes back to it whole (IHM-41, IHM-42). */
async function pasteAndComeBack(page: Page, text: string): Promise<void> {
  const importPath = new URL(page.url()).pathname;
  await pasteArea(page).fill(text);
  await expect(page.getByText(/^Draft saved at /u)).toBeVisible();

  await page.goto('/');
  await expect(page).toHaveURL(importPath);
  await expect(pasteArea(page)).toHaveValue(text);
}

/** Checks the text, whose every event the preview adds, and saves it. */
async function checkAndSave(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Check', exact: true }).click();
  const preview = page.getByRole('region', { name: 'Result of the check' });
  await expect(preview).toBeFocused();
  await expect(preview).toContainText(`To add${String(EVENTS.length)}, of which 0 with a warning`);
  await expect(preview).toContainText('Refused0');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(SAVED_IMPORT);
}

/** Reads the summary of the saved import: its tally, its coverage and how far the statistics are (IHM-30). */
async function readSummary(page: Page): Promise<void> {
  const summary = page.getByRole('region', { name: 'Summary' });
  await expect(summary).toContainText(`Added${String(EVENTS.length)}, of which 0 with a warning`);
  await expect(summary).toContainText('Refused0');
  await expect(summary).toContainText(
    `${EVENT_TYPE.name}Covered by this import from ${COVERED_AS_READ}`,
  );
  await expect(summary.getByRole('heading', { name: 'Proposed supplements' })).toHaveCount(0);
  // Every season is read: the same number twice (STA-41).
  await expect(summary).toContainText(/Career fetch(\d+) of \1 seasons/u);
  await expect(pasteArea(page)).toHaveValue('');
}

/**
 * Pastes the result that `asked` awaits on the import screen that `page` shows, saves it, and
 * follows its summary to the page of the player.
 */
export async function importResult(
  page: Page,
  { player, requestId }: Asked,
): Promise<ImportedResult> {
  await expect(page.getByRole('heading', { level: 1, name: 'Import', exact: true })).toBeVisible();
  const request = page.getByRole('main').getByRole('link', { name: REFERENCE });
  await expect(request).toHaveAttribute('href', `/backtests/${String(requestId)}`);

  await pasteAndComeBack(page, researchAnswer(await request.innerText(), player));
  await checkAndSave(page);
  await readSummary(page);

  await page.getByRole('link', { name: 'Open the player page' }).click();
  await expect(page).toHaveURL(`/players/${player.id}`);
  return {
    eventType: EVENT_TYPE.name,
    coveredPeriod: COVERED_AS_READ,
    importedOn: IMPORTED_ON,
    events: EVENTS,
  };
}
