import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import { classificationInstructions, INSTRUCTIONS_VERSION } from '@/lib/ai-exchange';
import { createTestDatabase } from '@/lib/db';
import { setParam } from '@/lib/params';
import { DATABASE_TEST_TIMEOUT_MS } from '@/lib/testing';

import { instructions, pageOf, pageWindow } from './queries';

import type { Database } from '@/lib/db';

// Values of the two parameters that differ from their defaults (200 characters, 72 hours).
const DESCRIPTION_LENGTH = 150;
const WINDOW_HOURS = 48;
const PAGE_SIZE = 10;

describe(
  'the reads of the instructions and the paging',
  { timeout: DATABASE_TEST_TIMEOUT_MS },
  () => {
    let db: Database;

    beforeEach(async () => {
      const database = await createTestDatabase();
      onTestFinished(database.close);
      ({ db } = database);
    }, DATABASE_TEST_TIMEOUT_MS);

    it('[DET-23] [IHM-71] gives the instructions written with the current parameters, and their version', async () => {
      await db.transaction(async (tx) => {
        await setParam(tx, {
          key: 'events.maxDescriptionLength',
          value: DESCRIPTION_LENGTH,
          expectedVersion: 0,
        });
        await setParam(tx, {
          key: 'detection.groupingWindowHours',
          value: WINDOW_HOURS,
          expectedVersion: 0,
        });
      });

      const read = await instructions(db);

      expect(read).toStrictEqual({
        text: classificationInstructions({
          maxDescriptionLength: DESCRIPTION_LENGTH,
          groupingWindowHours: WINDOW_HOURS,
        }),
        version: INSTRUCTIONS_VERSION,
      });
      expect(read.text).toContain('150');
      expect(read.text).toContain('48 hours');
    });

    it('[IHM-18] reads display.listPageSize rows a page, and one more to tell whether a page follows', async () => {
      await db.transaction(async (tx) =>
        setParam(tx, { key: 'display.listPageSize', value: PAGE_SIZE, expectedVersion: 0 }),
      );

      await expect(pageWindow(db, 3)).resolves.toStrictEqual({
        page: 3,
        size: PAGE_SIZE,
        limit: 11,
        offset: 20,
      });
      await expect(pageWindow(db, 1)).resolves.toMatchObject({ page: 1, offset: 0 });
    });

    it('[IHM-18] reads the first page for a page left out, below 1 or not a whole number', async () => {
      const pages = await Promise.all(
        [undefined, 0, -2, 1.5, NaN].map(async (page) => pageWindow(db, page)),
      );

      expect(pages).toStrictEqual(
        Array.from({ length: 5 }, () => ({ page: 1, size: 50, limit: 51, offset: 0 })),
      );
    });

    it('[IHM-18] keeps the rows of the page and says whether another follows', () => {
      const window = { page: 2, size: 2, limit: 3, offset: 2 };

      expect(pageOf(['a', 'b', 'c'], window)).toStrictEqual({
        items: ['a', 'b'],
        page: 2,
        hasNextPage: true,
      });
      expect(pageOf(['a', 'b'], window)).toStrictEqual({
        items: ['a', 'b'],
        page: 2,
        hasNextPage: false,
      });
    });
  },
);
