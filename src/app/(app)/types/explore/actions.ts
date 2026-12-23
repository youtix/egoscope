'use server';

import { createHash } from 'node:crypto';

import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { getDb, transaction } from '@/lib/db';
import { discardDraft } from '@/lib/drafts';
import { paths } from '@/lib/navigation';
import {
  createFromExploration,
  generateExplorationPrompt,
  getType,
  previewExplorationResponse,
} from '@/lib/taxonomy';
import { formatCount, sentence } from '@/lib/wording';

import {
  CARRIED_STEP,
  FIELD,
  IDEA_AIM,
  pickedElements,
  PROMPT_FORM,
  tickedPositions,
  ticksAndPicks,
} from './schema';

import type { Session } from '@/lib/auth';
import type { Database, DatabaseError } from '@/lib/db';
import type {
  ExplorationCreationRefusal,
  ExplorationPreview,
  ExplorationPromptChoice,
  ExplorationPromptRefusal,
  SheetContent,
} from '@/lib/taxonomy';
import type { FieldErrors } from '@/lib/ui';
import type { Route } from 'next';
import type { z } from 'zod';

/** What the owner chose in the mode form, which the form shows again after its answer. */
export type PromptInput = z.infer<typeof PROMPT_FORM>;

/** What the mode form shows: the choice still to make, a refused one, or the prompt ready to copy. */
export type PromptState =
  | Readonly<{ kind: 'choosing' }>
  | Readonly<{ kind: 'refused'; input: PromptInput; message: string; errors: FieldErrors }>
  | Readonly<{ kind: 'ready'; input: PromptInput; prompt: string; target: string | null }>;

/** The targeted proposal as the preview shows it beside the response, at the version it read (CL-IHM-18). */
export type TargetProposal = Readonly<{ id: string; version: number; sheet: SheetContent }>;

/** A proposal that a confirmation created: its name and the address of its sheet. */
type CreatedProposal = Readonly<{ name: string; href: Route<`/types/${string}`> }>;

/**
 * Where the response form stands: the paste, a response refused whole, its preview (with
 * the boxes that a refused confirmation keeps ticked and what was refused), or the
 * proposals created.
 */
export type ResponseStep =
  | Readonly<{ kind: 'paste' }>
  | Readonly<{ kind: 'refused'; message: string }>
  | Readonly<{
      kind: 'preview';
      preview: ExplorationPreview;
      proposal: TargetProposal | null;
      chosen: readonly string[];
      failure: string | null;
      isChangedElsewhere: boolean;
    }>
  | Readonly<{ kind: 'created'; created: readonly CreatedProposal[]; copied: boolean }>;

/**
 * What the response form carries from one submission to the next (TAX-17): its targeted
 * proposal, null for the general draft; the digest of the text it previewed and the version
 * of the proposal it showed, once a preview is shown; and its step.
 */
export type ResponseState = Readonly<{
  target: string | null;
  previewed: Readonly<{ digest: string; expectedVersion: number | null }> | null;
  step: ResponseStep;
}>;

// The version sent for a targeted proposal that no preview showed: older than every row,
// so that the proposal refuses it as changed elsewhere (CL-IHM-18).
const UNSEEN_VERSION = -1;

/** The digest of a pasted text, which tells the confirmation of its preview from a new check. */
const digestOf = (text: string): string => createHash('sha256').update(text).digest('hex');

/**
 * The open session of the device, or null when the server cannot check sessions; without
 * one, the device goes to the login page, which brings it back here (IHM-10), or to the
 * choice of the password while the account keeps its initial one (TRV-57).
 */
async function openSession(): Promise<Session | null> {
  const session = await requireSession(paths.exploreTypes());
  if (session.ok) {
    return session.value;
  }
  if (session.error.kind === 'log-in') {
    redirect(paths.logIn(paths.exploreTypes()));
  } else if (session.error.kind === 'choose-password') {
    redirect(paths.choosePassword());
  }
  return null;
}

/** The database of an open session, or null when the session or the database cannot be had. */
async function sessionDatabase(): Promise<Database | null> {
  if ((await openSession()) === null) {
    return null;
  }
  const database = await getDb();
  return database.ok ? database.db : null;
}

// --- The prompt ------------------------------------------------------------------------

/** What the owner chose, and the proposal whose draft the response goes to; a blank idea, refused here. */
function promptChoiceOf({
  mode,
  aim,
  idea,
}: PromptInput): Readonly<{ choice: ExplorationPromptChoice; target: string | null }> | null {
  if (mode === 'general') {
    return { choice: { mode }, target: null };
  }
  if (aim !== IDEA_AIM) {
    return { choice: { mode, aim: { kind: 'proposal', typeId: aim } }, target: aim };
  }
  return idea.trim() === ''
    ? null
    : { choice: { mode, aim: { kind: 'idea', idea } }, target: null };
}

