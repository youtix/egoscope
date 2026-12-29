'use client';

import { Button, Checkbox, FormField, GlossaryTerm, Select, TextInput } from '@/lib/ui';
import { definition, formatCount, sentence, valueLabel } from '@/lib/wording';

import { VARIANT_KINDS, variantField } from './variant-form-data';

import type { VariantRow } from './variant-form-data';
import type { NewNameVariant } from '@/lib/players';
import type { SelectOption } from '@/lib/ui';
import type { ReactNode } from 'react';

export type VariantFieldsProps = Readonly<{
  /** The rows of the form, which holds them in its own state, in the order it sends them. */
  rows: readonly VariantRow[];
  /** Whether the term "Name variants" already opens its definition above these fields (IHM-15). */
  isTermShownAbove: boolean;
  onAdd: () => void;
  /** Receives the key of the row to remove, not its position. */
  onRemove: (key: number) => void;
}>;

const KIND_OPTIONS: readonly SelectOption[] = VARIANT_KINDS.map((kind) => ({
  value: kind,
  label: valueLabel('NameVariantKind', kind),
}));

/** The fields of the variant at `index`: its kind, its text, its ambiguous mark, and its removal. */
function VariantRowFields({
  index,
  variant,
  onRemove,
}: Readonly<{ index: number; variant: NewNameVariant; onRemove: () => void }>): ReactNode {
  return (
    <fieldset className="flex flex-col gap-3 rounded-md border border-line p-4">
      <legend className="px-1 font-medium">
        {sentence('players.nameVariantNumber', { n: formatCount(index + 1) })}
      </legend>
      <FormField name={variantField(index, 'kind')} label={sentence('players.variantKind')}>
        <Select options={KIND_OPTIONS} defaultValue={variant.kind} />
      </FormField>
      <FormField name={variantField(index, 'text')} label={sentence('players.variantText')}>
        <TextInput defaultValue={variant.text} autoComplete="off" />
      </FormField>
      <Checkbox
        name={variantField(index, 'ambiguous')}
        label={sentence('players.ambiguous')}
        defaultChecked={variant.isAmbiguous}
      />
      <div>
        <Button label={sentence('players.removeNameVariant')} onClick={onRemove} />
      </div>
    </fieldset>
  );
}

/**
 * The name variants of a player, one row each, which the owner adds and removes before he
 * saves (JOU-08, JOU-09). The form around them holds the rows. The heading opens the
 * definition of "Name variants" unless something above it already does (IHM-15).
 */
export function VariantFields({
  rows,
  isTermShownAbove,
  onAdd,
  onRemove,
}: VariantFieldsProps): ReactNode {
  return (
    <section className="flex flex-col gap-4">
      <h2 className="text-lg font-semibold">
        {isTermShownAbove ? definition('nameVariants').label : <GlossaryTerm term="nameVariants" />}
      </h2>
      {rows.map((row, index) => (
        <VariantRowFields
          key={row.key}
          index={index}
          variant={row.variant}
          onRemove={() => {
            onRemove(row.key);
          }}
        />
      ))}
      <div>
        <Button label={sentence('players.addNameVariant')} onClick={onAdd} />
      </div>
    </section>
  );
}
