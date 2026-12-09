// The reads of the detection screens that stand on their own: the model instructions
// with their version (DET-23, IHM-71), and the paging that every list of the module
// follows (IHM-18). The detected events sit in detected-events.ts, the fate of each
// article and the not-relevant articles in article-fate.ts, split from this file for
// its size.
import 'server-only';

import { classificationInstructions, INSTRUCTIONS_VERSION } from '@/lib/ai-exchange';
import { getParam, getParams } from '@/lib/params';

import type { Database, Transaction } from '@/lib/db';

export type Reader = Database | Transaction;

const FIRST_PAGE = 1;

/** The model instructions as the instructions screen shows them, read only (DET-23, IHM-71). */
export type ModelInstructions = Readonly<{ text: string; version: string }>;

/** A page of a detection list, and whether another follows (IHM-18). */
export type DetectionListPage<T> = Readonly<{
  items: readonly T[];
  page: number;
  hasNextPage: boolean;
}>;

/** Where a page of a list starts and how many rows it reads: one more than it shows. */
export type PageWindow = Readonly<{ page: number; size: number; limit: number; offset: number }>;

/**
 * The classification instructions that the model receives, written with the current
 * `events.maxDescriptionLength` and `detection.groupingWindowHours`, and their version
 * (DET-20, DET-23, DSN-20, IHM-71). One statement.
 */
export async function instructions(db: Reader): Promise<ModelInstructions> {
  const params = await getParams(db);
  const text = classificationInstructions({
    maxDescriptionLength: params.get('events.maxDescriptionLength'),
    groupingWindowHours: params.get('detection.groupingWindowHours'),
  });
  return { text, version: INSTRUCTIONS_VERSION };
}

/**
 * The window of the page `page` of a list, `display.listPageSize` rows a page: the first
 * page when `page` is left out or not a whole number of at least 1 (IHM-18).
 */
export async function pageWindow(db: Reader, page: number | undefined): Promise<PageWindow> {
  const number =
    page !== undefined && Number.isSafeInteger(page) && page >= FIRST_PAGE ? page : FIRST_PAGE;
  const size = await getParam(db, 'display.listPageSize');
  return { page: number, size, limit: size + 1, offset: (number - FIRST_PAGE) * size };
}

/** The page that the rows read through `window` give, without its extra row (IHM-18). */
export function pageOf<T>(rows: readonly T[], window: PageWindow): DetectionListPage<T> {
  return {
    items: rows.slice(0, window.size),
    page: window.page,
    hasNextPage: rows.length > window.size,
  };
}
