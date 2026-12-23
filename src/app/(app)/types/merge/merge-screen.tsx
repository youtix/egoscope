import { paths } from '@/lib/navigation';
import { Card, EmptyState, GlossaryTerm, PageHeader, TextLink } from '@/lib/ui';
import { sentence } from '@/lib/wording';

import { chooseTypes } from './actions';
import { ChoiceForm } from './choice-form';

import type { ChosenTypes, MergeScreenState } from './merge-choice';
import type { ReactNode } from 'react';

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

/** The merge screen's content for `screen`: the first step, the chosen types, or why no merge can be chosen (IHM-56). */
function Content({ screen }: Readonly<{ screen: MergeScreenState }>): ReactNode {
  switch (screen.kind) {
    case 'none_to_merge': {
      return (
        <EmptyState
          title={sentence('taxonomy.mergeNoCandidatesTitle')}
          reason={sentence('taxonomy.mergeNoCandidatesReason')}
          action={<TextLink href={paths.types()} label={sentence('backtests.openTypes')} />}
        />
      );
    }
    case 'choose': {
      return (
        <ChoiceForm
          action={chooseTypes}
          candidates={screen.candidates}
          ticked={screen.ticked}
          survivor={screen.survivor}
          message={screen.message}
        />
      );
    }
    case 'chosen': {
      return (
        <div className="flex flex-col gap-6">
          <ChosenCard chosen={screen.chosen} />
        </div>
      );
    }
  }
}

/**
 * The merge screen, /types/merge (TAX-27, CL-TAX-20, IHM-56): the first step, the choice of
 * the types to merge and of the surviving type, or the chosen types that the address names.
 */
export function MergeScreen({ screen }: Readonly<{ screen: MergeScreenState }>): ReactNode {
  return (
    <>
      <PageHeader title={sentence('interface.merge')} />
      <Content screen={screen} />
    </>
  );
}
