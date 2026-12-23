'use client';

import { useActionState, useId, useRef, useState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import {
  Button,
  ChangedElsewhereNotice,
  DefinitionList,
  Form,
  GlossaryTerm,
  LongText,
  Notice,
  TextLink,
} from '@/lib/ui';
import { formatCount, label, sentence } from '@/lib/wording';

import type { SplitTarget } from './schema';
import type { ShownOriginal, SplitDone, SplitState, TypeSheetHref } from './split-refusals';
import type { EventTypeStatus } from '@/lib/taxonomy';
import type { DefinitionItem, FieldErrors } from '@/lib/ui';
import type { ReactNode } from 'react';

/** The type to split as the page read it: what the screen shows, and whether it can be split. */
export type OriginalType = ShownOriginal &
  Readonly<{
    id: string;
    /** The address of its sheet, which the page writes: this client module reads no route. */
    sheetHref: TypeSheetHref;
    status: EventTypeStatus;
    isCalendarDerived: boolean;
  }>;

export type SplitScreenProps = Readonly<{
  /** The Server Action that splits the type, given the type and the version to split. */
  action: (target: SplitTarget, previous: SplitState, formData: FormData) => Promise<SplitState>;
  original: OriginalType;
  /**
   * The fields of every sheet that the form offers, by index: its sheet fields and its
   * checklist, named under the index's prefix, which the server renders (TAX-01, TAX-12).
   */
  sheets: readonly ReactNode[];
  /** The one question on the broadening, for the whole act (CL-TAX-09, CL-BKT-06). */
  coversMore: ReactNode;
}>;

// The sheets that the form starts with, the fewest that a split takes (TAX-29).
const FIRST_SHEET_COUNT = 2;
const FIRST_SHEETS: readonly number[] = Array.from(
  { length: FIRST_SHEET_COUNT },
  (_, index) => index,
);
const IDLE: SplitState = { status: 'idle' };
const NO_ERRORS: FieldErrors = {};

/** Why the type offers no split: it is derived from the calendar, or not validated (CL-TAX-20, TAX-29). */
function noSplitReason(original: OriginalType): string {
  return original.isCalendarDerived
    ? sentence('taxonomy.splitCalendarDerived')
    : sentence('taxonomy.splitNotValidated', { state: label('EventTypeStatus', original.status) });
}

/**
 * The type split: its name, its definition and a link to its sheet, the term's label opening
 * its definition where it is the first on the screen (IHM-15).
 */
function OriginalFacts({
  sheetHref,
  shown,
  plain,
}: Readonly<{ sheetHref: TypeSheetHref; shown: ShownOriginal; plain: boolean }>): ReactNode {
  const definitionLabel = sentence('taxonomy.fieldDefinition');
  const items: DefinitionItem[] = [
    {
      term: <GlossaryTerm term="eventType" plain={plain} />,
      key: 'eventType',
      details: shown.name,
    },
  ];
  if (shown.definition !== null) {
    items.push({
      term: definitionLabel,
      details: <LongText label={definitionLabel} text={shown.definition} />,
    });
  }
  return (
    <div className="flex flex-col gap-3">
      <DefinitionList items={items} />
      <TextLink href={sheetHref} label={sentence('taxonomy.splitOpenOriginal')} />
    </div>
  );
}

/** The introduction above the first sheet, where the type sheet and the dating rule open their definitions (IHM-15). */
function Introduction(): ReactNode {
  return (
    <DefinitionList
      items={[
        {
          term: <GlossaryTerm term="typeSheet" />,
          key: 'typeSheet',
          details: sentence('taxonomy.splitIntroSheets'),
        },
        {
          term: <GlossaryTerm term="datingRule" />,
          key: 'datingRule',
          details: sentence('taxonomy.splitIntroDating'),
        },
      ]}
    />
  );
}

/**
 * A sheet titled by its position, 0-based, around its fields, and, when more than two
 * sheets remain, the button that removes it (TAX-29).
 */
function SheetBlock({
  position,
  fields,
  onRemove,
}: Readonly<{
  position: number;
  fields: ReactNode;
  onRemove: (() => void) | undefined;
}>): ReactNode {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-6 rounded-xl border border-line bg-surface p-4 sm:p-6"
    >
      <h2 id={headingId} className="text-lg leading-snug font-semibold">
        {sentence('taxonomy.splitSheetTitle', { n: formatCount(position + 1) })}
      </h2>
      {fields}
      {onRemove !== undefined && (
        <div>
          <Button label={sentence('taxonomy.splitRemoveSheet')} onClick={onRemove} />
        </div>
      )}
    </section>
  );
}

/**
 * The sheets of the form, two at first, one more for each "Add a sheet" while the form
 * offers more, never fewer than two (TAX-29). Each shows the fields of an index of its own,
 * which it keeps when another sheet goes, so that what was typed in it stays; a new sheet
 * takes the first index that no sheet shows, its fields empty again.
 */
