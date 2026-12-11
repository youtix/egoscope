/**
 * What chooses and bounds the control of a parameter's value (TRV-34, CL-TRV-16): the
 * kind of value and the bounds that its kind holds, inclusive, as plain data that a
 * Server Component hands to a Client Component. The texts stay in the row's facts (its
 * unit, allowed values and label), so it carries none. A number is an integer unless a
 * step is given; `parse` stays the only judge of a value.
 */
export type ValueInput =
  /** A whole number from `min` to `max`. */
  | Readonly<{ kind: 'integer'; min: number; max: number }>
  /** A number from `min` to `max` that is a whole multiple of `step`. */
  | Readonly<{ kind: 'decimal'; min: number; max: number; step: number }>
  /** A switch, on or off. */
  | Readonly<{ kind: 'toggle' }>
  /** One of the stored codes of `options`, each shown by its label, in their order. */
  | Readonly<{ kind: 'choice'; options: readonly Readonly<{ code: string; label: string }>[] }>
  /** A time of day, HH:MM. */
  | Readonly<{ kind: 'time_of_day' }>
  /** From `minCount` to `maxCount` distinct times of day, at least `gapMinutes` apart. */
  | Readonly<{ kind: 'times_of_day'; minCount: number; maxCount: number; gapMinutes: number }>
  /** A range of the day, from a start to an end, HH:MM each. */
  | Readonly<{ kind: 'time_range' }>
  /** From 1 to `maxCount` whole minutes, strictly increasing, each 1 to `eachMax`. */
  | Readonly<{ kind: 'increasing_minutes'; maxCount: number; eachMax: number }>
  /** Up to `maxCount` distinct domain names. */
  | Readonly<{ kind: 'domain_list'; maxCount: number }>
  /**
   * A model identifier without spaces. `maxLength` counts code points, as `parse` does:
   * it is no HTML `maxlength`, which counts UTF-16 units and would cut a text that the
   * registry accepts.
   */
  | Readonly<{ kind: 'model_id'; maxLength: number }>
  /** A zone of the IANA time-zone database. */
  | Readonly<{ kind: 'time_zone' }>
  /**
   * No address, or an https address. `maxLength` counts code points, as `parse` does:
   * it is no HTML `maxlength`, which counts UTF-16 units and would cut a text that the
   * registry accepts.
   */
  | Readonly<{ kind: 'optional_https_address'; maxLength: number }>
  /** A quota limit: unset until entered, then a whole number from `min` to `max`. */
  | Readonly<{ kind: 'quota_limit'; min: number; max: number }>;
