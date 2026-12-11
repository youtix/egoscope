import { Card } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import type { AlertSheetDetail, SheetEventBlock, SheetSection } from '@/lib/alerts';
import type { ReactNode } from 'react';

/** A caveat of the sheet, as `get` of `@/lib/alerts` reads it (ALE-16). */
type SheetCaveat = AlertSheetDetail['caveats'][number];

/** A section as the caveats name it: its type, its frozen profile, and its events. */
export type CaveatSection = Pick<SheetSection, 'eventTypeId' | 'eventTypeName' | 'profile'> &
  Readonly<{ events: readonly Pick<SheetEventBlock, 'eventId' | 'description'>[] }>;

type SheetCaveatsProps = Readonly<{
  caveats: readonly SheetCaveat[];
  sections: readonly CaveatSection[];
}>;

// The caveats about the game, the events or the sheet rather than a profile.
const CONTEXT_KINDS = [
  'known_context',
  'several_events',
  'confidence_near_threshold',
  'dating_to_verify',
  'late_sheet',
] as const satisfies readonly SheetCaveat['kind'][];

type ContextCaveatKind = (typeof CONTEXT_KINDS)[number];

const isContextKind = (kind: SheetCaveat['kind']): kind is ContextCaveatKind =>
  CONTEXT_KINDS.some((contextKind) => contextKind === kind);

/** The plain sentence of a caveat about the game, the events or the sheet (ALE-16, ADR 0016). */
function contextSentence(kind: ContextCaveatKind): string {
  switch (kind) {
    case 'known_context': {
      return sentence('alerts.knownContextCaveat');
    }
    case 'several_events': {
      return sentence('alerts.severalEventsCaveat');
    }
    case 'confidence_near_threshold': {
      return sentence('alerts.confidenceNearThresholdCaveat');
    }
    case 'dating_to_verify': {
      return sentence('alerts.datingToVerifyCaveat');
    }
    case 'late_sheet': {
      return sentence('alerts.lateSheetCaveat');
    }
  }
}

/**
 * The form of the direction caveat, which follows the frozen verdict of its section: an
 * opposite effect for a profile with a direction, increase and decrease alike; either way
 * for an inconclusive profile and for one not yet computed (CL-ALE-03, ALE-10, H-04).
 */
function directionSentence(section: CaveatSection | undefined): string {
  const level = section?.profile?.verdictLevel ?? 'inconclusive';
  return level === 'inconclusive'
    ? sentence('alerts.effectEitherWay')
    : sentence('alerts.oppositeEffectPossible');
}

/** The plain sentence of a caveat, those about a profile here (ALE-16, ADR 0016). */
function caveatSentence(kind: SheetCaveat['kind'], section: CaveatSection | undefined): string {
  if (isContextKind(kind)) {
    return contextSentence(kind);
  }
  switch (kind) {
    case 'small_sample': {
      return sentence('alerts.smallSampleCaveat');
    }
    case 'effect_direction': {
      return directionSentence(section);
    }
    case 'incomplete_or_earlier_version': {
      return sentence('alerts.incompleteOrEarlierVersionCaveat');
    }
    case 'type_not_covered': {
      return sentence('alerts.typeNotCoveredCaveat');
    }
    case 'confounder_not_separable': {
      return sentence('alerts.confounderNotSeparableCaveat');
    }
  }
}

/** One caveat: its name, the type or the event it names, its sentence, and the context it lists (ALE-16). */
function CaveatItem({
  caveat,
  sections,
}: Readonly<{ caveat: SheetCaveat; sections: readonly CaveatSection[] }>): ReactNode {
  const { kind, knownContextReasons } = caveat;
  const section = sections.find(({ eventTypeId }) => eventTypeId === caveat.eventTypeId);
  const event = sections
    .flatMap(({ events }) => events)
    .find(({ eventId }) => eventId === caveat.playerEventId);
  const subject = section?.eventTypeName ?? event?.description;
  const text = caveatSentence(kind, section);
  return (
    <li className="flex flex-col gap-1">
      <p className="font-semibold">{valueLabel('CaveatKind', kind)}</p>
      {subject !== undefined && <p className="text-sm text-ink-muted">{subject}</p>}
      <p className="first-letter:uppercase">{text}</p>
      {knownContextReasons !== null && (
        <ul className="list-disc pl-5">
          {knownContextReasons.map((reason) => (
            <li key={reason}>{valueLabel('KnownContextReason', reason)}</li>
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * The caveats block of an alert sheet: every caveat that applies, never one hidden, each
 * by its name and in a plain sentence, the direction caveat in the form of its section's
 * verdict (ALE-16, CL-ALE-03, ADR 0016). None while the sheet has no caveat.
 */
export function SheetCaveats({ caveats, sections }: SheetCaveatsProps): ReactNode {
  return caveats.length === 0 ? null : (
    <Card title={sentence('alerts.caveats')}>
      <ul className="flex flex-col gap-3">
        {caveats.map((caveat) => (
          <CaveatItem key={caveat.id} caveat={caveat} sections={sections} />
        ))}
      </ul>
    </Card>
  );
}
