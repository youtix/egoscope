import { describe, expect, it } from 'vitest';

import repository from '@data/project/repository.json';

import { documentationAddress } from './documentation-address';

describe('documentationAddress', () => {
  it('[TRV-79] points to the docs/guide folder of the repository whose address the data file gives', () => {
    expect(documentationAddress()).toBe(`${repository.url}/tree/main/docs/guide`);
  });

  it('[TRV-79] is an address on the web, which opens outside the app', () => {
    expect(new URL(documentationAddress()).protocol).toBe('https:');
  });
});
