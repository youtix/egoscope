'use client';

import { Checkbox, RadioGroup } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import type { SplitChoice } from '@/lib/ai-exchange';
import type { SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

// The decisions that a preview asks of the owner, one component per choice: each is given
// the name of its field and the value already chosen, shows it first and sends it with the
// form around it. Nothing but the mode is chosen before the owner chooses.

/** A mode that the preview offers, of the glossary's `ImportMode` (IMP-28, IMP-29). */
type OfferedMode = 'addition' | 'replacement';

/** The owner's answer on a possible duplicate, of the glossary's `PossibleDuplicateAnswer` (IMP-25). */
type FactAnswer = 'same_fact' | 'distinct_facts';

/** A type that a split type was split into (TAX-30). */
type ResultingType = Readonly<{ typeId: string; name: string }>;

const FACT_ANSWERS: readonly FactAnswer[] = ['same_fact', 'distinct_facts'];
const IGNORE = 'ignore';
// Before the identifier of a type, so that a type identified as "ignore" is still a type.
const TYPE_PREFIX = 'type:';
// The value that is no decision: it asks the question again at the next update.
const NO_CHOICE = '';

/**
 * The mode of the import, when two are offered, with the one of the preview chosen (IMP-28,
 * IMP-29); nothing when there is no choice to make.
 */
export function ModeChoice({
  name,
  offered,
  labels,
  chosen,
}: Readonly<{
  name: string;
  offered: readonly OfferedMode[];
  labels: Readonly<Record<OfferedMode, string>>;
  chosen: OfferedMode;
}>): ReactNode {
  if (offered.length < 2) {
    return null;
  }
  return (
    <RadioGroup
      name={name}
      legend={sentence('imports.choiceMode')}
      options={offered.map((mode) => ({ value: mode, label: labels[mode] }))}
      defaultValue={chosen}
    />
  );
}

/** The option of a split choice: the type to give the event, or the event ignored (TAX-30). */
function splitOption(choice: SplitChoice['choice'], types: readonly ResultingType[]): SelectOption {
  if (choice === IGNORE) {
    return { value: IGNORE, label: sentence('imports.choiceSplitIgnore') };
  }
  const { typeId } = choice;
  return {
    value: `${TYPE_PREFIX}${typeId}`,
    label: types.find((type) => type.typeId === typeId)?.name ?? typeId,
  };
}

/**
 * The type of an event whose type was split (IMP-11, TAX-30): one of the types it was split
 * into, or the event ignored, none chosen beforehand. Once the owner has chosen, the preview
 * no longer holds the other types: his choice shows, with "Choose again", which sends no
 * decision and so brings the question back at the next update.
 */
export function SplitTypeChoice({
  name,
  types,
  chosen,
}: Readonly<{
  name: string;
  types: readonly ResultingType[];
  chosen: SplitChoice['choice'] | undefined;
}>): ReactNode {
  const legend = sentence('imports.choiceSplitType');
  if (chosen === undefined) {
    const choices = [...types, IGNORE] as const;
    return (
      <RadioGroup
        name={name}
        legend={legend}
        options={choices.map((choice) => splitOption(choice, types))}
      />
    );
  }
  const choice = splitOption(chosen, types);
  return (
    <RadioGroup
      name={name}
      legend={legend}
      options={[choice, { value: NO_CHOICE, label: sentence('imports.choiceSplitAgain') }]}
      defaultValue={choice.value}
    />
  );
}

/** Whether a possible duplicate reports the same fact as the other event, or distinct ones (IMP-25). */
export function DuplicateAnswer({
  name,
  chosen,
}: Readonly<{ name: string; chosen: FactAnswer | undefined }>): ReactNode {
  return (
    <RadioGroup
      name={name}
      legend={sentence('imports.choiceDuplicate')}
      options={FACT_ANSWERS.map((answer) => ({
        value: answer,
        label: valueLabel('PossibleDuplicateAnswer', answer),
      }))}
      {...(chosen !== undefined && { defaultValue: chosen })}
    />
  );
}

/** The duplicate of a saved event added all the same, as a distinct event (IMP-26). */
export function DistinctEvents({
  name,
  isChosen,
}: Readonly<{ name: string; isChosen: boolean }>): ReactNode {
  return (
    <Checkbox
      name={name}
      label={valueLabel('PossibleDuplicateAnswer', 'keep_as_distinct')}
      hint={sentence('imports.choiceDistinctHint')}
      defaultChecked={isChosen}
    />
  );
}

/**
 * An accepted event not recorded, for the only reason that allows it, sensitive data, and
 * never chosen for the owner (IMP-37, CL-IMP-28).
 */
export function DeclineSensitive({
  name,
  isChosen,
}: Readonly<{ name: string; isChosen: boolean }>): ReactNode {
  return (
    <Checkbox name={name} label={sentence('imports.choiceDecline')} defaultChecked={isChosen} />
  );
}
