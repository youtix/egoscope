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

/** The fields of a sheet that the form offers, and the prefix of their names, which names the sheet. */
export type OfferedSheet = Readonly<{ prefix: string; fields: ReactNode }>;

/** The sheets that the form shows, in their order, and what adds, removes and submits them. */
type ShownSheets = Readonly<{
  shown: readonly OfferedSheet[];
  /** The prefix of every sheet removed since the last attempt. */
  removed: readonly string[];
  /** Shows one more sheet; undefined once every sheet offered is shown. */
  add: (() => void) | undefined;
  remove: (prefix: string) => void;
  /** Forgets the sheets removed so far, as an attempt sends the others. */
  startAttempt: () => void;
}>;

export type SplitScreenProps = Readonly<{
  /** The Server Action that splits the type, given the type and the version to split. */
  action: (target: SplitTarget, previous: SplitState, formData: FormData) => Promise<SplitState>;
  original: OriginalType;
  /**
   * Every sheet that the form offers: its sheet fields and its checklist, named under its
   * prefix, which the server renders (TAX-01, TAX-12).
   */
  sheets: readonly OfferedSheet[];
  /** The one question on the broadening, for the whole act (CL-TAX-09, CL-BKT-06). */
  coversMore: ReactNode;
}>;

// The sheets that the form starts with, the fewest that a split takes (TAX-29).
const FIRST_SHEET_COUNT = 2;
const IDLE: SplitState = { status: 'idle' };
const NO_ERRORS: FieldErrors = {};

/**
 * Why the type offers no split, derived from the calendar or not validated; undefined for a
 * validated research type, which offers one (CL-TAX-20, TAX-29).
 */
function noSplitReason({ isCalendarDerived, status }: OriginalType): string | undefined {
  if (isCalendarDerived) {
    return sentence('taxonomy.splitCalendarDerived');
  }
  return status === 'validated'
    ? undefined
    : sentence('taxonomy.splitNotValidated', { state: label('EventTypeStatus', status) });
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
 * The sheets that the form shows, two at first, never fewer (TAX-29). Each is one of the
 * sheets offered, which it stays when another goes, so that what was typed in it stays; a
 * new sheet takes the first one that is not shown, its fields empty again. `removed` names
 * every sheet removed since the last attempt, whose refusal no longer concerns what the
 * form shows, not even once a new sheet has taken its fields.
 */
function useShownSheets(offered: readonly OfferedSheet[]): ShownSheets {
  const [prefixes, setPrefixes] = useState<readonly string[]>(() =>
    offered.slice(0, FIRST_SHEET_COUNT).map(({ prefix }) => prefix),
  );
  const [removed, setRemoved] = useState<readonly string[]>([]);
  const free = offered.find(({ prefix }) => !prefixes.includes(prefix));
  return {
    shown: prefixes.flatMap((prefix) => offered.filter((sheet) => sheet.prefix === prefix)),
    removed,
    add:
      free === undefined
        ? undefined
        : () => {
            setPrefixes((current) => [...current, free.prefix]);
          },
    remove: (gone) => {
      setPrefixes((current) => current.filter((prefix) => prefix !== gone));
      setRemoved((current) => [...current, gone]);
    },
    startAttempt: () => {
      setRemoved([]);
    },
  };
}

/**
 * The sheets shown, one more for each "Add a sheet" while the form offers more, and
 * "Remove this sheet" on each while more than two remain (TAX-29).
 */
function Sheets({ sheets: { shown, add, remove } }: Readonly<{ sheets: ShownSheets }>): ReactNode {
  const isRemovable = shown.length > FIRST_SHEET_COUNT;
  return (
    <>
      {shown.map(({ prefix, fields }, position) => (
        <SheetBlock
          key={prefix}
          position={position}
          fields={fields}
          onRemove={
            isRemovable
              ? () => {
                  remove(prefix);
                }
              : undefined
          }
        />
      ))}
      <div>
        {add === undefined ? (
          <Button
            label={sentence('taxonomy.splitAddSheet')}
            disabledReason={sentence('taxonomy.splitSheetLimit', {
              max: formatCount(shown.length),
            })}
          />
        ) : (
          <Button label={sentence('taxonomy.splitAddSheet')} onClick={add} />
        )}
      </div>
    </>
  );
}

/**
 * What the summary of the form says of the last attempt, and the errors of its fields: a
 * refused sheet is named by the position it has now, and says nothing more once removed
 * (TAX-29).
 */
function shownRefusal(
  state: SplitState,
  { shown, removed }: ShownSheets,
): Readonly<{ message: string | undefined; errors: FieldErrors }> {
  if (state.status === 'failed') {
    return { message: state.message, errors: NO_ERRORS };
  }
  if (state.status !== 'sheet_refused' || removed.includes(state.prefix)) {
    return { message: undefined, errors: NO_ERRORS };
  }
  const position = shown.findIndex(({ prefix }) => prefix === state.prefix);
  return {
    message: sentence('taxonomy.splitSheetRefused', { n: formatCount(position + 1) }),
    errors: state.errors,
  };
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
 * stands, and every later attempt splits that version (CL-IHM-18). A type that the page
 * reads again as one that offers no split keeps its sheets, the submit saying why.
 */
function SplitForm({
  action,
  original,
  sheets: offered,
  coversMore,
  disabledReason,
}: SplitScreenProps & Readonly<{ disabledReason: string | undefined }>): ReactNode {
  const sheets = useShownSheets(offered);
  // The version that the last "changed elsewhere" notice showed, kept for every later attempt.
  const shownVersionRef = useRef<number | null>(null);
  const [state, dispatch] = useActionState(async (previous: SplitState, formData: FormData) => {
    sheets.startAttempt();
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
          {...shownRefusal(state, sheets)}
          errorSummaryTitle={sentence('taxonomy.splitNotDone')}
        >
          <ChangedElsewhere state={state} sheetHref={original.sheetHref} />
          <Introduction />
          <Sheets sheets={sheets} />
          {coversMore}
          <OnlineOnlySubmit
            label={sentence('taxonomy.splitSubmit')}
            {...(disabledReason !== undefined && { disabledReason })}
          />
        </Form>
      )}
    </>
  );
}

/**
 * The split screen (TAX-29, IHM-31): the type to split, then, for a validated research type,
 * the form of two or more sheets that the act validates together; any other type, derived
 * from the calendar or not validated, a split one included, shows why it offers no split
 * (CL-TAX-20). The page is read again whenever the owner returns to the app (IHM-04): once
 * offered, the form stays through every later read, with the sheets as typed or the result
 * of the split, which itself withdraws the type.
 */
export function SplitScreen(props: SplitScreenProps): ReactNode {
  const { original } = props;
  const reason = noSplitReason(original);
  const [wasOffered, setWasOffered] = useState(false);
  if (reason === undefined && !wasOffered) {
    setWasOffered(true);
  }
  return (
    <div className="flex flex-col gap-6">
      <OriginalFacts sheetHref={original.sheetHref} shown={original} plain={false} />
      {wasOffered ? <SplitForm {...props} disabledReason={reason} /> : <p>{reason}</p>}
    </div>
  );
}
