'use client';

import { useActionState } from 'react';

import { OnlineOnlySubmit } from '@/lib/offline';
import { Form, FormField, RadioGroup, Select, TextInput } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { PromptPanel } from './prompt-panel';
import { ResponsePaste } from './response-paste';
import { FIELD, IDEA_AIM } from './schema';

import type { PromptInput, PromptState, ResponseState } from './actions';
import type { DraftServer } from '@/lib/device-drafts';
import type { TypeRef } from '@/lib/taxonomy';
import type { ReactNode } from 'react';

/** The route's Server Actions that the screen's forms call. */
export type ExploreActions = Readonly<{
  generatePrompt: (previous: PromptState, formData: FormData) => Promise<PromptState>;
  submitResponse: (previous: ResponseState, formData: FormData) => Promise<ResponseState>;
  drafts: DraftServer;
}>;

export type ModeFormProps = Readonly<{
  /** The proposed types that a targeted exploration may deepen, in the order of the taxonomy. */
  proposals: readonly TypeRef[];
  actions: ExploreActions;
  /** The `imports.maxPastedTextMegabytes` parameter (IMP-02, CL-IMP-27). */
  maxMegabytes: number;
  /** The `display.timeZone` setting, in which the draft's last change is written. */
  timeZone: string;
}>;

const CHOOSING: PromptState = { kind: 'choosing' };

// The choice that each visit starts from: general mode, an idea of the owner's, no idea yet.
const FIRST_CHOICE: PromptInput = { mode: 'general', aim: IDEA_AIM, idea: '' };

/** The prompt and its how-to, then the paste of the response into the draft of its target. */
function Ready({
  state,
  actions,
  maxMegabytes,
  timeZone,
}: Readonly<{ state: Extract<PromptState, { kind: 'ready' }> }> &
  Omit<ModeFormProps, 'proposals'>): ReactNode {
  return (
    <>
      <PromptPanel prompt={state.prompt} />
      <ResponsePaste
        key={state.target ?? IDEA_AIM}
        target={state.target}
        submit={actions.submitResponse}
        server={actions.drafts}
        maxMegabytes={maxMegabytes}
        timeZone={timeZone}
      />
    </>
  );
}

/**
 * The exploration screen's round trip (IHM-31, TAX-16, TAX-17): the choice of the mode,
 * general or targeted on one of the owner's proposals or on an idea in one sentence, which
 * generates the prompt; then the prompt with its how-to, and the paste of the response into
 * the draft of the chosen target. Each visit starts at this choice; the paste area reads
 * the target's draft back (CL-DSN-17).
 */
export function ModeForm({ proposals, actions, maxMegabytes, timeZone }: ModeFormProps): ReactNode {
  const [state, dispatch] = useActionState(actions.generatePrompt, CHOOSING);
  const input = state.kind === 'choosing' ? FIRST_CHOICE : state.input;
  const refused = state.kind === 'refused' ? state : { errors: {}, message: undefined };
  const aims = [
    { value: IDEA_AIM, label: sentence('taxonomy.exploreAimIdea') },
    ...proposals.map(({ id, name }) => ({ value: id, label: name })),
  ];
  return (
    <div className="flex flex-col gap-8">
      <Form
        action={dispatch}
        errors={refused.errors}
        message={refused.message}
        errorSummaryTitle={sentence('taxonomy.explorePromptFailedTitle')}
      >
        <RadioGroup
          name={FIELD.mode}
          legend={sentence('taxonomy.exploreModeLegend')}
          hint={sentence('taxonomy.exploreModeHint')}
          options={[
            { value: 'general', label: valueLabel('ExplorationMode', 'general') },
            { value: 'targeted', label: valueLabel('ExplorationMode', 'targeted') },
          ]}
          defaultValue={input.mode}
        />
        <FormField
          name={FIELD.aim}
          label={sentence('taxonomy.exploreAimLabel')}
          hint={sentence('taxonomy.exploreAimHint')}
        >
          <Select options={aims} defaultValue={input.aim} />
        </FormField>
        <FormField
          name={FIELD.idea}
          label={sentence('taxonomy.exploreIdeaLabel')}
          hint={sentence('taxonomy.exploreIdeaHint')}
        >
          <TextInput defaultValue={input.idea} />
        </FormField>
        <OnlineOnlySubmit label={sentence('taxonomy.exploreGeneratePrompt')} />
      </Form>
      {state.kind === 'ready' && (
        <Ready state={state} actions={actions} maxMegabytes={maxMegabytes} timeZone={timeZone} />
      )}
    </div>
  );
}
