import { sentence } from '@/lib/wording';

import type { ProposedTypeElement } from '@/lib/ai-exchange';
import type { Closeness, CopiedElement } from '@/lib/taxonomy';
import type { DefinitionItem } from '@/lib/ui';
import type { SentenceKey } from '@/lib/wording';
import type { ReactNode } from 'react';

/** The texts and marks of a sheet that the preview compares, a missing one null or undefined. */
type ComparedSheet = Readonly<{
  name?: string | null | undefined;
  definition?: string | null | undefined;
  inclusionCriteria?: string | null | undefined;
  exclusionCriteria?: string | null | undefined;
  datingRule?: string | null | undefined;
  knownInAdvance?: boolean | null | undefined;
  genericExample?: string | null | undefined;
  documentationDifficulty?: 'easy' | 'medium' | 'hard' | null | undefined;
}>;

const CLOSENESS = {
  names: 'taxonomy.closeNames',
  definitions: 'taxonomy.closeDefinitions',
  both: 'taxonomy.closeNamesAndDefinitions',
} as const satisfies Record<Closeness, SentenceKey>;

/**
 * What makes two types possible duplicates, in words (CL-TAX-05): "Close names", "Close
 * definitions" or "Close names and definitions".
 */
export function closenessLabel(closeness: Closeness): string {
  return sentence(CLOSENESS[closeness]);
}

const DIFFICULTY = {
  easy: 'taxonomy.difficultyEasy',
  medium: 'taxonomy.difficultyMedium',
  hard: 'taxonomy.difficultyHard',
} as const satisfies Record<string, SentenceKey>;

// The label of each element of a proposed type, by its key in the format, in its order (CL-TAX-04).
const ELEMENT_LABELS = [
  ['name', 'taxonomy.fieldName'],
  ['definition', 'taxonomy.fieldDefinition'],
  ['inclusion_criteria', 'taxonomy.fieldInclusionCriteria'],
  ['exclusion_criteria', 'taxonomy.fieldExclusionCriteria'],
  ['dating_rule', 'taxonomy.fieldDatingRule'],
  ['known_in_advance', 'taxonomy.fieldKnownInAdvance'],
  ['generic_example', 'taxonomy.fieldExample'],
  ['documentation_difficulty', 'taxonomy.fieldDocumentationDifficulty'],
  ['possible_overlaps', 'taxonomy.explorePossibleOverlaps'],
  ['illustration_sources', 'taxonomy.exploreIllustrationSources'],
] as const satisfies readonly (readonly [ProposedTypeElement, SentenceKey])[];

/** The labels of the missing elements of a proposed type, in the order of the format (TAX-17, CL-TAX-04). */
export function missingLabels(missing: readonly ProposedTypeElement[]): readonly string[] {
  return ELEMENT_LABELS.filter(([element]) => missing.includes(element)).map(([, key]) =>
    sentence(key),
  );
}

// The label of each element that a targeted proposal may take over (TAX-17).
const COPIED_LABEL = {
  name: 'taxonomy.fieldName',
  definition: 'taxonomy.fieldDefinition',
  inclusionCriteria: 'taxonomy.fieldInclusionCriteria',
  exclusionCriteria: 'taxonomy.fieldExclusionCriteria',
  datingRule: 'taxonomy.fieldDatingRule',
  knownInAdvance: 'taxonomy.fieldKnownInAdvance',
  genericExample: 'taxonomy.fieldExample',
  documentationDifficulty: 'taxonomy.fieldDocumentationDifficulty',
  illustrationSources: 'taxonomy.exploreIllustrationSources',
} as const satisfies Record<CopiedElement, SentenceKey>;

/** The label of an element that the targeted proposal may take over (TAX-17). */
export const copiedLabel = (element: CopiedElement): string => sentence(COPIED_LABEL[element]);

/** A text of a sheet, or `missing` when the sheet has none. */
export const textOr = (text: string | null | undefined, missing: string): string => text ?? missing;

/** A mark of the sheet in words, "None" when it is missing. */
function markText(sheet: ComparedSheet): Readonly<{ known: string; difficulty: string }> {
  const none = sentence('taxonomy.valueNone');
  const known = sheet.knownInAdvance ?? null;
  const difficulty = sheet.documentationDifficulty ?? null;
  const yesOrNo = known === true ? sentence('taxonomy.valueYes') : sentence('taxonomy.valueNo');
  return {
    known: known === null ? none : yesOrNo,
    difficulty: difficulty === null ? none : sentence(DIFFICULTY[difficulty]),
  };
}

/**
 * The facts of a sheet in the order of TAX-01, each written, "None" when it is missing; the
 * dating rule under `datingRule`, the term as the screen writes it (IHM-15).
 */
export function sheetFacts(sheet: ComparedSheet, datingRule: ReactNode): readonly DefinitionItem[] {
  const none = sentence('taxonomy.valueNone');
  const marks = markText(sheet);
  return [
    { term: sentence('taxonomy.fieldName'), details: textOr(sheet.name, none) },
    { term: sentence('taxonomy.fieldDefinition'), details: textOr(sheet.definition, none) },
    {
      term: sentence('taxonomy.fieldInclusionCriteria'),
      details: textOr(sheet.inclusionCriteria, none),
    },
    {
      term: sentence('taxonomy.fieldExclusionCriteria'),
      details: textOr(sheet.exclusionCriteria, none),
    },
    {
      term: datingRule,
      key: sentence('taxonomy.fieldDatingRule'),
      details: textOr(sheet.datingRule, none),
    },
    { term: sentence('taxonomy.fieldKnownInAdvance'), details: marks.known },
    { term: sentence('taxonomy.fieldExample'), details: textOr(sheet.genericExample, none) },
    { term: sentence('taxonomy.fieldDocumentationDifficulty'), details: marks.difficulty },
  ];
}
