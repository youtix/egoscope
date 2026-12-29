import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';

import { readResult } from '@/lib/ai-exchange';
import cutInsideEvent from '@data/fixtures/ai-exchange/research-result/recovery/cut-inside-event.json';
import wholeResult from '@data/fixtures/ai-exchange/research-result/recovery/result.json';

import { PreviewView } from './preview-view';

import type { PreviewViewProps } from './preview-view';
import type { Preview } from '@/lib/imports';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const TYPES = ['public-humiliation', 'media-storm'];
const READING = readResult(JSON.stringify(wholeResult), TYPES);
const CUT_READING = readResult(cutInsideEvent.pasted.join('\n'), TYPES);
const CORRECTION = 'Correction request for an Egoscope backtest result';

const PREVIEW = {
  request: {
    id: 7,
    reference: 'REQ-2026-0007',
    status: 'to_do',
    player: { id: '8b2e4f6a-1c3d-4a5b-9e7f-0a1b2c3d4e5f', displayName: 'Ansel Varga' },
  },
  cancellation: null,
  attachment: null,
  formatVersion: '1.0',
  mode: 'first_import',
  offeredModes: ['first_import'],
  coverage: { retainedPeriods: [], coverageGaps: [] },
  replacement: null,
  resultWarnings: [{ kind: 'version_normalized' }],
  events: [{ position: 1, outcome: 'ignored', reason: 'type_not_requested' }],
  tally: {
    added: 0,
    addedWithWarning: 0,
    flagged: 0,
    duplicates: 0,
    sourcesAttached: 0,
    ignored: 1,
    refused: 0,
    awaitingSplitChoice: 0,
    notRecorded: 0,
    awaitingAnswers: 0,
  },
  noNewEvent: false,
  distribution: [],
  spotCheck: { sample: [], verdicts: [], inconsistentPositions: [], recommendsCorrection: false },
  leadsAndLimitations: { leadCounts: {}, limitations: [], warnings: [] },
  recovery: undefined,
  confirmations: [],
  textDigest: 'text',
  digest: 'preview',
} satisfies Preview;
const PROPS: PreviewViewProps = {
  checked: { ok: true, value: PREVIEW },
  reading: READING,
  correctionText: undefined,
  maxSourceLeadDays: 1,
  timeZone: 'Europe/Paris',
  importPaths: { 9: '/backtests/9/import' },
};
// The preview of a cut result with two refused events, and its correction message.
const CUT: PreviewViewProps = {
  ...PROPS,
  checked: {
    ok: true,
    value: {
      ...PREVIEW,
      tally: { ...PREVIEW.tally, refused: 2 },
      recovery: CUT_READING.recovery,
    },
  },
  reading: CUT_READING,
  correctionText: CORRECTION,
};
// A result refused whole for another request, cut, with a warning.
const REFUSED: PreviewViewProps = {
  ...PROPS,
  checked: {
    ok: false,
    error: {
      kind: 'result_refused',
      errors: [{ kind: 'other_request', reference: 'REQ-2026-0009' }],
      resultWarnings: [{ kind: 'version_normalized' }],
      offer: { kind: 'open_request', requestId: 9, reference: 'REQ-2026-0009' },
      recovery: CUT_READING.recovery,
    },
  },
  reading: CUT_READING,
  correctionText: CORRECTION,
};

const RECOVERY_NOTICE =
  'The answer stops during event 2. 1 complete event can be recovered: the covered period then ends on Wed 13 Jan 2021, and the leads and limitations are lost. To get the rest instead, copy the correction message for the AI.';
const ADVICE =
  '2 events are refused: correct them first. Copy the correction message, send it to the AI, then paste its corrected result.';
const COPY = 'Copy the correction message';
const SUMMARY = 'Preview';
const WARNINGS = '1 warning on the whole result';
const WARNING =
  'The format version is written in another form and read as 1.0. Nothing to correct.';
const ERROR =
  'This result is for request REQ-2026-0009, not for this one. Open request REQ-2026-0009 to import it.';
