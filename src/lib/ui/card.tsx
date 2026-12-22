import { Heading } from './heading';

import type { HeadingLevel } from './heading';
import type { ReactElement, ReactNode } from 'react';

export type CardProps = Readonly<{
  /**
   * The card's title: a text, or an element that holds the `GlossaryTerm` of a term of
   * glossary section 7.7, which opens its definition (IHM-15). Never `null` nor `false`,
   * which would leave an empty heading: a card without a title leaves it out.
   */
  title?: string | ReactElement;
  /** The level of the title in the screen's outline. */
  headingLevel?: HeadingLevel;
  children: ReactNode;
  /** The card's actions, under its content. */
  actions?: ReactNode;
}>;

/**
 * A block of related content on a raised surface, such as one block of a player's
 * page (IHM-22), titled so that screen readers can jump between blocks (IHM-61).
 */
export function Card({ title, headingLevel = 'h2', children, actions }: CardProps): ReactNode {
  return (
    <div className="flex min-w-0 flex-col gap-4 rounded-xl border border-line bg-surface p-4 sm:p-6">
      {title !== undefined && (
        <Heading level={headingLevel} className="text-lg leading-snug font-semibold">
          {title}
        </Heading>
      )}
      {children}
      {actions !== undefined && <div className="flex flex-wrap gap-3">{actions}</div>}
    </div>
  );
}
