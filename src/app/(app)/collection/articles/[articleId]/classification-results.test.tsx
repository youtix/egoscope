import { render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { ClassificationResults } from './classification-results';

import type { FateFact, FateResult, RecognizedPlayer } from '@/lib/detection';

// The WCAG 2.2 A and AA rules, as the end-to-end watch runs them (CL-IHM-08).
const WCAG_22_AA = { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] };
const PARIS = 'Europe/Paris';
const GUARD = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';
const FORWARD = '9b7a1c3d-2e4f-4a6b-8c5d-0e1f2a3b4c5d';
const PLAYERS: readonly RecognizedPlayer[] = [
  {
    playerId: GUARD,
    displayName: 'Corvin Ashdale',
    recognizedBy: 'prefilter',
    notRelevantReason: null,
  },
  {
    playerId: FORWARD,
    displayName: 'Dorian Wexley',
    recognizedBy: 'owner',
    notRelevantReason: null,
  },
];
const TYPE_NAMES = new Map([['media-storm', 'Media storm']]);
const AT = (hour: number) => toEpochMs(Date.UTC(2026, 10, 9, hour, 0));

const BELOW: FateFact = {
  kind: 'validated_type',
  eventTypeId: 'media-storm',
  detectionConfidence: 40,
  justification: 'The article reports the coverage of the record night.',
  outcome: 'not_relevant',
  notRelevantReason: 'below_threshold',
  attachedEventId: null,
};
const ATTACHED: FateFact = {
  kind: 'validated_type',
  eventTypeId: 'media-storm',
  detectionConfidence: 88,
  justification: null,
  outcome: 'attached',
  notRelevantReason: null,
  attachedEventId: 31,
};
const FIRST: FateResult = {
  resultId: 5,
  playerId: GUARD,
  origin: 'model',
  userAction: null,
  classifiedAt: AT(12),
  instructionsVersion: 'classification-v1',
  modelId: 'workersAi/@cf/invented-lab/model-small',
  attemptNumber: 1,
  playerCorrectedAt: null,
  facts: [BELOW],
};
const SECOND: FateResult = {
  ...FIRST,
  resultId: 9,
  classifiedAt: AT(13),
  modelId: 'groq/invented-model-large',
  attemptNumber: 2,
  playerCorrectedAt: AT(14),
  facts: [ATTACHED],
};
const OWNERS: FateResult = {
  resultId: 12,
  playerId: FORWARD,
  origin: 'user',
  userAction: 'added_player',
  classifiedAt: AT(15),
  instructionsVersion: null,
  modelId: null,
  attemptNumber: null,
  playerCorrectedAt: null,
  facts: [
    {
      kind: 'validated_type',
      eventTypeId: null,
      detectionConfidence: null,
      justification: null,
      outcome: 'superseded',
      notRelevantReason: null,
      attachedEventId: null,
    },
  ],
};

type Fact = readonly [string | null, string | null];

/** Every term of the screen with its value, in order. */
function shownFacts(): readonly Fact[] {
  const values = screen.getAllByRole('definition');
  return screen
    .getAllByRole('term')
    .map((term, index): Fact => [
      term.firstChild?.textContent ?? null,
      values[index]?.textContent ?? null,
    ]);
}

/** Renders the results with the players and type names of the tests. */
function renderResults(results: readonly FateResult[], typeNames = TYPE_NAMES) {
  return render(
    <ClassificationResults
      processingStatus="attached"
      results={results}
      players={PLAYERS}
      typeNames={typeNames}
      zone={PARIS}
    />,
  );
}

/** A model result without a fact, classified at `hour` of 9 November 2026 (UTC). */
function resultAt(
  at: Readonly<{ resultId: number; hour: number; playerId: string; modelId: string }>,
): FateResult {
  return {
    ...FIRST,
    resultId: at.resultId,
    playerId: at.playerId,
    classifiedAt: AT(at.hour),
    modelId: at.modelId,
    facts: [],
  };
}

