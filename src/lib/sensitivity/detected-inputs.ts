// A detected event as the calculation reads it (Lot 2: SEN-45, SEN-48, CL-SEN-02,
// CL-SEN-05, CL-DET-15): dated by the reference instant that DET-30 records, used as it
// is, with its "dating to verify" mark and the instant of its dismissal. The engine
// counts, measures apart or keeps its case; nothing here filters or rewrites a dismissed
// event. Internal to the module: `inputs.ts` gives it each detected event of the player.
import { gameDay } from '@/lib/time';

import type { DetectedEvent } from '@/lib/events';
import type { AttachmentEvent, EvaluationEvent } from '@/lib/stats-engine';

/** A detected event as the engine reads it, with its own case and the origin of a new one, always tracked (SUI-01). */
type LoadedDetectedEvent = Readonly<{
  event: EvaluationEvent;
  caseId: number | null;
  origin: 'tracked';
}>;

/** Whether the event carries the mark "dating to verify", set and not lifted (SEN-45, DET-32, CL-DET-06). */
const isDatingToVerify = ({ marks }: DetectedEvent): boolean =>
  marks.some(({ mark, status }) => mark === 'dating_to_verify' && status === 'set');

/**
 * Where the attachment of a detected event starts (CL-SEN-02, CL-SEN-04): from its
 * reference instant, a known instant never shifted to the end of a day; for a type known in
 * advance, from the US Eastern date of that instant. It carries no source of its own, so
 * no precedence decides (IMP-18).
 */
function attachmentOf(event: DetectedEvent, isKnownInAdvance: boolean): AttachmentEvent {
  const { at } = event.referenceDate;
  return isKnownInAdvance
    ? { kind: 'known_in_advance', eventOn: gameDay(at), sources: null }
    : {
        kind: 'reference_instant',
        referenceInstantAt: at,
        referenceInstantOrigin: 'known_instant',
        sources: null,
      };
}

/**
 * The detected event `event` as evaluatePlayer reads it (SEN-01, SEN-02, SEN-13, SEN-14,
 * SEN-45, SEN-48, CL-SEN-02, CL-SEN-04, CL-SEN-05, CL-DET-15, SUI-01): attached from the
 * reference instant DET-30 records, or from its US Eastern date for a type known in advance;
 * its case state with the US Eastern date of that instant and the instant of its latest
 * dismissal, null while it is not dismissed, a reinstated event included; "dating to
 * verify" while that mark is set; its context indications and no research confidence; its
 * own case, and a new one tracked.
 */
export function detectedOf(event: DetectedEvent, isKnownInAdvance: boolean): LoadedDetectedEvent {
  const { injuryReturn, gameStakes } = event.context;
  return {
    event: {
      eventId: event.playerEventId,
      eventTypeId: event.eventTypeId,
      attachmentEvent: attachmentOf(event, isKnownInAdvance),
      stateEvent: {
        origin: 'detected',
        referenceDayOn: gameDay(event.referenceDate.at),
        dismissedAt: event.dismissal === null ? null : event.dismissal.at,
      },
      isDatingToVerify: isDatingToVerify(event),
      contextIndications: { injuryReturn: injuryReturn.value, gameStakes: gameStakes.value },
      researchConfidence: null,
    },
    caseId: event.caseId,
    origin: 'tracked',
  };
}