const TOO_LARGE = 'The pasted text is 2.1 MB, over the 2 MB limit.';
const OPEN_REQUEST = 'Open request REQ-2026-0009';

/** Whether each text stands before the next one on the page. */
function areInOrder(texts: readonly string[]): boolean {
  const elements = texts.map((text) => screen.getByText(text));
  return elements.slice(1).every((element, index) => {
    const position = elements[index]?.compareDocumentPosition(element) ?? 0;
    return (position & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
  });
}

describe('the view of a checked result', () => {
  it('[IMP-22] [IHM-29] shows the summary first, then the warnings, folded', async () => {
    const user = userEvent.setup();
    render(<PreviewView {...PROPS} />);

    expect(screen.getByText('Player named in the result')).toBeVisible();
    expect(screen.getByText('Player A')).toBeVisible();
    expect(areInOrder([SUMMARY, WARNINGS])).toBe(true);
    expect(screen.getByText(WARNING)).not.toBeVisible();
    await user.click(screen.getByText(WARNINGS));
    expect(screen.getByText(WARNING)).toBeVisible();
  });

  it('[IMP-22] shows neither advice, nor correction message, nor block of warnings when there is none', () => {
    render(
      <PreviewView {...PROPS} checked={{ ok: true, value: { ...PREVIEW, resultWarnings: [] } }} />,
    );

    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: COPY })).not.toBeInTheDocument();
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
  });

  it('[IMP-05] [IMP-24] [CL-IMP-18] opens with the recovery notice, then the advice to correct first and the correction message', async () => {
    const user = userEvent.setup();
    render(<PreviewView {...CUT} />);

    expect(areInOrder([RECOVERY_NOTICE, ADVICE, COPY, SUMMARY, WARNINGS])).toBe(true);
    await user.click(screen.getByRole('button', { name: COPY }));
    expect(await navigator.clipboard.readText()).toBe(CORRECTION);
  });

  it('[IMP-22] [IHM-29] says why a result is refused whole: its errors, what to open instead, its warnings, then the correction message', () => {
    render(<PreviewView {...REFUSED} />);

    expect(screen.getByRole('heading', { name: 'This result cannot be imported' })).toBeVisible();
    expect(areInOrder([ERROR, OPEN_REQUEST, WARNINGS, COPY])).toBe(true);
    expect(screen.getByText(WARNING)).toBeVisible();
    expect(screen.queryByRole('heading', { name: SUMMARY })).not.toBeInTheDocument();
    expect(screen.queryByText(RECOVERY_NOTICE)).not.toBeInTheDocument();
  });

  it('[IHM-29] shows the error alone of a text too large, which nobody reads', () => {
    render(
      <PreviewView
        {...PROPS}
        checked={{
          ok: false,
          error: {
            kind: 'result_refused',
            errors: [{ kind: 'text_too_large', message: TOO_LARGE }],
            resultWarnings: [],
            offer: null,
            recovery: undefined,
          },
        }}
        reading={null}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      `${TOO_LARGE} Paste the AI's answer alone.`,
    );
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('[IHM-61] takes the tab key from the copy button to the folded warnings', async () => {
    const user = userEvent.setup();
    render(<PreviewView {...CUT} />);

    await user.tab();
    expect(screen.getByRole('button', { name: COPY })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Show all' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Player' })).toHaveFocus();
    await user.tab();
    expect(screen.getByText(WARNINGS)).toHaveFocus();
  });

  it.each([
    { name: 'a preview with a recovery and refused events', props: CUT },
    { name: 'a result refused whole', props: REFUSED },
  ])('[IHM-61] passes the WCAG 2.2 AA rules on $name', async ({ props }) => {
    const { container } = render(<PreviewView {...props} />);

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('stops on a preview without the reading of its result, a bug of the caller', () => {
    vi.spyOn(console, 'error').mockReturnValue();

    expect(() => render(<PreviewView {...PROPS} reading={null} />)).toThrow(
      'A preview comes with the reading of its result.',
    );
  });
});
