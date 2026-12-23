'use server';

import { redirect } from 'next/navigation';

import { requireSession } from '@/lib/auth';
import { getDb } from '@/lib/db';
import { paths } from '@/lib/navigation';
import { sentence } from '@/lib/wording';

import { checkChoice, chosenAddress, refusalSentence } from './merge-choice';
import { choiceFromForm } from './merge-fields';

import type { ChoiceState } from './merge-fields';

/**
 * The first step of a merge (TAX-27, CL-TAX-20): checks the session first, since a Server
 * Action is a public endpoint (TRV-58; a device without one goes back to the screen, whose
 * guard sends it to the login page), then the choice that the form sends, on the database,
 * by the same `checkChoice` as the page. A choice that holds goes to its address, where the
 * page reads the chosen types; a refused one comes back to the form, which keeps the owner's
 * input, with its reason. Writes nothing.
 */
export async function chooseTypes(
  _previous: ChoiceState,
  formData: FormData,
): Promise<ChoiceState> {
  const session = await requireSession(paths.mergeTypes());
  if (!session.ok) {
    redirect(paths.mergeTypes());
  }
  const choice = choiceFromForm(formData);
  const database = await getDb();
  if (!database.ok) {
    return { message: sentence('taxonomy.mergeCheckUnavailable') };
  }
  const checked = await checkChoice(database.db, choice);
  if (!checked.ok) {
    return { message: refusalSentence(checked.error) };
  }
  redirect(chosenAddress(checked.value));
}
