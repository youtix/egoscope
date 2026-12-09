import type { ReactNode } from 'react';

/** One fact of a profile: its label, plain or a glossary term that opens its definition, and its value. */
export type Fact = Readonly<{ key: string; term: ReactNode; details: ReactNode }>;

/**
 * The facts of a part of the profile detail, laid out as the design system's definition
 * list lays out a record (IHM-60): each label above its value on a phone, beside it on a
 * wide screen, with values that wrap. A label may be a glossary term, which the
 * definition list does not take (IHM-15).
 */
export function Facts({ facts }: Readonly<{ facts: readonly Fact[] }>): ReactNode {
  return (
    <dl className="flex flex-col gap-3">
      {facts.map((fact) => (
        <div
          key={fact.key}
          className="flex flex-col gap-0.5 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] sm:gap-4"
        >
          <dt className="text-sm font-medium text-ink-muted sm:text-base">{fact.term}</dt>
          <dd className="flex min-w-0 flex-col gap-1">{fact.details}</dd>
        </div>
      ))}
    </dl>
  );
}
