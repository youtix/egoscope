import { describe, expect, it } from 'vitest';

import { NOTIFICATION_VALUE_LABELS } from './notification-value-labels';
import { VALUE_LABELS, valueLabel } from './value-labels';

describe('the value labels of the notifications', () => {
  it('[TEL-15] [CL-TEL-21] are sets that VALUE_LABELS takes whole, so that valueLabel reads each of them', () => {
    const sets = Object.entries(NOTIFICATION_VALUE_LABELS);
    const taken = new Map<string, unknown>(Object.entries(VALUE_LABELS));

    expect(sets.map(([set]) => set)).toStrictEqual(['DerivationDropReason', 'ServiceRole']);
    expect(sets.filter(([set, values]) => taken.get(set) !== values)).toStrictEqual([]);
  });

  it('[TEL-15] [CL-TEL-21] writes the subject of a quota incident and the reason an event no longer applies as glossary section 4.1 labels them', () => {
    expect(valueLabel('ServiceRole', 'language_model')).toBe('Language model');
    expect(valueLabel('ServiceRole', 'trigger_service')).toBe('Task trigger');
    expect(valueLabel('DerivationDropReason', 'mapping_changed')).toBe(
      "the player's statistics mapping changed",
    );
  });
});
