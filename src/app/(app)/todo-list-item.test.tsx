import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { paths } from '@/lib/navigation';

import { ItemLink } from './todo-list-item';

describe('the link of a to-do item', () => {
  it('[IHM-20] opens the screen of its item, named by the words of the item', () => {
    render(<ItemLink href={paths.status()} text="Backup failed" />);

    expect(screen.getByRole('link', { name: 'Backup failed' })).toHaveAttribute('href', '/status');
  });
});
