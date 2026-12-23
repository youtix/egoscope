import { describe, expect, it } from 'vitest';

import { toEpochMs } from '@/lib/time';

import { provenanceItems } from './result-provenance';

import type { ResultProvenance } from '@/lib/detection';

// 9 November 2026, 12:00 and 14:15 UTC: 13:00 and 15:15 in Paris, 07:00 and 09:15 in New York.
const CLASSIFIED_AT = toEpochMs(Date.UTC(2026, 10, 9, 12, 0));
const CORRECTED_AT = toEpochMs(Date.UTC(2026, 10, 9, 14, 15));
const PARIS = 'Europe/Paris';
const MODEL = 'workersAi/@cf/invented-lab/model-small';

const MODEL_RESULT: ResultProvenance = {
  origin: 'model',
  userAction: null,
  classifiedAt: CLASSIFIED_AT,
  instructionsVersion: 'classification-v3',
  modelId: MODEL,
  attemptNumber: 2,
  playerCorrectedAt: null,
};
const OWNER_RESULT: ResultProvenance = {
  origin: 'user',
  userAction: 'added_player',
  classifiedAt: CLASSIFIED_AT,
  instructionsVersion: null,
  modelId: null,
  attemptNumber: null,
  playerCorrectedAt: null,
};

describe('provenanceItems', () => {
  it('[DET-53] gives the instant, the origin, the whole model and the instructions version of a model result', () => {
    expect(provenanceItems(MODEL_RESULT, PARIS)).toStrictEqual([
      { term: 'Classified at', details: 'Mon 9 Nov 2026, 13:00' },
      { term: 'Origin', details: 'Model' },
      { term: 'Provider and model', details: MODEL },
      { term: 'Instructions version', details: 'classification-v3' },
    ]);
  });

  it('[DET-53] [CL-DET-07] gives a result of the owner no model and no instructions version', () => {
    expect(provenanceItems(OWNER_RESULT, PARIS)).toStrictEqual([
      { term: 'Classified at', details: 'Mon 9 Nov 2026, 13:00' },
      { term: 'Origin', details: 'You' },
    ]);
  });

  it('[DET-47] [DET-53] says on a result that a player correction moved, with its date, that the owner corrected the player, its origin and provenance unchanged', () => {
    expect(
      provenanceItems({ ...MODEL_RESULT, playerCorrectedAt: CORRECTED_AT }, PARIS),
    ).toStrictEqual([
      { term: 'Classified at', details: 'Mon 9 Nov 2026, 13:00' },
      { term: 'Origin', details: 'Model' },
      { term: 'Provider and model', details: MODEL },
      { term: 'Instructions version', details: 'classification-v3' },
      { term: 'Player correction', details: 'You corrected the player on Mon 9 Nov 2026, 15:15.' },
    ]);
  });

  it('[IHM-14] writes the instants in the zone it is given', () => {
    expect(
      provenanceItems({ ...MODEL_RESULT, playerCorrectedAt: CORRECTED_AT }, 'America/New_York').map(
        ({ details }): unknown => details,
      ),
    ).toStrictEqual([
      'Mon 9 Nov 2026, 07:00',
      'Model',
      MODEL,
      'classification-v3',
      'You corrected the player on Mon 9 Nov 2026, 09:15.',
    ]);
  });
});
