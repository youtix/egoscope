import { describe, expect, it } from 'vitest';

import { DETECTION_VALUE_LABELS } from './detection-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of news collection and event detection', () => {
  it('[DET-56] [DET-25] [DET-54] [COL-48] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(DETECTION_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual([
      'DismissalReason',
      'ClassificationOrigin',
      'CollectionRunOrigin',
      'SourceReadOutcome',
      'SourceReadFailureReason',
      'NotRelevantReason',
      'PartRecognition',
      'FactOutcome',
      'EventMark',
      'Language',
    ]);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[DET-56] [CL-DET-07] labels each dismissal reason and each classification origin as glossary section 4.1 does', () => {
    expect(VALUE_LABELS.DismissalReason.map(([, label]) => label)).toStrictEqual([
      'Not an event',
      'Fits no validated type',
      'Old fact',
      'Non-public or unverifiable information',
      'Duplicate of a historical event',
      'Other',
    ]);
    expect(VALUE_LABELS.ClassificationOrigin.map(([, label]) => label)).toStrictEqual([
      'Model',
      'You',
    ]);
    expect([
      valueLabel('DismissalReason', 'old_fact'),
      valueLabel('ClassificationOrigin', 'user'),
    ]).toStrictEqual(['Old fact', 'You']);
  });

  it('[COL-48] [CL-COL-07] labels the origin of a collection run and the outcome of a source read', () => {
    expect(
      (['scheduled', 'on_demand'] as const).map((value) =>
        valueLabel('CollectionRunOrigin', value),
      ),
    ).toStrictEqual(['Scheduled', 'On demand']);
    expect(
      (['success', 'failure'] as const).map((value) => valueLabel('SourceReadOutcome', value)),
    ).toStrictEqual(['Succeeded', 'Failed']);
  });

  it('[COL-48] [CA-COL-25] writes the failure reason of a source read in plain words', () => {
    expect(
      (
        [
          'unreachable',
          'error_response',
          'requires_identification',
          'unreadable',
          'not_a_feed',
        ] as const
      ).map((value) => valueLabel('SourceReadFailureReason', value)),
    ).toStrictEqual([
      'The feed could not be reached',
      'The feed answered with an error',
      'The feed asks for an identification',
      "The feed's content could not be read",
      'The address no longer leads to a news feed',
    ]);
  });

  it('[DET-54] [CL-DET-12] labels each reason why an article is not relevant, in the glossary order', () => {
    expect(DETECTION_VALUE_LABELS.NotRelevantReason.map(([, label]) => label)).toStrictEqual([
      'No followed player',
      'No fact',
      'Below threshold',
      'Old fact',
      'Already reported by a backtest',
      'Type rejected or withdrawn',
      'Proposal rejected',
      'Detached by you',
      'Below the coverage threshold',
    ]);
    expect(valueLabel('NotRelevantReason', 'detached_by_user')).toBe('Detached by you');
  });

  it('[DET-54] labels who recognized a player and what became of a fact', () => {
    expect([
      valueLabel('PartRecognition', 'prefilter'),
      valueLabel('PartRecognition', 'owner'),
    ]).toStrictEqual(['Found by the prefilter', 'Added by you']);
    expect(
      (['attached', 'linked_to_proposal', 'not_relevant', 'superseded'] as const).map((value) =>
        valueLabel('FactOutcome', value),
      ),
    ).toStrictEqual(['Attached', 'Linked to a proposal', 'Not relevant', 'Superseded']);
  });

  it('[DET-32] [DET-33] [DET-58] [DET-21] labels each mark of a detected event as glossary section 4.1 does, the derived one included', () => {
    expect(VALUE_LABELS.EventMark).toStrictEqual([
      ['dating_to_verify', 'Dating to verify'],
      ['detected_after_tip_off', 'Detected after tip-off'],
      ['possible_historical_duplicate', 'Possible duplicate of a historical event'],
      ['description_to_review', 'Description to review'],
    ]);
    expect(valueLabel('EventMark', 'detected_after_tip_off')).toBe('Detected after tip-off');
  });

  it('[COL-05] [COL-17] labels the two languages of a press source as glossary section 4.1 does', () => {
    expect(VALUE_LABELS.Language).toStrictEqual([
      ['en', 'English'],
      ['fr', 'French'],
    ]);
    expect(valueLabel('Language', 'fr')).toBe('French');
  });
});
