import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { toIsoDate } from '@/lib/time';

import { QualityIndicators } from './quality-indicators';

import type { PeriodIndicators } from './queries';
import type { ModelIndicators } from '@/lib/detection';
import type { DatePeriod } from '@/lib/time';

// Two models, as their writers store a provider and a model identifier (A-8).
const ALPHA = 'Workers AI/@cf/invented/model-small';
const BETA = 'Groq/invented-model-large';

const ALPHA_ROW: ModelIndicators = {
  modelId: ALPHA,
  eventsDetected: 12,
  dismissals: [
    { reason: 'not_an_event', beforeTipOff: 3, afterTipOff: 1 },
    { reason: 'old_fact', beforeTipOff: 0, afterTipOff: 2 },
  ],
  corrections: 4,
  rescues: 5,
  proposalsSubmitted: 6,
};
const BETA_ROW: ModelIndicators = {
  modelId: BETA,
  eventsDetected: 7,
  dismissals: [],
  corrections: 0,
  rescues: 1,
  proposalsSubmitted: 2,
};
const OWN_ROW: ModelIndicators = {
  modelId: null,
  eventsDetected: 3,
  dismissals: [{ reason: 'other', beforeTipOff: 1, afterTipOff: 0 }],
  corrections: 1,
  rescues: 0,
  proposalsSubmitted: 0,
};

const INDICATORS: PeriodIndicators = {
  models: [ALPHA_ROW, BETA_ROW, OWN_ROW],
  bands: [
    { band: { from: 70, to: 79 }, events: 3, dismissed: 1, dismissalRate: 1 / 3 },
    { band: { from: 90, to: 100 }, events: 1, dismissed: 1, dismissalRate: 1 },
    { band: null, events: 21, dismissed: 15, dismissalRate: 15 / 21 },
  ],
};

const NO_DAY: DatePeriod = { from: null, to: null };
const CHOSEN_DAY = toIsoDate('2026-11-17');
const CHOSEN: DatePeriod = { from: CHOSEN_DAY, to: CHOSEN_DAY };

/** The label of a term: the words of its glossary term, without the definition it opens, or its text. */
function labelOf(term: HTMLElement): string {
  return term.firstElementChild?.textContent ?? term.textContent;
}

/** The facts of the block titled `title`, each as its term and its value. */
function factsOf(title: string): readonly (readonly [string, string])[] {
  const block = screen.getByRole('region', { name: title });
  const values = within(block).getAllByRole('definition');
  return within(block)
    .getAllByRole('term')
    .map((term, index) => [labelOf(term), values[index]?.textContent ?? '']);
}

/** The cells of each row of the table of the bands, its header row first. */
function bandRows(): readonly (readonly string[])[] {
  return within(screen.getByRole('table'))
    .getAllByRole('row')
    .map((row) => Array.from(row.children, (cell) => cell.textContent));
}

