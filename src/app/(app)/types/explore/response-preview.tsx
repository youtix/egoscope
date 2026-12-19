import { Card, Checkbox, DefinitionList, GlossaryTerm } from '@/lib/ui';
import { label, sentence, valueLabel } from '@/lib/wording';

import { closenessLabel, copiedLabel, missingLabels, sheetFacts, textOr } from './preview-labels';
import { COPIED_ELEMENTS, pickField, tickField } from './schema';

import type { TargetProposal } from './actions';
import type { ProposedType, SourceChecks } from '@/lib/ai-exchange';
import type { ExplorationDuplicate, ExplorationPreview, PreviewedType } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

export type ResponsePreviewProps = Readonly<{
  preview: ExplorationPreview;
  /** The targeted proposal, shown beside the response, or null on the general screen (TAX-17). */
  proposal: TargetProposal | null;
  /** The names of the boxes to show ticked, those of a refused confirmation. */
  chosen: readonly string[];
  /**
   * Whether the screen shows a sheet above the preview, in the notice of a proposal changed
   * meanwhile (CL-IHM-18): that sheet's "Dating rule" then opens the definition (IHM-15).
   */
  isSheetAbove: boolean;
}>;

/** Texts of the response or of the wording, one per item of a list, each text once. */
function TextList({ texts }: Readonly<{ texts: readonly string[] }>): ReactNode {
  return (
    <ul className="flex flex-col gap-1">
      {[...new Set(texts)].map((text) => (
        <li key={text}>{text}</li>
      ))}
    </ul>
  );
}

/**
 * The term "Dating rule" of a sheet (IHM-15): on the first sheet of the screen it opens the
 * term's definition, on every later one it is plain.
 */
const datingRule = (isFirstSheet: boolean): ReactNode => (
  <GlossaryTerm term="datingRule" plain={!isFirstSheet} />
);

/** The sheet of a proposal as it stands, for its column of the preview and the notice of CL-IHM-18. */
export function ProposalSheet({
  proposal,
  isFirstSheet,
}: Readonly<{ proposal: TargetProposal; isFirstSheet: boolean }>): ReactNode {
  return <DefinitionList items={sheetFacts(proposal.sheet, datingRule(isFirstSheet))} />;
}

const proposedTypeTitle = (position: number): string =>
  sentence('taxonomy.exploreProposedType', { n: String(position) });

type DuplicateSideProps = Readonly<{
  title: string;
  status?: string;
  name: string | undefined;
  definition: string | null | undefined;
}>;

/** One side of a possible duplicate: its title, the status of an existing type, its name and its definition (CL-TAX-05). */
function DuplicateSide({ title, status, name, definition }: DuplicateSideProps): ReactNode {
  const none = sentence('taxonomy.exploreNoDefinition');
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <p className="font-medium">{title}</p>
      {status !== undefined && <p>{status}</p>}
      <p>{textOr(name, sentence('taxonomy.valueNone'))}</p>
      <p className="text-ink-muted">{textOr(definition, none)}</p>
    </div>
  );
}

/** The other type of a possible duplicate: an existing type with its status, or another proposed type. */
function OtherSide({ other }: Readonly<{ other: ExplorationDuplicate['other'] }>): ReactNode {
  return other.kind === 'type' ? (
    <DuplicateSide
      title={sentence('taxonomy.exploreExistingType')}
      status={label('EventTypeStatus', other.status)}
      name={other.name}
      definition={other.definition}
    />
  ) : (
    <DuplicateSide
      title={proposedTypeTitle(other.position)}
      name={other.name}
      definition={other.definition}
    />
  );
}