describe('ClassificationResults', () => {
  it('[DET-54] shows every result in the order given, each titled with its number and its player', async () => {
    const { container } = renderResults([FIRST, SECOND, OWNERS]);

    expect(screen.getByRole('heading', { level: 2, name: 'Classification results' })).toBeVisible();
    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toStrictEqual([
      'Result 1: Corvin Ashdale',
      'Result 2: Corvin Ashdale',
      'Result 3: Dorian Wexley',
    ]);
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[DET-53] shows the origin, the whole provider and model and the instructions version of a model result, and its fact below the threshold with its type, confidence, justification and reason', () => {
    renderResults([FIRST]);

    expect(shownFacts()).toStrictEqual([
      ['Classified at', 'Mon 9 Nov 2026, 13:00'],
      ['Origin', 'Model'],
      ['Provider and model', 'workersAi/@cf/invented-lab/model-small'],
      ['Instructions version', 'classification-v1'],
      ['Event type', 'Media storm'],
      ['Detection confidence', '40'],
      ['Justification', 'The article reports the coverage of the record night.'],
      ['Outcome', 'Not relevant'],
      ['Reason', 'Below threshold'],
    ]);
  });

  it('[DET-47] [DET-53] says on a result that a player correction moved that the owner corrected the player, and links the event that its attached fact names', () => {
    renderResults([SECOND]);

    expect(shownFacts()).toStrictEqual([
      ['Classified at', 'Mon 9 Nov 2026, 14:00'],
      ['Origin', 'Model'],
      ['Provider and model', 'groq/invented-model-large'],
      ['Instructions version', 'classification-v1'],
      ['Player correction', 'You corrected the player on Mon 9 Nov 2026, 15:00.'],
      ['Event type', 'Media storm'],
      ['Detection confidence', '88'],
      ['Outcome', 'Attached'],
      ['Attached event', 'Open event 31'],
    ]);
    expect(screen.getByRole('link', { name: 'Open event 31' })).toHaveAttribute(
      'href',
      '/events/31',
    );
  });

  it('[CL-DET-07] [DET-53] shows a result of the owner as given by "You", with no model, no instructions version and no confidence, and its superseded fact', () => {
    renderResults([OWNERS]);

    expect(shownFacts()).toStrictEqual([
      ['Classified at', 'Mon 9 Nov 2026, 16:00'],
      ['Origin', 'You'],
      ['Outcome', 'Superseded'],
    ]);
  });

  it('[IHM-15] opens the definition of the detection confidence on its first label of the screen only, and writes the later ones as text', () => {
    renderResults([FIRST, SECOND, OWNERS]);

    const labels = screen.getAllByText('Detection confidence');
    expect(labels).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Detection confidence' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Detection confidence' })).toContainElement(
      labels[0] ?? null,
    );
  });

  it('[IHM-15] keeps the definition on the first confidence when the first results hold none', () => {
    renderResults([OWNERS, SECOND, FIRST]);

    const labels = screen.getAllByText('Detection confidence');
    expect(labels).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Detection confidence' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Detection confidence' })).toContainElement(
      labels[0] ?? null,
    );
  });

  it('[IHM-15] opens the definition of the event type on its first label of the screen only, and writes the later ones as text', () => {
    renderResults([FIRST, SECOND, OWNERS]);

    const labels = screen.getAllByText('Event type');
    expect(labels).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Event type' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Event type' })).toContainElement(labels[0] ?? null);
    expect(
      screen.getByText('A category of events, defined by a type sheet you validated.'),
    ).toBeInTheDocument();
  });

  it('[IHM-15] keeps the definition on the first event type when the first results hold none', () => {
    renderResults([OWNERS, SECOND, FIRST]);

    const labels = screen.getAllByText('Event type');
    expect(labels).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Event type' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Event type' })).toContainElement(labels[0] ?? null);
  });

  it('[DET-54] writes the identifier of a type that the database does not name, and a player that the article does not list', () => {
    renderResults([{ ...FIRST, playerId: 'unknown-player' }], new Map());

    expect(screen.getByRole('heading', { level: 3 })).toHaveTextContent('Result 1: unknown-player');
    expect(shownFacts()[4]).toStrictEqual(['Event type', 'media-storm']);
  });

  it('[DET-54] [IHM-56] says that a result holds no fact', async () => {
    const { container } = renderResults([{ ...FIRST, facts: [] }]);

    expect(screen.getByText('This result holds no fact.')).toBeVisible();
    expect(screen.queryByRole('heading', { level: 4 })).not.toBeInTheDocument();
    await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
  });

  it('[DET-54] lists the facts of a result in the order given under their heading', () => {
    renderResults([{ ...FIRST, facts: [BELOW, ATTACHED] }]);

    expect(screen.getByRole('heading', { level: 4, name: 'Facts' })).toBeVisible();
    expect(
      screen
        .getAllByRole('listitem')
        .map((fact) => within(fact).getByText(/^(Not relevant|Attached)$/u).textContent),
    ).toStrictEqual(['Not relevant', 'Attached']);
  });

  it('[DET-54] keeps the order of the read, which no sort of the identifiers, the names or the instants reproduces', () => {
    renderResults([
      resultAt({ resultId: 9, hour: 12, playerId: FORWARD, modelId: 'groq/invented-model-a' }),
      resultAt({ resultId: 5, hour: 13, playerId: GUARD, modelId: 'groq/invented-model-b' }),
      resultAt({ resultId: 7, hour: 13, playerId: GUARD, modelId: 'groq/invented-model-c' }),
      resultAt({ resultId: 3, hour: 15, playerId: FORWARD, modelId: 'groq/invented-model-d' }),
    ]);

    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toStrictEqual([
      'Result 1: Dorian Wexley',
      'Result 2: Corvin Ashdale',
      'Result 3: Corvin Ashdale',
      'Result 4: Dorian Wexley',
    ]);
    expect(
      shownFacts()
        .filter(([term]) => term === 'Provider and model' || term === 'Classified at')
        .map(([, value]) => value),
    ).toStrictEqual([
      'Mon 9 Nov 2026, 13:00',
      'groq/invented-model-a',
      'Mon 9 Nov 2026, 14:00',
      'groq/invented-model-b',
      'Mon 9 Nov 2026, 14:00',
      'groq/invented-model-c',
      'Mon 9 Nov 2026, 16:00',
      'groq/invented-model-d',
    ]);
  });

  it.each([
    {
      article: 'an article to analyze',
      processingStatus: 'to_analyze',
      players: PLAYERS,
      reason:
        'The classification has not run on this article yet. Its results appear here once it has.',
    },
    {
      article: 'an article that awaits its classification',
      processingStatus: 'awaiting_classification',
      players: PLAYERS,
      reason:
        'The classification is waiting for this article. Its results appear here once it has run.',
    },
    {
      article: 'a not relevant article that has no part',
      processingStatus: 'not_relevant',
      players: [],
      reason:
        'The prefilter found no followed player in this article, so the classification never ran on it.',
    },
    {
      article: 'a not relevant article whose parts were closed',
      processingStatus: 'not_relevant',
      players: PLAYERS,
      reason:
        'Every part of this article was closed before the classification ran on it, for the reason written with its player.',
    },
    {
      article: 'an attached article',
      processingStatus: 'attached',
      players: PLAYERS,
      reason: 'No classification result is stored for this article.',
    },
  ] as const)(
    '[DET-54] [IHM-56] [CL-DET-01] [CL-DET-23] says why $article has no classification result',
    async ({ processingStatus, players, reason }) => {
      const { container } = render(
        <ClassificationResults
          processingStatus={processingStatus}
          results={[]}
          players={players}
          typeNames={TYPE_NAMES}
          zone={PARIS}
        />,
      );

      expect(screen.getByRole('heading', { name: 'No classification result' })).toBeVisible();
      expect(screen.getByText(reason)).toBeVisible();
      expect(screen.queryByRole('heading', { level: 3 })).not.toBeInTheDocument();
      await expect(axe.run(container, WCAG_22_AA)).resolves.toHaveProperty('violations', []);
    },
  );
});
