import { FilterForm } from './filter-form';

import type { FilterFormProps } from './filter-form';
import type { ReactNode } from 'react';

/** One item of a list: its key, and what the screen shows of it. */
export type ListItem = Readonly<{ key: string; content: ReactNode }>;

export type PagedListProps<T extends string> = Readonly<{
  /** What the list holds, which names it for screen readers. */
  label: string;
  /**
   * The filter of the list: its state, and the search by player or type name where
   * the list can be long (IHM-18), on the path of the screen.
   */
  filter: Omit<FilterFormProps<T>, 'label'>;
  /** The items of the slice shown. */
  items: readonly ListItem[];
  /** What shows instead of an empty slice, which says why and how to fill it (IHM-56). */
  emptyState: ReactNode;
  /** The move to the other slices, when there are any. */
  pagination?: ReactNode;
}>;

/**
 * A long list, loaded by slices, filtered by state and searched by name (IHM-18):
 * its filter is the screen's FilterForm, a form of the screen's own address, so a
 * filtered slice can be reloaded, shared and reached with the back button, and it
 * works before the page's code has loaded. The filter applies on its button, never
 * on its own while the owner is still choosing.
 */
export function PagedList<T extends string>({
  label,
  filter,
  items,
  emptyState,
  pagination,
}: PagedListProps<T>): ReactNode {
  return (
    <div className="flex flex-col gap-4">
      <FilterForm label={label} {...filter} />
      {items.length === 0 ? (
        emptyState
      ) : (
        <ul aria-label={label} className="flex flex-col gap-3">
          {items.map((item) => (
            <li key={item.key}>{item.content}</li>
          ))}
        </ul>
      )}
      {pagination}
    </div>
  );
}