/** The refusal of a prompt, on the field that puts it right (TAX-16). */
function promptRefused(input: PromptInput, refusal: ExplorationPromptRefusal): PromptState {
  if (refusal.kind === 'idea_required') {
    const message = sentence('taxonomy.exploreIdeaRequired');
    return { kind: 'refused', input, message, errors: { [FIELD.idea]: message } };
  }
  const message =
    refusal.kind === 'no_longer_exists'
      ? sentence('taxonomy.exploreProposalGone')
      : sentence('taxonomy.exploreNotProposed');
  return { kind: 'refused', input, message, errors: { [FIELD.aim]: message } };
}

/**
 * Writes the exploration prompt that the owner asks for (IHM-31, TAX-16, CL-TAX-03): for an
 * open session only, general or targeted on one of his proposals or on an idea, which must
 * not be blank; nothing is stored. The answer names the proposal whose draft the response
 * goes to, null for the general draft, which an idea uses too (CL-DSN-17).
 */
export async function generatePrompt(
  _previous: PromptState,
  formData: FormData,
): Promise<PromptState> {
  const input = PROMPT_FORM.parse({
    mode: formData.get(FIELD.mode),
    aim: formData.get(FIELD.aim),
    idea: formData.get(FIELD.idea),
  });
  const unavailable = { kind: 'refused', input, errors: {} } as const;
  if ((await openSession()) === null) {
    return { ...unavailable, message: sentence('taxonomy.exploreUnavailable') };
  }
  const chosen = promptChoiceOf(input);
  if (chosen === null) {
    return promptRefused(input, { kind: 'idea_required' });
  }
  const database = await getDb();
  if (!database.ok) {
    return { ...unavailable, message: sentence('taxonomy.exploreUnavailable') };
  }
  const prompt = await generateExplorationPrompt(database.db, chosen.choice);
  return prompt.ok
    ? { kind: 'ready', input, prompt: prompt.value, target: chosen.target }
    : promptRefused(input, prompt.error);
}

// --- The response: check, preview and confirmation --------------------------------------

/** A step of the form for a refusal of the whole response, or of its targeted proposal. */
const refusedStep = (target: string | null, message: string): ResponseState => ({
  target,
  previewed: null,
  step: { kind: 'refused', message },
});

/** The targeted proposal as it stands, or the sentence that says why it cannot be deepened (TAX-16). */
async function targetProposal(
  db: Database,
  typeId: string,
): Promise<
  Readonly<{ ok: true; proposal: TargetProposal }> | Readonly<{ ok: false; message: string }>
> {
  const type = await getType(db, typeId);
  if (type === null) {
    return { ok: false, message: sentence('taxonomy.exploreProposalGone') };
  }
  if (type.status !== 'proposed') {
    return { ok: false, message: sentence('taxonomy.exploreNotProposed') };
  }
  return { ok: true, proposal: { id: type.id, version: type.rowVersion, sheet: type.sheet } };
}

/**
 * Checks the pasted text and gives its preview (TAX-17, CA-TAX-07, CA-TAX-17): refused
 * whole with the reader's message, nothing created; otherwise each proposed type with its
 * missing elements, possible duplicates and illustration sources, beside the targeted
 * proposal as it now stands, whose version the confirmation sends back (CL-IHM-18).
 */
async function checked(db: Database, target: string | null, text: string): Promise<ResponseState> {
  const preview = await previewExplorationResponse(db, text);
  if (!preview.ok) {
    return refusedStep(target, preview.error.message);
  }
  const read = target === null ? null : await targetProposal(db, target);
  if (read?.ok === false) {
    return refusedStep(target, read.message);
  }
  const proposal = read?.proposal ?? null;
  return {
    target,
    previewed: { digest: digestOf(text), expectedVersion: proposal?.version ?? null },
    step: {
      kind: 'preview',
      preview: preview.value,
      proposal,
      chosen: [],
      failure: null,
      isChangedElsewhere: false,
    },
  };
}

/** A confirmation to show again: its target, its text and the boxes it sent ticked. */
type Retry = Pick<ResponseState, 'target'> & Readonly<{ text: string; chosen: readonly string[] }>;

/**
 * The preview read again, with the boxes kept ticked and what was refused, a stale targeted
 * proposal shown as it now stands with the version that the next attempt sends (CL-IHM-18).
 */
async function previewAgain(
  db: Database,
  retry: Retry,
  outcome: Readonly<{ failure: string | null; isChangedElsewhere: boolean }>,
): Promise<ResponseState> {
  const again = await checked(db, retry.target, retry.text);
  return again.step.kind === 'preview'
    ? { ...again, step: { ...again.step, ...outcome, chosen: retry.chosen } }
    : again;
}

