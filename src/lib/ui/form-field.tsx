'use client';

import { useId, useMemo } from 'react';

import { cx } from './class-names';
import { FieldError } from './field-error';
import {
  DEFINED_LABEL_CLASSES,
  DEFINED_LABEL_ROW_CLASSES,
  TermDefinitionButton,
} from './figures/glossary-term';
import { describedBy, FieldContext, useControlId, useFieldError } from './form-context';

import type { DefinedTerm } from '@/lib/wording';
import type { ReactNode } from 'react';

export type FormFieldProps = Readonly<{
  /** The name under which the control sends its value, and under which the form gives its error. */
  name: string;
  label: string;
  /**
   * The term of glossary section 7.7 that the label is, when this is its first
   * label on the screen, or in a block that loads on its own: a button beside the
   * label then opens the definition (IHM-15, CL-IHM-26). `label` stays the words
   * of the screen, such as a plural, and the definition stays the term's own. A
   * label that only holds a term inside a phrase takes none, as does a later
   * label of the term, whose figures then take `plain`.
   */
  term?: DefinedTerm | undefined;
  /** A sentence under the label that helps fill the field. */
  hint?: string;
  /** The words that mark a required field beside its label; when given, the field is required. */
  requiredMark?: string;
  /** The one control that the field labels: a TextInput, PasswordInput, Textarea, Select or PasteArea. */
  children: ReactNode;
}>;

/**
 * A labeled field: its label, its hint, the error that its form holds for it and
 * its control, which screen readers name by the label and describe by the hint and
 * the error (IHM-62), and whose error is written, never shown by color alone
 * (IHM-61). Inside a Form, the error summary links to the control. With `term`, a
 * button beside the label, outside it, opens the term's definition (IHM-15,
 * CL-IHM-26): the field's name and description stay its label, and its hint and
 * error (IHM-62).
 */
export function FormField({
  name,
  label,
  term,
  hint,
  requiredMark,
  children,
}: FormFieldProps): ReactNode {
  const id = useControlId(name, useId());
  const error = useFieldError(name);
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const control = useMemo(
    () => ({
      id,
      name,
      required: requiredMark !== undefined,
      invalid: error !== undefined,
      describedBy: describedBy(hint !== undefined && hintId, error !== undefined && errorId),
    }),
    [id, name, requiredMark, error, hint, hintId, errorId],
  );
  const fieldLabel = (
    <label
      htmlFor={id}
      className={cx('leading-snug font-medium', term !== undefined && DEFINED_LABEL_CLASSES)}
    >
      {label}
      {requiredMark !== undefined && (
        // The control says that it is required to screen readers; the mark is for the eye.
        <span aria-hidden="true" className="font-normal text-ink-muted">
          {` ${requiredMark}`}
        </span>
      )}
    </label>
  );
  return (
    <div className="flex flex-col gap-1.5">
      {term === undefined ? (
        fieldLabel
      ) : (
        <div className={DEFINED_LABEL_ROW_CLASSES}>
          {fieldLabel}
          <TermDefinitionButton term={term} label={label} />
        </div>
      )}
      {hint !== undefined && (
        <p id={hintId} className="text-sm text-ink-muted">
          {hint}
        </p>
      )}
      {error !== undefined && <FieldError id={errorId} message={error} />}
      <FieldContext value={control}>{children}</FieldContext>
    </div>
  );
}
