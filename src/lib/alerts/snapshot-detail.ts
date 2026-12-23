// The section freeze and the snapshots it writes (ALE-05, ALE-09, ALE-11, ALE-12, ALE-14,
// ALE-19, CL-ALE-09, CL-ALE-27): a section of a sheet freezes the player's profile and the general
// trend of its type exactly as the profiles give them in their default view, with the
// detail that the sheet shows beside their values, or waits for its values while the
// profile of a player who has none yet is being computed.
import 'server-only';

import { coverage, coverageWarning, plannedEnds } from '@/lib/backtests';
import { alertSheetSections, alertSheetSnapshots } from '@/lib/db';
import { getProfile, getTrend, isRecalculating } from '@/lib/sensitivity';

import type { AlertSheetSectionRow, NewAlertSheetSnapshotRow } from './types';
import type { CoverageWarningKind } from '@/lib/backtests';
import type { Transaction } from '@/lib/db';
import type { CalculationValues, ProfileDetail, TrendSummary } from '@/lib/sensitivity';

/**
 * The detail of a frozen snapshot (ALE-09, ALE-14, SEN-46), what the sheet shows beside
 * its values: the reasons its confidence stepped down, its cases resting on an earlier
 * type sheet version, its notices and warnings, its exclusion reasons, and whether the
 * player's coverage leaves the profile incomplete, never so for a trend.
 */
export type SnapshotDetail = Readonly<{
  confidenceStepDownReasons: CalculationValues['confidenceStepDownReasons'];
  earlierVersionCaseCount: number;
  notices: ProfileDetail['notices'];
  warnings: ProfileDetail['warnings'];
  excludedReasons: CalculationValues['reasons']['excluded'];
  isIncomplete: boolean;
}>;

/** The values that a profile and a trend snapshot share (ALE-09, ALE-11). */
function sharedColumnsOf(values: CalculationValues) {
  return {
    meanGap: values.gaps.meanGap,
    rangeLow: values.gaps.rangeLow,
    rangeHigh: values.gaps.rangeHigh,
    validCount: values.tally.validCount,
    verdictLevel: values.verdict.level,
    verdictDirection: values.verdict.direction,
    profileConfidence: values.profileConfidence,
    computedAt: new Date(values.computedAt),
  };
}

/**
 * The snapshot of the player's profile that the section `sectionId` freezes (ALE-09,
 * ALE-14, ALE-19), its values exactly as `profile` gives them, `isIncomplete` saying
 * whether his coverage leaves it incomplete.
 */
function profileSnapshotRow(
  sectionId: number,
  profile: ProfileDetail,
  isIncomplete: boolean,
): NewAlertSheetSnapshotRow {
  const { values } = profile;
  const detail: SnapshotDetail = {
    confidenceStepDownReasons: values.confidenceStepDownReasons,
    earlierVersionCaseCount: profile.earlierVersionCaseCount,
    notices: profile.notices,
    warnings: profile.warnings,
    excludedReasons: values.reasons.excluded,
    isIncomplete,
  };
  return {
    alertSheetSectionId: sectionId,
    kind: 'profile',
    ...sharedColumnsOf(values),
    historicalCount: values.tally.historicalValidCount,
    trackedCount: values.tally.trackedValidCount,
    excludedCount: values.tally.excludedCount,
    fragile: values.isFragile,
    validCaseThreshold: values.validCaseThreshold,
    detail,
  };
}

/**
 * The snapshot of the type's general trend that the section `sectionId` freezes (ALE-11,
 * ALE-12, ALE-19), its values exactly as `trend` gives them, with its distinct players;
 * the counts and marks that only a player's profile has stay empty.
 */