/** The sentence of a confirmation refused for one of its types or for the targeted proposal's fields. */
function failureOf(
  refusal: Extract<
    ExplorationCreationRefusal,
    { kind: 'not_in_response' | 'proposal_refused' | 'invalid_fields' }
  >,
): string {
  if (refusal.kind === 'invalid_fields') {
    return sentence('taxonomy.exploreTargetRefused');
  }
  const n = formatCount(refusal.position);
  return refusal.kind === 'not_in_response'
    ? sentence('taxonomy.exploreNotInResponse', { n })
    : sentence('taxonomy.exploreNameRefused', { n });
}

/**
 * The form after a refused confirmation: the response refused whole, or a targeted proposal
 * gone or no longer proposed, back at the paste with its message, worded as the prompt's
 * refusals; otherwise the preview read again with what was refused (TAX-17, CL-IHM-18).
 */
async function refusedConfirmation(
  db: Database,
  retry: Retry,
  refusal: ExplorationCreationRefusal | DatabaseError,
): Promise<ResponseState> {
  if ('message' in refusal) {
    return refusedStep(retry.target, refusal.message);
  }
  switch (refusal.kind) {
    case 'database-not-configured': {
      return refusedStep(retry.target, sentence('taxonomy.exploreUnavailable'));
    }
    case 'no_longer_exists': {
      return refusedStep(retry.target, sentence('taxonomy.exploreProposalGone'));
    }
    case 'not_proposed': {
      return refusedStep(retry.target, sentence('taxonomy.exploreNotProposed'));
    }
    case 'changed_elsewhere': {
      return previewAgain(db, retry, { failure: null, isChangedElsewhere: true });
    }
    case 'invalid_fields':
    case 'not_in_response':
    case 'proposal_refused': {
      return previewAgain(db, retry, { failure: failureOf(refusal), isChangedElsewhere: false });
    }
  }
}

/** What the confirmation sends: the text it previewed, and the version of the proposal it showed. */
type Confirmation = Pick<ResponseState, 'target'> &
  Readonly<{ text: string; expectedVersion: number | null }>;

/**
 * Creates the ticked types and copies the picked elements into the targeted proposal, in
 * one transaction that discards the screen's draft (TAX-15, TAX-17, CL-TAX-04, CL-DSN-17,
 * CA-TAX-08): nothing is written when nothing is chosen, and a refusal met once a proposal
 * is written rolls it back.
 */
async function confirmed(
  db: Database,
  { target, text, expectedVersion }: Confirmation,
  formData: FormData,
): Promise<ResponseState> {
  const ticked = tickedPositions(formData);
  const picks = target === null ? [] : pickedElements(formData);
  const retry = { target, text, chosen: ticksAndPicks(formData) };
  if (ticked.length === 0 && picks.length === 0) {
    const nothing =
      target === null ? 'taxonomy.exploreNothingChosen' : 'taxonomy.exploreNothingChosenTargeted';
    return previewAgain(db, retry, { failure: sentence(nothing), isChangedElsewhere: false });
  }
  const aimed =
    target === null
      ? null
      : { typeId: target, expectedVersion: expectedVersion ?? UNSEEN_VERSION, picks };
  const saved = await transaction(async (tx) =>
    createFromExploration(tx, { pastedText: text, ticked, target: aimed }, discardDraft),
  );
  if (!saved.ok) {
    return refusedConfirmation(db, retry, saved.error);
  }
  const created = saved.value.created.map(({ id, name }) => ({ name, href: paths.typeSheet(id) }));
  const step = { kind: 'created', created, copied: saved.value.target !== null } as const;
  return { target, previewed: null, step };
}

/**
 * The response form of the exploration screen, one form in two steps (IHM-31, TAX-17): for
 * an open session only, it checks the pasted text and shows its preview; sent again with
 * the very text it previewed, it creates the ticked types as proposals of origin
 * exploration and copies the picked elements into the targeted proposal, discarding the
 * draft in the same transaction. A text changed since its preview is checked again, never
 * created unseen. The step travels in the form's state, which the device sends back.
 */
export async function submitResponse(
  previous: ResponseState,
  formData: FormData,
): Promise<ResponseState> {
  const carried = CARRIED_STEP.parse(previous);
  const { target } = carried;
  const db = await sessionDatabase();
  if (db === null) {
    return refusedStep(target, sentence('taxonomy.exploreUnavailable'));
  }
  const pasted = formData.get(FIELD.text);
  const text = typeof pasted === 'string' ? pasted : '';
  const { previewed } = carried;
  return previewed?.digest === digestOf(text)
    ? confirmed(db, { target, text, expectedVersion: previewed.expectedVersion }, formData)
    : checked(db, target, text);
}
