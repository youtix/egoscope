import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { NotKeptOffline } from './not-kept-offline';

describe('NotKeptOffline', () => {
  it('[IHM-57] [CL-IHM-15] writes the mark, hidden from the owner, that has the worker delete the copy of its screen, as the worker looks for it', () => {
    expect(renderToStaticMarkup(<NotKeptOffline />)).toBe(
      '<span hidden="" data-egoscope-not-kept=""></span>',
    );
  });
});
