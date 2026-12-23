import { describe, expect, it } from 'vitest';

import { firstLabels, termLabel } from './first-labels';

describe('firstLabels', () => {
  it('[IHM-15] [CL-IHM-26] says a term is plain from its second label on, each term apart, and starts afresh for each block', () => {
    const isPlain = firstLabels();

    expect([
      isPlain('verdict'),
      isPlain('verdict'),
      isPlain('case'),
      isPlain('verdict'),
      isPlain('case'),
    ]).toStrictEqual([false, true, false, true, true]);
    expect(firstLabels()('verdict')).toBe(false);
  });
});

describe('termLabel', () => {
  it('[IHM-15] [CL-IHM-26] writes a term in the glossary words or in the form given, plain once the tracker has seen it', () => {
    const isPlain = firstLabels();

    expect([
      termLabel('verdict', isPlain),
      termLabel('verdict', isPlain, 'Verdicts'),
      termLabel('profileConfidence', isPlain),
    ]).toStrictEqual([
      { text: 'Verdict', term: 'verdict', plain: false },
      { text: 'Verdicts', term: 'verdict', plain: true },
      { text: 'Profile confidence', term: 'profileConfidence', plain: false },
    ]);
  });
});
