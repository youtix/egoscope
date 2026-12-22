// The spot check of a preview (IMP-23) and the digests that tie a save to the preview it
// confirms: the draw comes from the pasted text itself, never from the clock or a random
// source, so that the check and the save of the same text draw the same sources.
import 'server-only';

import { createHash } from 'node:crypto';

import type { PreviewEvent } from './preview-events';
import type { EventSourceRow } from '@/lib/events';

/** A source of an event to add, by the event's and the source's 1-based positions (IMP-23). */
export type SampledSource = Readonly<{ position: number; sourcePosition: number }>;

/** The owner's verdict on a source he opened, the glossary's `SpotCheckVerdict` (IMP-23). */
export type SpotCheckVerdict = NonNullable<EventSourceRow['spotCheckVerdict']>;

/** A verdict on a drawn source (IMP-23). */
export type SourceVerdict = SampledSource & Readonly<{ verdict: SpotCheckVerdict }>;

/**
 * The spot check of a preview (IMP-23, H-IMP-09): the sources drawn, the owner's verdicts
 * on them, the events that a source judged inconsistent marks, and whether the preview
 * recommends correcting the result before saving it, which an inconsistent source does.
 */
export type SpotCheck = Readonly<{
  sample: readonly SampledSource[];
  verdicts: readonly SourceVerdict[];
  inconsistentPositions: readonly number[];
  recommendsCorrection: boolean;
}>;

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
// The hexadecimal digits of a rank, 48 bits, within the integers that a number holds exactly.
const RANK_DIGITS = 12;
const HEXADECIMAL = 16;

/** The order of sources by their event, then by their position in it. */
function byPositions(left: SampledSource, right: SampledSource): number {
  return left.position === right.position
    ? left.sourcePosition - right.sourcePosition
    : left.position - right.position;
}

/** The digest of a pasted text (IMP-23): the same text, the same digest, at the check and at the save. */
export function textDigest(text: string): string {
  return sha256(text);
}

/**
 * The sources that a spot check draws from (IMP-23): every source of every event to add,
 * by the position of its event in the result and its own among the event's sources.
 */
export function sourcesToCheck(events: readonly PreviewEvent[]): readonly SampledSource[] {
  return events.flatMap((event) =>
    'eventTypeId' in event
      ? event.event.sources.map(({ position }) => ({
          position: event.position,
          sourcePosition: position,
        }))
      : [],
  );
}

/**
 * Draws `count` sources among `candidates`, the sources of the events to add, or all of
 * them when there are fewer (IMP-23, H-IMP-02): each source is ranked by the digest of the
 * text's digest with its positions, and the first ranked are drawn, in the order of the
 * events and their sources. The same text and the same candidates give the same draw.
 */
export function drawSample(
  digest: string,
  candidates: readonly SampledSource[],
  count: number,
): readonly SampledSource[] {
  const rank = ({ position, sourcePosition }: SampledSource): number =>
    Number.parseInt(
      sha256(`${digest}:${String(position)}:${String(sourcePosition)}`).slice(0, RANK_DIGITS),
      HEXADECIMAL,
    );
  return candidates
    .map((candidate) => ({ candidate, key: rank(candidate) }))
    .toSorted((left, right) => left.key - right.key)
    .slice(0, count)
    .map(({ candidate }) => candidate)
    .toSorted(byPositions);
}

/**
 * The spot check of the drawn sources `sample` with the owner's `verdicts` (IMP-23): only
 * a verdict on a drawn source counts; a source judged inconsistent marks its event, once,
 * and makes the preview recommend correcting the result before saving it.
 */
export function spotCheckOf(
  sample: readonly SampledSource[],
  verdicts: readonly SourceVerdict[],
): SpotCheck {
  const isDrawn = (verdict: SourceVerdict): boolean =>
    sample.some(
      ({ position, sourcePosition }) =>
        position === verdict.position && sourcePosition === verdict.sourcePosition,
    );
  const counted = verdicts.filter((verdict) => isDrawn(verdict));
  const inconsistentPositions = [
    ...new Set(
      counted.filter(({ verdict }) => verdict === 'inconsistent').map(({ position }) => position),
    ),
  ];
  return {
    sample,
    verdicts: counted,
    inconsistentPositions,
    recommendsCorrection: inconsistentPositions.length > 0,
  };
}

/**
 * The digest of a preview (IMP-03, IMP-23): of the pasted text's digest with everything
 * the preview says, so that it changes whenever an outcome, a duplicate, a flag, the mode
 * or the request's state does. The save recomputes the preview and compares the digests.
 */
export function previewDigest(digest: string, content: unknown): string {
  return sha256(`${digest}\n${JSON.stringify(content)}`);
}
