import { describe, expect, it } from 'vitest';

import { notYetImplemented } from './not-yet-implemented';

describe('the handler of a task not built yet', () => {
  it('[TRV-26] ends its run as failed, never as a success that did nothing', async () => {
    expect(await notYetImplemented()).toStrictEqual({ kind: 'done', result: 'failed' });
  });
});