describe('QualityIndicators', () => {
  it('[DET-56] [IHM-56] says to choose both days of a period until they are chosen, and shows no indicator', () => {
    render(<QualityIndicators indicators={null} period={NO_DAY} />);

    expect(screen.getByRole('heading', { level: 2, name: 'Quality indicators' })).toBeVisible();
    expect(screen.getByRole('heading', { level: 3, name: 'No period chosen' })).toBeVisible();
    expect(
      screen.getByText(
        'Choose the first and the last day of a period to see the quality indicators of the detection.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it.each([
    {
      missing: 'the last day',
      chosen: 'the first',
      period: { from: CHOSEN_DAY, to: null },
      title: 'No last day chosen',
      reason:
        'Choose the last day of the period as well to see the quality indicators of the detection.',
    },
    {
      missing: 'the first day',
      chosen: 'the last',
      period: { from: null, to: CHOSEN_DAY },
      title: 'No first day chosen',
      reason:
        'Choose the first day of the period as well to see the quality indicators of the detection.',
    },
  ])(
    '[DET-56] [IHM-56] asks for $missing when $chosen alone is chosen',
    ({ period, title, reason }) => {
      render(<QualityIndicators indicators={null} period={period} />);

      expect(screen.getByRole('heading', { level: 3, name: title })).toBeVisible();
      expect(screen.getByText(reason)).toBeVisible();
      expect(screen.queryByText('No period chosen')).not.toBeInTheDocument();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
    },
  );

  it('[DET-56] [CA-DET-33] shows each model under its stored identifier, whole, with its events detected, dismissed by reason before and after tip-off, corrected, rescued and its proposals, the owner’s own classifications last', () => {
    render(<QualityIndicators indicators={INDICATORS} period={CHOSEN} />);

    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toStrictEqual([
      'Model Workers AI/@cf/invented/model-small',
      'Model Groq/invented-model-large',
      'Your own classifications',
      'Dismissal rate by confidence band',
    ]);
    expect(factsOf(`Model ${ALPHA}`)).toStrictEqual([
      ['Detected events', '12'],
      [
        'Dismissals',
        'Not an event: 3 before tip-off, 1 after tip-offOld fact: 0 before tip-off, 2 after tip-off',
      ],
      ['Corrected', '4'],
      ['Rescued', '5'],
      ['Proposals submitted', '6'],
    ]);
    expect(factsOf(`Model ${BETA}`)).toStrictEqual([
      ['Detected events', '7'],
      ['Dismissals', '0'],
      ['Corrected', '0'],
      ['Rescued', '1'],
      ['Proposals submitted', '2'],
    ]);
    expect(factsOf('Your own classifications')).toStrictEqual([
      ['Detected events', '3'],
      ['Dismissals', 'Other: 1 before tip-off, 0 after tip-off'],
      ['Corrected', '1'],
      ['Rescued', '0'],
      ['Proposals submitted', '0'],
    ]);
  });

  it('[IHM-15] opens the definitions of the detected events and of the dismissal from their first labels only', () => {
    render(<QualityIndicators indicators={INDICATORS} period={CHOSEN} />);

    expect(screen.getAllByRole('button', { name: 'Detected events' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Dismissals' })).toHaveLength(1);
  });

  it('[DET-25] [CL-DET-24] [CL-DET-07] shows the dismissal rate of each band holding an event with its counts, then the user-origin row, and labels the detection confidence the model’s self-assessment', () => {
    render(<QualityIndicators indicators={INDICATORS} period={CHOSEN} />);

    expect(bandRows()).toStrictEqual([
      ['Band', 'Origin', 'Dismissal rate'],
      ['70–79 points', 'Model', '33% dismissed: 1 of 3 events'],
      ['90–100 points', 'Model', '100% dismissed: 1 of 1 event'],
      ['No detection confidence', 'You', '71% dismissed: 15 of 21 events'],
    ]);
    expect(screen.getByRole('button', { name: 'Detection confidence' })).toBeVisible();
    expect(screen.getByText('Model self-assessment, not a probability.')).toBeVisible();
    expect(screen.queryByText(/Research confidence|Profile confidence/u)).not.toBeInTheDocument();
  });

  it('[DET-56] [DET-25] [IHM-56] says why a period without indicators and without bands shows none', () => {
    render(<QualityIndicators indicators={{ models: [], bands: [] }} period={CHOSEN} />);

    expect(screen.getByRole('heading', { level: 3, name: 'No indicator to show' })).toBeVisible();
    expect(
      screen.getByText(
        'Nothing was detected, dismissed, corrected, rescued or proposed in this period: choose another period.',
      ),
    ).toBeVisible();
    expect(screen.getByRole('heading', { level: 4, name: 'No band to show' })).toBeVisible();
    expect(
      screen.getByText(
        'No event was created in this period, so no band holds one: choose a longer period.',
      ),
    ).toBeVisible();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});
