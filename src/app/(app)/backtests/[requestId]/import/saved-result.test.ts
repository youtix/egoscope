import { beforeEach, describe, expect, it } from 'vitest';

import { forgetSave, rememberSave, savedResult } from './saved-result';

import type { SavedResult } from './saved-result';

const REQUEST_ID = 7;
const OTHER_REQUEST_ID = 8;
const IMPORT_ID = 41;
const LATER_IMPORT_ID = 42;
const RESULT: SavedResult = { correctionText: 'Correct event 3.', notRecordedCount: 2 };
const LATER_RESULT: SavedResult = { correctionText: undefined, notRecordedCount: 0 };

const SUMMARY = { requestId: REQUEST_ID, importId: IMPORT_ID };

describe('the memory of the tab for a saved result', () => {
  beforeEach(() => {
    forgetSave();
  });

  it('gives nothing when no save was sent', () => {
    expect(savedResult(SUMMARY)).toBeNull();
  });

  it('[CL-IMP-04] [IMP-37] gives the two values to the first summary of the request, again at each render', () => {
    rememberSave(REQUEST_ID, RESULT);

    expect(savedResult(SUMMARY)).toStrictEqual({
      correctionText: 'Correct event 3.',
      notRecordedCount: 2,
    });
    expect(savedResult(SUMMARY)).toStrictEqual(RESULT);
  });

  it('[CL-IMP-04] [IMP-37] gives nothing to another import of the request once the first summary read them', () => {
    rememberSave(REQUEST_ID, RESULT);
    savedResult(SUMMARY);

    expect(savedResult({ requestId: REQUEST_ID, importId: LATER_IMPORT_ID })).toBeNull();
    expect(savedResult(SUMMARY)).toStrictEqual(RESULT);
  });

  it('[CL-IMP-04] [IMP-37] gives nothing to another request, before and after the first read, and stays as it was', () => {
    rememberSave(REQUEST_ID, RESULT);

    expect(savedResult({ requestId: OTHER_REQUEST_ID, importId: LATER_IMPORT_ID })).toBeNull();
    expect(savedResult(SUMMARY)).toStrictEqual(RESULT);
    expect(savedResult({ requestId: OTHER_REQUEST_ID, importId: IMPORT_ID })).toBeNull();
    expect(savedResult(SUMMARY)).toStrictEqual(RESULT);
  });

  it('[CL-IMP-04] [IMP-37] keeps the values of the last save alone, for the next summary to read', () => {
    rememberSave(REQUEST_ID, RESULT);
    savedResult(SUMMARY);
    rememberSave(REQUEST_ID, LATER_RESULT);

    expect(savedResult({ requestId: REQUEST_ID, importId: LATER_IMPORT_ID })).toStrictEqual(
      LATER_RESULT,
    );
    expect(savedResult(SUMMARY)).toBeNull();
  });

  it('[CL-IMP-04] [IMP-37] forgets the values, read or not', () => {
    rememberSave(REQUEST_ID, RESULT);
    forgetSave();
    expect(savedResult(SUMMARY)).toBeNull();

    rememberSave(REQUEST_ID, RESULT);
    savedResult(SUMMARY);
    forgetSave();
    expect(savedResult(SUMMARY)).toBeNull();
  });
});
