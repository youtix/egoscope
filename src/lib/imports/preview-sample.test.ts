import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { drawSample, previewDigest, spotCheckOf, textDigest } from './preview-sample';

import type { SampledSource } from './preview-sample';

// The SHA-256 of "abc", from FIPS 180-2.
const ABC_DIGEST = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
// Ten events of two sources each, and the default draw of H-IMP-02.
const EVENTS = 10;
const SOURCES = 2;
const DRAWN = 3;
// The texts drawn from to see every source drawn at least once.
const TEXTS = 200;

const CANDIDATES: readonly SampledSource[] = Array.from({ length: EVENTS * SOURCES }, (_, at) => ({
  position: Math.floor(at / SOURCES) + 1,
  sourcePosition: (at % SOURCES) + 1,
}));

const byPositions = (left: SampledSource, right: SampledSource): number =>
  left.position === right.position
    ? left.sourcePosition - right.sourcePosition
    : left.position - right.position;
const keyOf = (source: SampledSource): string => JSON.stringify(source);
const KEYS = new Set(CANDIDATES.map((source) => keyOf(source)));

describe('the spot check of a preview', () => {
  it('[IMP-23] gives a pasted text the SHA-256 of its UTF-8 bytes, the same at each call', () => {
    expect(textDigest('abc')).toBe(ABC_DIGEST);
    expect(textDigest('abc')).toBe(textDigest('abc'));
    expect(textDigest('abd')).not.toBe(ABC_DIGEST);
  });

  it('[IMP-23] draws the configured number of sources among those of the events to add, the same for the same text, in their order', () => {
    fc.assert(
      fc.property(
        fc.string(),
        fc.integer({ min: 0, max: CANDIDATES.length + 2 }),
        (text, count) => {
          const digest = textDigest(text);
          const sample = drawSample(digest, CANDIDATES, count);
          expect(sample).toHaveLength(Math.min(count, CANDIDATES.length));
          expect(sample).toStrictEqual(sample.toSorted(byPositions));
          const keys = sample.map((source) => keyOf(source));
          expect(new Set(keys).size).toBe(sample.length);
          expect(keys.every((key) => KEYS.has(key))).toBe(true);
          expect(drawSample(digest, CANDIDATES, count)).toStrictEqual(sample);
        },
      ),
    );
  });

  it('[IMP-23] draws every source for some text, never the same ones whatever the text', () => {
    const drawn = new Set(
      Array.from({ length: TEXTS }, (_, at) =>
        drawSample(textDigest(`result ${String(at)}`), CANDIDATES, DRAWN),
      )
        .flat()
        .map((source) => keyOf(source)),
    );

    expect(drawn.size).toBe(CANDIDATES.length);
  });

  it('[IMP-23] counts the verdicts on drawn sources only, an inconsistent one marking its event once and recommending to correct', () => {
    const sample = drawSample(textDigest('abc'), CANDIDATES, CANDIDATES.length);
    const verdicts = [
      { position: 1, sourcePosition: 1, verdict: 'inconsistent' },
      { position: 1, sourcePosition: 2, verdict: 'inconsistent' },
      { position: 2, sourcePosition: 1, verdict: 'consistent' },
      { position: 3, sourcePosition: 1, verdict: 'inaccessible' },
      { position: 4, sourcePosition: 3, verdict: 'inconsistent' },
    ] as const;

    expect(spotCheckOf(sample, verdicts)).toStrictEqual({
      sample,
      verdicts: verdicts.slice(0, 4),
      inconsistentPositions: [1],
      recommendsCorrection: true,
    });
    expect(spotCheckOf(sample, verdicts.slice(2, 4))).toStrictEqual({
      sample,
      verdicts: verdicts.slice(2, 4),
      inconsistentPositions: [],
      recommendsCorrection: false,
    });
  });

  it('[IMP-23] [IMP-03] gives a preview a digest that changes with its text and with anything it says', () => {
    const content = { mode: 'addition', tally: { added: 2 } };
    const digest = previewDigest(ABC_DIGEST, content);

    expect(previewDigest(ABC_DIGEST, { ...content })).toBe(digest);
    expect(previewDigest(ABC_DIGEST, { ...content, mode: 'replacement' })).not.toBe(digest);
    expect(previewDigest(textDigest('abd'), content)).not.toBe(digest);
  });
});
