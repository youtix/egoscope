import { useId } from 'react';

import { definition } from '@/lib/wording';

import { BUTTON_LABEL_CLASSES } from '../button-styles';
import { DefinitionIcon } from '../icons';

import type { DefinedTerm } from '@/lib/wording';
import type { ReactNode } from 'react';

export type GlossaryTermProps = Readonly<{
  /** The term of glossary section 7.7 whose label this is: `'normalizedGap'` for "Gap". */
  term: DefinedTerm;
  /**
   * Whether the label is written as plain text, for a later occurrence of the term on
   * the screen: a `span` with the label, no button and no definition in the page.
   * Absent or false, the label opens the definition, as the first occurrence does
   * (IHM-15, CL-IHM-26). It may be passed as `undefined`, so that a figure forwards
   * its own optional `plain`.
   */
  plain?: boolean | undefined;
  /**
   * The words of this occurrence, when the screen writes the term in another form of
   * its label: the plural, as in "Detected events" for `detectedEvent` or "Backtest
   * requests" for `backtestRequest`. Never another word: the term still decides the
   * definition, which is `definition(term).text` whatever the label (IHM-15,
   * CL-IHM-26). Like every visible text, the words come from `@/lib/wording`, for
   * instance `sentence('interface.detectedEvents')`; the component has no text of
   * its own. Absent, or passed as `undefined`, the glossary's own label shows.
   */
  label?: string | undefined;
}>;

/**
 * The classes of the row that holds a field's label and the button of its
 * definition, the button beside the words.
 */
export const DEFINED_LABEL_ROW_CLASSES = 'flex flex-wrap items-center gap-x-1';

/**
 * The classes of a label in that row: no wider than the row less the button, a
 * `min-w-touch` of 2.75rem, and the gap, so that its words wrap beside the
 * button and never push it to a line of its own (IHM-60).
 */
export const DEFINED_LABEL_CLASSES = 'max-w-[calc(100%-3rem)]';

/** The one-sentence definition that the button targeting `id` opens above the page. */
function DefinitionPopover({ id, text }: Readonly<{ id: string; text: string }>): ReactNode {
  return (
    <span
      id={id}
      popover="auto"
      className="m-auto max-w-[min(24rem,calc(100%-2rem))] rounded-xl border-2 border-line-strong bg-surface p-4 text-left text-base font-normal text-ink shadow-lg"
    >
      {text}
    </span>
  );
}

/**
 * The first label of a glossary term on a screen, which opens the term's
 * one-sentence definition with one tap, or one press of Enter or Space (IHM-15,
 * CL-IHM-26). It is a button named by the label, set apart from the text around it
 * by a dotted underline, not by color alone (IHM-61). The definition opens above
 * the page, centered, and closes with a tap outside it or Escape; the browser says
 * to screen readers whether it is open. It needs no script. With `plain`, a later
 * occurrence of the term, it is the label as text alone (IHM-15, CL-IHM-26). With
 * `label`, either form shows the words of the screen, such as the plural of a heading,
 * and the definition stays the term's own.
 */
export function GlossaryTerm({ term, plain, label: words }: GlossaryTermProps): ReactNode {
  const definitionId = useId();
  const { label: glossaryLabel, text } = definition(term);
  const label = words ?? glossaryLabel;
  if (plain === true) {
    return <span>{label}</span>;
  }
  return (
    <>
      <button
        type="button"
        popoverTarget={definitionId}
        className="inline-flex min-h-6 max-w-full cursor-help items-center text-left underline decoration-dotted underline-offset-4 hover:decoration-solid"
      >
        <span className={BUTTON_LABEL_CLASSES}>{label}</span>
      </button>
      <DefinitionPopover id={definitionId} text={text} />
    </>
  );
}

type TermDefinitionButtonProps = Readonly<{
  /** The term of glossary section 7.7 whose definition the button opens. */
  term: DefinedTerm;
  /** The words of the label beside the button, which name it. */
  label: string;
}>;

/**
 * The control that opens the definition of a term whose label labels a field or
 * a filter, where the label itself cannot be a button (IHM-15, CL-IHM-26): it
 * stands beside the `<label>`, never inside it, since a `<label>` holds no other
 * labelable element than its control, and a definition inside it would join the
 * field's name once open (IHM-62). It is an "i" on a target a thumb hits
 * comfortably (IHM-61), named by a hidden copy of the label's words, never by
 * `aria-labelledby` or `aria-label`, so that a field found by its label is still
 * found alone. It never sends the form around it, and needs no script.
 */
export function TermDefinitionButton({ term, label }: TermDefinitionButtonProps): ReactNode {
  const definitionId = useId();
  return (
    <>
      <button
        type="button"
        popoverTarget={definitionId}
        className="inline-flex min-h-touch min-w-touch shrink-0 cursor-help items-center justify-center rounded-lg text-accent hover:bg-surface-muted"
      >
        <DefinitionIcon />
        <span className="sr-only">{label}</span>
      </button>
      <DefinitionPopover id={definitionId} text={definition(term).text} />
    </>
  );
}
