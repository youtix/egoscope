import { isLotActive } from '@/lib/navigation';

// An identifier of an `alert_sheets` row, the number of the sheet: a whole number of at least
// 1, which its integer identity column holds up to 2^31 - 1; any other text names no sheet.
const SHEET_ID = /^[1-9]\d{0,9}$/u;
const MAX_SHEET_ID = 2_147_483_647;

/**
 * The alert sheet that `segment`, the route's parameter, names, or null when no sheet can
 * have that number, which the page answers as a missing object (CL-IHM-19).
 */
export function sheetIdOf(segment: string): number | null {
  const id = SHEET_ID.test(segment) ? Number(segment) : null;
  return id !== null && id <= MAX_SHEET_ID ? id : null;
}

/**
 * The alert sheet that the address of the page names, or null when the screen is not served
 * (the lot is 1, IHM-16) or no sheet can have that number (CL-IHM-19). The lot is judged
 * before the parameters are read, so that the page answers its missing status at once.
 */
export async function requestedSheetId(
  params: Promise<Readonly<{ sheetId: string }>>,
): Promise<number | null> {
  if (!isLotActive(2)) {
    return null;
  }
  const { sheetId } = await params;
  return sheetIdOf(sheetId);
}