/** The possible duplicates of a proposed type, both names and definitions side by side (CL-TAX-05). */
function Duplicates({ type }: Readonly<{ type: PreviewedType }>): ReactNode {
  if (type.possibleDuplicates.length === 0) {
    return <p>{sentence('taxonomy.exploreNoDuplicate')}</p>;
  }
  const { proposedType } = type;
  return (
    <ul className="flex flex-col gap-4">
      {type.possibleDuplicates.map(({ closeness, other }) => (
        <li
          key={other.kind === 'type' ? other.id : String(other.position)}
          className="flex flex-col gap-2"
        >
          <p className="font-medium">{closenessLabel(closeness)}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <DuplicateSide
              title={sentence('taxonomy.exploreThisType')}
              name={proposedType.name}
              definition={proposedType.definition}
            />
            <OtherSide other={other} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** The illustration sources of a proposed type: those kept, then why each other was dropped (CL-TAX-04, IMP-14). */
function Sources({ sources }: Readonly<{ sources: SourceChecks }>): ReactNode {
  if (sources.kept.length === 0 && sources.warnings.length === 0) {
    return <p>{sentence('taxonomy.exploreNoSource')}</p>;
  }
  return (
    <ul className="flex flex-col gap-1">
      {sources.kept.map((source) => (
        <li key={`kept-${String(source.position)}`} className="break-words">
          {source.url}
        </li>
      ))}
      {sources.warnings.map((warning) => (
        <li key={`${warning.kind}-${String(warning.position)}`}>
          {warning.kind === 'source_dropped'
            ? sentence('taxonomy.exploreSourceDropped', {
                n: String(warning.position),
                cause: valueLabel('SourceDropCause', warning.cause),
              })
            : sentence('taxonomy.exploreSourceOutletOrTitleMissing', {
                n: String(warning.position),
              })}
        </li>
      ))}
    </ul>
  );
}

/** The missing elements of a proposed type, and what an incomplete proposal may do (TAX-17). */
function Missing({ proposedType }: Readonly<{ proposedType: ProposedType }>): ReactNode {
  const missing = proposedType.missingElements;
  const items = [
    {
      term: sentence('taxonomy.exploreMissingElements'),
      details:
        missing.length === 0 ? (
          sentence('taxonomy.valueNone')
        ) : (
          <TextList texts={missingLabels(missing)} />
        ),
    },
  ];
  return (
    <>
      <DefinitionList items={items} />
      {missing.length > 0 && <p>{sentence('taxonomy.exploreIncompleteNote')}</p>}
    </>
  );
}

/** The boxes of the elements of a proposed type that the targeted proposal may take over (TAX-17). */
function Picks({
  position,
  proposedType,
  chosen,
}: Readonly<{
  position: number;
  proposedType: ProposedType;
  chosen: readonly string[];
}>): ReactNode {
  const present = COPIED_ELEMENTS.filter((element) => proposedType[element] !== undefined);
  return (
    <div className="flex flex-col gap-2">
      <p className="font-medium">{sentence('taxonomy.exploreCopyIntoProposal')}</p>
      {present.map((element) => {
        const name = pickField(position, element);
        return (
          <Checkbox
            key={element}
            name={name}
            label={copiedLabel(element)}
            defaultChecked={chosen.includes(name)}
          />
        );
      })}
    </div>
  );
}

type TypeCardProps = Readonly<{
  type: PreviewedType;
  position: number;
  isTargeted: boolean;
  chosen: readonly string[];
  isFirstSheet: boolean;
}>;

/** One proposed type of the preview: its box, sheet, missing elements, duplicates and sources (TAX-17). */
function ProposedTypeCard({
  type,
  position,
  isTargeted,
  chosen,
  isFirstSheet,
}: TypeCardProps): ReactNode {
  const { proposedType } = type;
  const title = proposedTypeTitle(position);
  const tick = tickField(position);
  const overlaps = proposedType.possibleOverlaps ?? [];
  return (
    <section aria-label={title}>
      <Card title={title} headingLevel="h3">
        {proposedType.canBecomeProposal ? (
          <Checkbox
            name={tick}
            label={sentence('taxonomy.exploreTickType')}
            defaultChecked={chosen.includes(tick)}
          />
        ) : (
          <p>{sentence('taxonomy.exploreNoName')}</p>
        )}
        <DefinitionList items={sheetFacts(proposedType, datingRule(isFirstSheet))} />
        <Missing proposedType={proposedType} />
        {overlaps.length > 0 && (
          <DefinitionList
            items={[
              {
                term: sentence('taxonomy.explorePossibleOverlaps'),
                details: <TextList texts={overlaps} />,
              },
            ]}
          />
        )}
        <h4 className="font-semibold">{sentence('taxonomy.exploreDuplicatesTitle')}</h4>
        <Duplicates type={type} />
        <h4 className="font-semibold">{sentence('taxonomy.exploreIllustrationSources')}</h4>
        <Sources sources={type.illustrationSources} />
        {isTargeted && <Picks position={position} proposedType={proposedType} chosen={chosen} />}
      </Card>
    </section>
  );
}

/**
 * The preview of an exploration response (TAX-17, CL-TAX-04, CL-TAX-05): the warnings of
 * the whole response, then each proposed type with the box that creates it, its sheet, its
 * missing elements, its possible duplicates side by side and its illustration sources, the
 * dropped ones with their cause; in targeted mode, beside the targeted proposal as it
 * stands, with the boxes of the elements it may take over. It creates nothing: the boxes
 * go with the form around it.
 */
export function ResponsePreview({
  preview,
  proposal,
  chosen,
  isSheetAbove,
}: ResponsePreviewProps): ReactNode {
  const { proposedTypes, warnings } = preview;
  return (
    <div className="flex flex-col gap-6">
      <h2 className="text-xl font-semibold">{sentence('taxonomy.explorePreviewTitle')}</h2>
      {warnings.length > 0 && (
        <DefinitionList
          items={[
            {
              term: sentence('taxonomy.exploreResponseWarnings'),
              details: <TextList texts={warnings.map(({ message }) => message)} />,
            },
          ]}
        />
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        {proposal !== null && (
          <section aria-label={proposal.sheet.name}>
            <Card>
              <h3 className="text-lg font-semibold">
                <GlossaryTerm term="typeProposal" />
              </h3>
              <ProposalSheet proposal={proposal} isFirstSheet={!isSheetAbove} />
            </Card>
          </section>
        )}
        <div className="flex flex-col gap-6">
          {proposedTypes.length === 0 && <p>{sentence('taxonomy.exploreNoTypeProposed')}</p>}
          {proposedTypes.map((type, index) => (
            <ProposedTypeCard
              key={proposedTypeTitle(index + 1)}
              type={type}
              position={index + 1}
              isTargeted={proposal !== null}
              chosen={chosen}
              isFirstSheet={!isSheetAbove && proposal === null && index === 0}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
