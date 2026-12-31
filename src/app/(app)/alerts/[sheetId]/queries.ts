import 'server-only';

import { get } from '@/lib/alerts';
import { getParam } from '@/lib/params';
import { getCase } from '@/lib/sensitivity';
import { trackedCase } from '@/lib/tracking';

import { frozenFactsOf } from './profile-facts';

import type { OutcomeView } from './sheet-outcome';
import type { SensitivitySectionView } from './sheet-sensitivity';
import type { AlertSheetDetail, SheetOutcome } from '@/lib/alerts';
import type { Database } from '@/lib/db';

/** What the page of an alert sheet shows: the sheet, its sections with the facts of their frozen profiles, its outcomes with their live cases, and the owner's zone. */
export type AlertSheetView = Readonly<{
  sheet: AlertSheetDetail;
  sections: readonly SensitivitySectionView[];
  outcomes: readonly OutcomeView[];
  zone: string;
}>;

/** An outcome with its case and the tracking of that case, each read once, or neither for an event that has no case (C-43). */
async function outcomeView(db: Database, outcome: SheetOutcome): Promise<OutcomeView> {
  const { caseId } = outcome;
  if (caseId === null) {
    return { outcome, caseDetail: null, trackedCase: null };
  }
  const [caseDetail, tracked] = await Promise.all([getCase(db, caseId), trackedCase(db, caseId)]);
  return { outcome, caseDetail, trackedCase: tracked };
}

/**
 * The view of the alert sheet `sheetId`, or null when no sheet has that number (IHM-34,
 * ALE-09, ALE-19, ALE-27, CL-IHM-19): the sheet as `@/lib/alerts` reads it, composed with the
 * live case of each outcome and its tracking, which `alerts` may not read (C-43).
 */
export async function readAlertSheet(
  db: Database,
  sheetId: number,
): Promise<AlertSheetView | null> {
  const found = await get(db, sheetId);
  if (!found.ok) {
    return null;
  }
  const sheet = found.value;
  return {
    sheet,
    sections: sheet.sections.map((section) => ({ section, facts: frozenFactsOf(section.profile) })),
    outcomes: await Promise.all(sheet.outcomes.map(async (outcome) => outcomeView(db, outcome))),
    zone: await getParam(db, 'display.timeZone'),
  };
}
