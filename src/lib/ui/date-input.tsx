'use client';

import { CONTROL_CLASSES } from './control-styles';
import { useFieldControl } from './form-context';

import type { ReactNode } from 'react';

export type DateInputProps = Readonly<{
  /** The date the field starts with, written `YYYY-MM-DD`, or `''` for none. */
  defaultValue?: string;
}>;

// The text control's classes, the date aligned to the left: Safari on iOS centers
// it otherwise. Their `block` and touch height also give an empty field there the
// height that Safari leaves it without.
const DATE_CLASSES = `${CONTROL_CLASSES} [&::-webkit-date-and-time-value]:text-left`;

/**
 * A calendar date field, the device's own date picker, labeled and described by
 * the FormField around it (IHM-62). The device writes the date inside the field
 * in its own format; the server receives `YYYY-MM-DD` whatever the device shows,
 * or an empty value when the field is empty or incomplete.
 */
export function DateInput({ defaultValue }: DateInputProps): ReactNode {
  const control = useFieldControl('DateInput');
  return <input {...control} type="date" defaultValue={defaultValue} className={DATE_CLASSES} />;
}
