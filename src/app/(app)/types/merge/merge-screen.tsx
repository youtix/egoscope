import { paths } from '@/lib/navigation';
import { checklistFor, coverageThresholdBounds } from '@/lib/taxonomy';
import { Card, EmptyState, GlossaryTerm, PageHeader, TextLink } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { chooseTypes } from './actions';
import { ChoiceForm } from './choice-form';
import { MergeForm } from './merge-form';
import { MergeKept } from './merge-kept';
import { saveMerge } from './save-actions';

import type { ChosenTypes, MergeScreenState } from './merge-choice';
import type { TypeToMerge } from './schema';
import type { TypeDetail } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

/** The first step, as the address gives it. */
type ChooseState = Extract<MergeScreenState, { kind: 'choose' }>;

/** The link of one chosen type to its sheet, by its name. */
function TypeLink({ id, name }: Readonly<{ id: string; name: string }>): ReactNode {
  return <TextLink href={paths.typeSheet(id)} label={name} />;
}

/**
 * The chosen types (TAX-27): the surviving type, then the absorbed types, each by its name,
 * a link to its sheet, and the link that goes back to the first step with nothing ticked.
 * It shows nothing that a save would make false: no state, no version, no count.
 */
function ChosenCard({ chosen }: Readonly<{ chosen: ChosenTypes }>): ReactNode {
  return (
    <Card
      title={<GlossaryTerm term="eventType" label={sentence('taxonomy.mergeChosenTypes')} />}
      actions={
        <TextLink href={paths.mergeTypes()} label={sentence('taxonomy.mergeChangeChoice')} />
      }
    >
      <div className="flex flex-col gap-1">
        <p className="font-medium">{sentence('taxonomy.mergeSurvivorLegend')}</p>
        <TypeLink id={chosen.survivor.id} name={chosen.survivor.sheet.name} />
      </div>
      <div className="flex flex-col gap-1">
        <p className="font-medium">{sentence('taxonomy.mergeAbsorbedTypes')}</p>
        <ul className="flex flex-col gap-1">
          {chosen.absorbed.map((type) => (
            <li key={type.id}>
              <TypeLink id={type.id} name={type.sheet.name} />
            </li>
          ))}
        </ul>
      </div>
    </Card>
  );
}

/**
 * What tells the first step of one address from that of another (TAX-27): the types it ticks,
 * the surviving type and the reason. The router keeps one instance of the page whatever its
 * search parameters, and the form reads these three only when it mounts: a new key gives it
 * those of the new address, and the same key keeps what the owner ticked.
 */
function choiceKey({ ticked, survivor, message }: ChooseState): string {
  return JSON.stringify([ticked, survivor ?? null, message ?? null]);
}

/** A chosen type as the save sends it back, at the version that this render read (CL-IHM-18). */
const typeToMerge = ({ id, sheet, rowVersion }: TypeDetail): TypeToMerge => ({
  typeId: id,
  name: sheet.name,
  expectedVersion: rowVersion,
});

/** The chosen types, then the form that merges them, prefilled with the surviving type's sheet (TAX-27, TAX-12). */
function ChosenStep({ chosen }: Readonly<{ chosen: ChosenTypes }>): ReactNode {
  const { survivor, absorbed } = chosen;
  return (
    <div className="flex flex-col gap-6">
      <ChosenCard chosen={chosen} />
      <MergeForm
        action={saveMerge}
        types={{
          survivor: typeToMerge(survivor),
          absorbed: absorbed.map((type) => typeToMerge(type)),
        }}
        sheet={survivor.sheet}
        bounds={coverageThresholdBounds}
        points={checklistFor({ calendarDerivation: null })}
        typeSheetPath={paths.typeSheet(survivor.id)}
        eventsToReviewPath={paths.eventsToReview(survivor.id)}
      />
    </div>
  );
}

/** The first step, or why no merge can be chosen (IHM-56). */
function FirstStep({
  screen,
}: Readonly<{ screen: Exclude<MergeScreenState, { kind: 'chosen' }> }>): ReactNode {
  if (screen.kind === 'none_to_merge') {
    return (
      <EmptyState
        title={sentence('taxonomy.mergeNoCandidatesTitle')}
        reason={sentence('taxonomy.mergeNoCandidatesReason')}
        action={<TextLink href={paths.types()} label={sentence('backtests.openTypes')} />}
      />
    );
  }
  return (
    <ChoiceForm
      key={choiceKey(screen)}
      action={chooseTypes}
      candidates={screen.candidates}
      ticked={screen.ticked}
      survivor={screen.survivor}
      message={screen.message}
    />
  );
}

export type MergeScreenProps = Readonly<{
  screen: MergeScreenState;
  /** What tells the choice of the address from any other, if it names one (`addressChoice`). */
  addressChoice?: string | undefined;
}>;

/**
 * The merge screen, /types/merge (TAX-27, CL-TAX-20, IHM-56): the first step, the choice of
 * the types to merge and of the surviving type, or the chosen types that the address names
 * with the form that merges them, which stay through every later read of the same address.
 */
export function MergeScreen({ screen, addressChoice }: MergeScreenProps): ReactNode {
  return (
    <>
      <PageHeader title={sentence('interface.merge')} />
      <MergeKept
        key={addressChoice}
        chosen={screen.kind === 'chosen' ? <ChosenStep chosen={screen.chosen} /> : undefined}
      >
        {screen.kind === 'chosen' ? undefined : <FirstStep screen={screen} />}
      </MergeKept>
    </>
  );
}
