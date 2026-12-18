'use client';

import { CONTROL_CLASSES } from './control-styles';
import { useFieldControl } from './form-context';
import { ChevronIcon } from './icons';

import type { ReactNode } from 'react';

/** One choice of a list: the value sent, and the words shown. */
export type SelectOption = Readonly<{ value: string; label: string }>;

export type SelectProps = Readonly<{
  options: readonly SelectOption[];
  /** The value chosen at first, such as the one stored. */
  defaultValue?: string;
  /**
   * Told the value of each new choice, for a screen that shows what follows from it
   * before the form is sent, such as the announcement of a new time zone (TRV-27).
   */
  onValueChange?: (value: string) => void;
}>;

/**
 * A choice in a list, the phone's own picker, labeled and described by the
 * FormField around it (IHM-62); `onValueChange` hears each choice as it is made.
 */
export function Select({ options, defaultValue, onValueChange }: SelectProps): ReactNode {
  const control = useFieldControl('Select');
  return (
    <div className="relative">
      <select
        {...control}
        defaultValue={defaultValue}
        onChange={(event) => onValueChange?.(event.currentTarget.value)}
        className={`${CONTROL_CLASSES} appearance-none pr-10`}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-ink-muted">
        <ChevronIcon />
      </span>
    </div>
  );
}
