'use client';

import { useId } from 'react';

import { cx } from './class-names';
import { FieldError } from './field-error';
import {
  DEFINED_LABEL_CLASSES,
  DEFINED_LABEL_ROW_CLASSES,
  TermDefinitionButton,
} from './figures/glossary-term';
import { describedBy, useControlId, useFieldError } from './form-context';

import type { DefinedTerm } from '@/lib/wording';
import type { ReactNode } from 'react';

export type CheckboxProps = Readonly<{
  /** The name under which the box sends "on" when checked, and under which the form gives its error. */
  name: string;
  label: string;
  /**
   * The term of glossary section 7.7 that the label is, when this is its first
   * label on the screen, or in a block that loads on its own: a button beside the
   * label then opens the definition (IHM-15, CL-IHM-26). `label` stays the words
   * of the screen, and the definition stays the term's own. A label that only
   * holds a term inside a phrase takes none, as does a later label of the term.
   */
  term?: DefinedTerm | undefined;
  /** A sentence under the label that explains the choice. */
  hint?: string;
  defaultChecked?: boolean;
}>;

/**
 * A box to check, labeled by the words beside it, which a tap on the words also
 * checks, on a target a thumb hits comfortably (IHM-61, IHM-62). With `term`, a
 * button beside the words, outside the `<label>`, opens the term's definition and
 * leaves the box as it is (IHM-15, CL-IHM-26, IHM-62).
 */
export function Checkbox({ name, label, term, hint, defaultChecked }: CheckboxProps): ReactNode {
  const id = useControlId(name, useId());
  const error = useFieldError(name);
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const boxLabel = (
    <label
      htmlFor={id}
      className={cx(
        'flex min-h-touch cursor-pointer items-center gap-3',
        term !== undefined && DEFINED_LABEL_CLASSES,
      )}
    >
      <input
        id={id}
        name={name}
        type="checkbox"
        defaultChecked={defaultChecked}
        aria-invalid={error !== undefined || undefined}
        aria-describedby={describedBy(hint !== undefined && hintId, error !== undefined && errorId)}
        className="size-6 shrink-0 cursor-pointer accent-accent"
      />
      <span className="min-w-0 leading-snug">{label}</span>
    </label>
  );
  return (
    <div className="flex flex-col gap-1">
      {error !== undefined && <FieldError id={errorId} message={error} />}
      {term === undefined ? (
        boxLabel
      ) : (
        <div className={DEFINED_LABEL_ROW_CLASSES}>
          {boxLabel}
          <TermDefinitionButton term={term} label={label} />
        </div>
      )}
      {hint !== undefined && (
        <p id={hintId} className="pl-9 text-sm text-ink-muted">
          {hint}
        </p>
      )}
    </div>
  );
}
