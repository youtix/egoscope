// What a save leaves out of a correction because the owner left it as the form shows it
// (IMP-32, CL-IMP-31). A plain module, so that its comparisons are tested apart.
import type { DateFields, SourceFields } from './historical-edit-fields';
import type { HistoricalCorrection, TypedDate, TypedSource } from '@/lib/imports';

/** The public date and the sources of a historical event as its form shows them now. */
export type ShownDates = Readonly<{ publicDate: DateFields; sources: readonly SourceFields[] }>;

/** Whether a typed date is the one that the form showed, as the owner left it. */
function isShownDate(typed: TypedDate, shown: DateFields): boolean {
  return (
    typed.on === shown.on &&
    (typed.time ?? '') === shown.time &&
    (typed.timeZone ?? '') === shown.zone
  );
}

/** Whether a typed source is the one that the form showed in its row, as the owner left it. */
function isShownSource(typed: TypedSource, shown: SourceFields | undefined): boolean {
  return (
    shown?.url === typed.url &&
    (typed.outlet ?? '') === shown.outlet &&
    (typed.title ?? '') === shown.title &&
    isShownDate(typed.publication, shown.published)
  );
}

/** Whether the typed sources are those that the form showed, every row as it was, in its order. */
function areShownSources(typed: readonly TypedSource[], shown: readonly SourceFields[]): boolean {
  return (
    typed.length === shown.length &&
    typed.every((source, index) => isShownSource(source, shown[index]))
  );
}

/**
 * The correction without its public date, or without its sources, when the owner left
 * them as the form shows them (IMP-32, CL-IMP-31): a field left out keeps its stored
 * value, its instant and offset included, which the form cannot always name, such as a
 * time written with seconds. `shown` is null for an event that has no such fields.
 */
export function leftAsShown(
  correction: HistoricalCorrection,
  shown: ShownDates | null,
): HistoricalCorrection {
  if (shown === null) {
    return correction;
  }
  const { publicDate, sources, ...rest } = correction;
  const isDateChanged = publicDate !== undefined && !isShownDate(publicDate, shown.publicDate);
  const areSourcesChanged = sources !== undefined && !areShownSources(sources, shown.sources);
  return {
    ...rest,
    ...(isDateChanged && { publicDate }),
    ...(areSourcesChanged && { sources }),
  };
}
