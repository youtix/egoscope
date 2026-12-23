import { TextLink } from '@/lib/ui';

import type { EpochMs } from '@/lib/time';
import type { Href } from '@/lib/ui';
import type { ReactNode } from 'react';

/** What every item is written with: the instant of the read, the owner's zone and the team names. */
export type ItemContext = Readonly<{
  at: EpochMs;
  zone: string;
  teamNames: ReadonlyMap<number, string>;
}>;

export type ItemProps<T> = Readonly<{ item: T; context: ItemContext }>;

/** An item's link to its screen, the first line of the item. */
export function ItemLink<T extends string>({
  href,
  text,
}: Readonly<{ href: Href<T>; text: string }>): ReactNode {
  return (
    <span className="font-semibold">
      <TextLink href={href} label={text} />
    </span>
  );
}