function trendSnapshotRow(sectionId: number, trend: TrendSummary): NewAlertSheetSnapshotRow {
  const { values } = trend;
  const detail: SnapshotDetail = {
    confidenceStepDownReasons: values.confidenceStepDownReasons,
    earlierVersionCaseCount: trend.earlierVersionCaseCount,
    notices: trend.notices,
    warnings: trend.warnings,
    excludedReasons: values.reasons.excluded,
    isIncomplete: false,
  };
  return {
    alertSheetSectionId: sectionId,
    kind: 'trend',
    ...sharedColumnsOf(values),
    playerCount: trend.distinctPlayerCount,
    historicalCount: null,
    trackedCount: null,
    excludedCount: null,
    fragile: null,
    validCaseThreshold: null,
    detail,
  };
}

/** The coverage warning of the player's profile of the type (ALE-14, SEN-46), none for a type his coverage never lists. */
async function coverageWarningOf(
  tx: Transaction,
  playerId: string,
  eventTypeId: string,
): Promise<CoverageWarningKind | null> {
  const entries = await coverage(tx, playerId);
  const ends = await plannedEnds(tx, playerId);
  const entry = entries.find((candidate) => candidate.eventTypeId === eventTypeId);
  return coverageWarning(entry, ends.get(eventTypeId));
}

/**
 * The notice of a frozen section (ALE-05, SEN-36, CL-ALE-27): "recalculation in
 * progress" beside the last complete values; "no measured case for this type yet" without
 * a profile, or with one that counts no measured case, valid or excluded.
 */
function noticeOf(profile: ProfileDetail | null): AlertSheetSectionRow['profileStatusNotice'] {
  if (profile === null) {
    return 'no_measured_case_yet';
  }
  if (profile.notices.includes('recalculating')) {
    return 'recalculation_in_progress';
  }
  const { validCount, excludedCount } = profile.values.tally;
  return validCount + excludedCount === 0 ? 'no_measured_case_yet' : null;
}

/** The section a sheet gains: its sheet, kind, type, the player whose profile it freezes, and the instant. */
export type NewSection = Readonly<{
  alertSheetId: number;
  kind: AlertSheetSectionRow['kind'];
  eventTypeId: string;
  playerId: string;
  at: Date;
}>;

/**
 * Writes the section `section` and freezes it at its instant (ALE-05, ALE-09, ALE-11,
 * ALE-13, ALE-14, ALE-19, CL-ALE-27): pending exactly when the player has no profile of the
 * type and a recalculation is requested or running, with no snapshot until its values enter;
 * frozen otherwise, with the default-view profile and trend read in `tx`, an inconclusive
 * profile included, "type not covered" from his coverage and the notice that noticeOf gives.
 * Gives the section's id and state.
 */
export async function freezeSection(
  tx: Transaction,
  section: NewSection,
): Promise<Pick<AlertSheetSectionRow, 'id' | 'profileState'>> {
  const { playerId, eventTypeId, at } = section;
  const profile = await getProfile(tx, { playerId, eventTypeId });
  const isPending = profile === null && (await isRecalculating(tx, playerId, eventTypeId));
  const warning = await coverageWarningOf(tx, playerId, eventTypeId);
  const written = await tx
    .insert(alertSheetSections)
    .values({
      alertSheetId: section.alertSheetId,
      kind: section.kind,
      eventTypeId,
      addedAt: at,
      profileState: isPending ? 'pending' : 'frozen',
      frozenAt: isPending ? null : at,
      profileStatusNotice: isPending ? null : noticeOf(profile),
      typeNotCovered: warning === 'type_not_covered',
    })
    .returning({ id: alertSheetSections.id, profileState: alertSheetSections.profileState });
  const trend = isPending ? null : (profile?.trend ?? (await getTrend(tx, { eventTypeId })));
  const rows = written.flatMap(({ id }) => [
    ...(profile === null
      ? []
      : [profileSnapshotRow(id, profile, warning === 'incomplete_profile')]),
    ...(trend === null ? [] : [trendSnapshotRow(id, trend)]),
  ]);
  if (rows.length > 0) {
    await tx.insert(alertSheetSnapshots).values(rows);
  }
  const [frozen] = written;
  if (frozen === undefined) {
    throw new Error('The section written is missing');
  }
  return frozen;
}
