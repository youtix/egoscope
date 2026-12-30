'use client';

import { useActionState } from 'react';

import {
  Banner,
  Button,
  Checkbox,
  ConfirmDialog,
  EmptyState,
  Form,
  GlossaryTerm,
  RadioGroup,
  StatusPill,
  Switch,
  Table,
  Tabs,
} from '@/lib/ui';

import type { FieldErrors } from '@/lib/ui';
import type { ReactNode } from 'react';

// One word wider than the narrow column of the samples at every text size.
const LONG_WORD = 'Telecommunications';

/** The components of a form, each with the long word as its text. */
function LongWordFields(): ReactNode {
  return (
    <>
      <Checkbox name="longWordBox" label={LONG_WORD} />
      <RadioGroup
        name="longWordChoice"
        legend="One choice"
        options={[{ value: 'only', label: LONG_WORD }]}
      />
      <Switch name="longWordSwitch" label={LONG_WORD} />
    </>
  );
}

/** The actions, with the long word as a label or as the reason why one is unavailable. */
function LongWordActions(): ReactNode {
  return (
    <>
      <Button label={LONG_WORD} />
      <Button label="Not yet" disabledReason={LONG_WORD} />
      <ConfirmDialog
        triggerLabel="Not now"
        title="Not now?"
        description="A sample confirmation."
        confirmLabel="Confirm the sample"
        cancelLabel="Keep the sample"
        disabledReason={LONG_WORD}
      />
      {/* A term of the glossary, its one long word, in a box that no other sample is narrower than. */}
      <div className="max-w-16">
        <GlossaryTerm term="precedence" />
      </div>
    </>
  );
}

/** The components that show a state, a notice or content, with the long word as their text. */
function LongWordContent(): ReactNode {
  return (
    <>
      <StatusPill label={LONG_WORD} />
      <Banner message={LONG_WORD} />
      <Tabs
        label="One long tab"
        items={[{ value: 'only', label: LONG_WORD, panel: <p>One panel.</p> }]}
      />
      <Table
        caption="One row"
        columns={[
          { key: 'name', header: 'Name' },
          { key: 'word', header: LONG_WORD },
        ]}
        rows={[{ key: 'only', cells: { name: 'Sample', word: LONG_WORD } }]}
      />
      <EmptyState title={LONG_WORD} reason={LONG_WORD} headingLevel="h3" />
    </>
  );
}

/**
 * Each component whose text could leave its box, with one long word in a narrow
 * column, which grows with the text size of the device (IHM-60). The sample action
 * refuses the box, so that the long word also shows as the error of a field. Outside
 * the column, a button in a box as narrow as its content holds one word, which the
 * button keeps whole.
 */
export function LongWordSamples(): ReactNode {
  const [state, dispatch] = useActionState(
    (): Readonly<{ errors?: FieldErrors }> => ({ errors: { longWordBox: LONG_WORD } }),
    {},
  );
  return (
    <Form
      action={dispatch}
      errors={state.errors}
      errorSummaryTitle="The long word was not accepted"
    >
      {/* No wider: a centered word must pass the padding of its button to be measured. */}
      <div className="flex max-w-28 flex-col gap-4">
        <LongWordFields />
        <LongWordActions />
        <LongWordContent />
      </div>
      <div className="w-min">
        <Button label="Unbroken" />
      </div>
      <div>
        <Button type="submit" label="Check the long word" />
      </div>
    </Form>
  );
}