function Sheets({ fields }: Readonly<{ fields: readonly ReactNode[] }>): ReactNode {
  const [shown, setShown] = useState(FIRST_SHEETS);
  const isRemovable = shown.length > FIRST_SHEET_COUNT;
  const free = fields.findIndex((_, index) => !shown.includes(index));
  const add = (): void => {
    setShown((indices) => [...indices, free]);
  };
  const remove = (removed: number): void => {
    setShown((indices) => indices.filter((index) => index !== removed));
  };
  return (
    <>
      {shown.map((index, position) => (
        <SheetBlock
          key={index}
          position={position}
          fields={fields[index]}
          onRemove={
            isRemovable
              ? () => {
                  remove(index);
                }
              : undefined
          }
        />
      ))}
      <div>
        {free === -1 ? (
          <Button
            label={sentence('taxonomy.splitAddSheet')}
            disabledReason={sentence('taxonomy.splitSheetLimit', {
              max: formatCount(fields.length),
            })}
          />
        ) : (
          <Button label={sentence('taxonomy.splitAddSheet')} onClick={add} />
        )}
      </div>
    </>
  );
}

/** The original as it now stands, after an attempt refused because it changed meanwhile (CL-IHM-18). */
function ChangedElsewhere({
  state,
  sheetHref,
}: Readonly<{ state: SplitState; sheetHref: TypeSheetHref }>): ReactNode {
  if (state.status !== 'changed_elsewhere') {
    return null;
  }
  return (
    <ChangedElsewhereNotice
      title={sentence('interface.changedElsewhereTitle')}
      message={state.message}
      currentVersionTitle={sentence('interface.currentVersionTitle')}
    >
      <OriginalFacts sheetHref={sheetHref} shown={state.current} plain />
    </ChangedElsewhereNotice>
  );
}

/** The new types, one per line, each a link to its sheet, then the link to the events to distribute (TAX-29). */
function SplitResult({ done }: Readonly<{ done: SplitDone }>): ReactNode {
  return (
    <div className="flex flex-col gap-4">
      <ul className="flex flex-col gap-2">
        {done.types.map((type) => (
          <li key={type.id}>
            <TextLink href={type.href} label={type.name} />
          </li>
        ))}
      </ul>
      <TextLink
        href={done.toDistribute.href}
        label={sentence('taxonomy.splitToDistribute', { n: formatCount(done.toDistribute.count) })}
      />
    </div>
  );
}

/**
 * The form of the split, and its result in its place once made (TAX-29). A refusal keeps
 * every sheet as typed, with what to put right; a type changed meanwhile shows as it now
 * stands, and every later attempt splits that version (CL-IHM-18).
 */
function SplitForm({ action, original, sheets, coversMore }: SplitScreenProps): ReactNode {
  // The version that the last "changed elsewhere" notice showed, kept for every later attempt.
  const shownVersionRef = useRef<number | null>(null);
  const [state, dispatch] = useActionState(async (previous: SplitState, formData: FormData) => {
    if (previous.status === 'changed_elsewhere') {
      shownVersionRef.current = previous.current.version;
    }
    // A row's version only grows: the newer of the page's and the notice's is the one shown.
    const expectedVersion = Math.max(original.version, shownVersionRef.current ?? original.version);
    return action({ typeId: original.id, expectedVersion }, previous, formData);
  }, IDLE);
  const isDone = state.status === 'split';
  return (
    <>
      <Notice
        tone="success"
        message={isDone ? sentence('taxonomy.splitDone', { type: state.original.name }) : undefined}
      />
      {isDone ? (
        <SplitResult done={state} />
      ) : (
        <Form
          action={dispatch}
          errors={state.status === 'failed' ? state.errors : NO_ERRORS}
          message={state.status === 'failed' ? state.message : undefined}
          errorSummaryTitle={sentence('taxonomy.splitNotDone')}
        >
          <ChangedElsewhere state={state} sheetHref={original.sheetHref} />
          <Introduction />
          <Sheets fields={sheets} />
          {coversMore}
          <OnlineOnlySubmit label={sentence('taxonomy.splitSubmit')} />
        </Form>
      )}
    </>
  );
}

/**
 * The split screen (TAX-29, IHM-31): the type to split, then, for a validated research type,
 * the form of two or more sheets that the act validates together; any other type, derived
 * from the calendar or not validated, a split one included, shows why it offers no split
 * (CL-TAX-20).
 */
export function SplitScreen(props: SplitScreenProps): ReactNode {
  const { original } = props;
  const isOffered = original.status === 'validated' && !original.isCalendarDerived;
  return (
    <div className="flex flex-col gap-6">
      <OriginalFacts sheetHref={original.sheetHref} shown={original} plain={false} />
      {isOffered ? <SplitForm {...props} /> : <p>{noSplitReason(original)}</p>}
    </div>
  );
}
