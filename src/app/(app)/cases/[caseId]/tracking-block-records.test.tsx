import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { TrackingDecisions, TrackingResults } from './tracking-block-records';

import type { TrackedCase } from '@/lib/tracking';

const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const ZONE = 'Europe/Paris';

// Saturday 21 November 2026, 09:00 and Sunday 22 November, 10:30 Paris time.
const FIRST_AT = toEpochMs(Date.UTC(2026, 10, 21, 8));
const SECOND_AT = toEpochMs(Date.UTC(2026, 10, 22, 9, 30));

const RESULTS: TrackedCase['results'] = [
  { id: 7, trackedCaseId: 3, caseId: 5, kind: 'indicative', transmittedAt: FIRST_AT, content: {} },
  { id: 4, trackedCaseId: 3, caseId: 5, kind: 'final', transmittedAt: SECOND_AT, content: {} },
];

const decision = (
  id: number,
  overrides: Partial<TrackedCase['decisions'][number]>,
): TrackedCase['decisions'][number] => ({
  id,
  kind: 'case_excluded',
  effect: 'exit',
  playerEventId: null,
  decidedAt: FIRST_AT,
  replacedGameStartAt: null,
  isPostTipOff: true,
  ...overrides,
});

type Fact = readonly [string, string];

/** The facts of the block in their order: the label, and the text of the value. */
function factsOf(view: HTMLElement): readonly Fact[] {
  const values = within(view).queryAllByRole('definition');
  return within(view)
    .queryAllByRole('term')
    .map((term, index): Fact => [term.textContent, values[index]?.textContent ?? '']);
}

describe('the transmitted results of a tracked case', () => {
  it('[SUI-19] [SUI-20] shows each result with its date and its kind, in the order they were transmitted, never its content', () => {
    const { container } = render(<TrackingResults results={RESULTS} zone={ZONE} />);

    expect(screen.getByRole('region', { name: 'Transmitted results' })).toBeVisible();
    expect(factsOf(container)).toStrictEqual([
      ['Sat 21 Nov 2026, 09:00', 'Indicative'],
      ['Sun 22 Nov 2026, 10:30', 'Final'],
    ]);
  });

  it('[SUI-19] shows nothing for a case with no transmitted result', () => {
    const { container } = render(<TrackingResults results={[]} zone={ZONE} />);

    expect(container).toBeEmptyDOMElement();
  });
});

describe('the decisions of a tracked case after tip-off', () => {
  it('[SUI-17] [CL-SUI-10] [CL-SUI-19] shows the decisions after tip-off in the order they were recorded, with their kind and their effect, and none taken before', () => {
    const { container } = render(
      <TrackingDecisions
        decisions={[
          decision(9, { kind: 'type_corrected', effect: 'entry', decidedAt: SECOND_AT }),
          decision(10, { kind: 'event_dismissed', isPostTipOff: false }),
          decision(11, {
            kind: 'reference_date_corrected',
            effect: 'measured_game_change',
            decidedAt: FIRST_AT,
            replacedGameStartAt: FIRST_AT,
          }),
        ]}
        zone={ZONE}
      />,
    );

    expect(screen.getByRole('region', { name: 'Decisions after tip-off' })).toBeVisible();
    expect(factsOf(container)).toStrictEqual([
      ['Sun 22 Nov 2026, 10:30', 'Type correctedEntered the counts'],
      ['Sat 21 Nov 2026, 09:00', 'Reference date correctedMeasured game changed'],
    ]);
  });

  it('[SUI-17] writes the kind and the effect that the glossary gives each decision', () => {
    const { container } = render(
      <TrackingDecisions
        decisions={[
          decision(1, { kind: 'event_dismissed', effect: 'exit' }),
          decision(2, { kind: 'event_reinstated', effect: 'entry' }),
          decision(3, { kind: 'case_reinstated', effect: 'entry' }),
          decision(4, { kind: 'context_corrected', effect: 'exit' }),
          decision(5, { kind: 'player_corrected', effect: 'exit' }),
          decision(6, { kind: 'dating_mark_lifted', effect: 'entry' }),
        ]}
        zone={ZONE}
      />,
    );

    expect(factsOf(container).map(([, text]) => text)).toStrictEqual([
      'Event dismissedLeft the counts',
      'Event reinstatedEntered the counts',
      'Case reinstatedEntered the counts',
      'Context correctedLeft the counts',
      'Player correctedLeft the counts',
      'Dating mark liftedEntered the counts',
    ]);
  });

  it('[SUI-17] shows nothing when no decision was taken after tip-off', () => {
    const { container } = render(
      <TrackingDecisions decisions={[decision(1, { isPostTipOff: false })]} zone={ZONE} />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('[IHM-61] passes axe in each state', async () => {
    const { container } = render(
      <>
        <TrackingResults results={RESULTS} zone={ZONE} />
        <TrackingDecisions decisions={[decision(1, {})]} zone={ZONE} />
      </>,
    );

    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });
});
