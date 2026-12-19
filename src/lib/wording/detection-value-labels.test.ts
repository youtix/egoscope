import { describe, expect, it } from 'vitest';

import { DETECTION_VALUE_LABELS } from './detection-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of news collection and event detection', () => {
  it('[DET-56] [DET-25] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(DETECTION_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual(['DismissalReason', 'ClassificationOrigin']);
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
});
