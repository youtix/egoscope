import 'server-only';

import { paths } from '@/lib/navigation';
import { formatInstant } from '@/lib/time';
import { Badge, Card, DefinitionList, GlossaryTerm, TextLink } from '@/lib/ui';
import { sentence, valueLabel } from '@/lib/wording';

import { restoreDefault, saveParameter } from './actions';
import { ParameterEditor } from './parameter-editor';

import type { ParameterGroup, ParametersScreen } from './queries';
import type { EditScreen, ParameterKey, RegistryRow, Setting, SpecFile } from '@/lib/params';
import type { DefinitionItem } from '@/lib/ui';
import type { DefinedTerm, SentenceKey } from '@/lib/wording';
import type { Route } from 'next';
import type { ReactNode } from 'react';

type ParameterListProps = Readonly<{ screen: ParametersScreen }>;

/** A row of the registry that this screen edits: it holds a value, set here (CL-IHM-23). */
type EditableRow = Extract<RegistryRow, Readonly<{ setting: Setting }>>;

/** The heading of each owning spec file, the name that module map section 1.1 gives it. */
const FILE_NAMES = {
  '01': 'crossCutting.parametersFile01',
  '02': 'crossCutting.parametersFile02',
  '03': 'crossCutting.parametersFile03',
  '04': 'crossCutting.parametersFile04',
  '05': 'crossCutting.parametersFile05',
  '06': 'crossCutting.parametersFile06',
  '07': 'crossCutting.parametersFile07',
  '08': 'crossCutting.parametersFile08',
  '09': 'crossCutting.parametersFile09',
  '10': 'crossCutting.parametersFile10',
  '11': 'crossCutting.parametersFile11',
  '12': 'crossCutting.parametersFile12',
  '13': 'crossCutting.parametersFile13',
  '14': 'crossCutting.parametersFile14',
} as const satisfies Readonly<Record<SpecFile, SentenceKey>>;

/** The screen where a value edited elsewhere is set, and the name of its section (CL-IHM-23). */
const EDIT_SCREENS = {
  '/settings/display': { href: paths.display(), section: 'interface.display' },
  '/types': { href: paths.types(), section: 'interface.types' },
} as const satisfies Readonly<Record<EditScreen, Readonly<{ href: Route; section: SentenceKey }>>>;

/** The parameters whose name is the label of a term of glossary section 7.7 (IHM-15). */
const TERMS: Readonly<Partial<Record<ParameterKey, DefinedTerm>>> = {
  'notifications.quietHours': 'quietHours',
};

/**
 * The consequence of a change of a parameter that influences calculations, by owning file:
 * the validation table recalculated for file 10, all profiles for 07 and 08 (IHM-37,
 * CL-IHM-12).
 */
function consequenceOf(row: RegistryRow): string | undefined {
  if (!row.affectsCalculations) {
    return undefined;
  }
  return sentence(
    row.file === '10'
      ? 'crossCutting.parametersRecalculatesValidationTable'
      : 'crossCutting.parametersRecalculatesProfiles',
  );
}

/** The value in force and the default of a parameter that holds a value; a quota limit may have neither yet. */
function valueFacts(row: RegistryRow): readonly DefinitionItem[] {
  const { setting } = row;
  if (setting === null) {
    return [];
  }
  return [
    {
      term: sentence('crossCutting.parametersCurrentValue'),
      details:
        setting.value === null
          ? sentence('crossCutting.quotaLimitNotEntered', { limit: row.label })
          : setting.written,
    },
    {
      term: sentence('crossCutting.parametersDefault'),
      details:
        setting.defaultValue === null
          ? sentence('crossCutting.parametersNoDefault')
          : setting.defaultWritten,
    },
  ];
}

/** The last change of a parameter that holds a value, in the owner's `zone`, or that it never changed. */
function changeFacts(row: RegistryRow, zone: string): readonly DefinitionItem[] {
  const changedAt = row.setting?.lastChangedAt;
  if (changedAt === undefined) {
    return [];
  }
  return [
    {
      term: sentence('crossCutting.parametersLastChange'),
      details:
        changedAt === null
          ? sentence('interface.neverChanged')
          : formatInstant(changedAt, zone, 'full'),
    },
  ];
}

/** The facts of a parameter, in the order of TRV-34; the valueless switch has no setting to state. */
function factsOf(row: RegistryRow, zone: string): readonly DefinitionItem[] {
  return [
    { term: sentence('crossCutting.parametersUnit'), details: row.unit },
    ...valueFacts(row),
    { term: sentence('crossCutting.parametersAllowedValues'), details: row.allowed },
    {
      term: sentence('crossCutting.parametersOwningFile'),
      details: sentence(FILE_NAMES[row.file]),
    },
    { term: sentence('crossCutting.parametersRequirement'), details: row.requirement },
    {
      term: sentence('crossCutting.parametersOrigin'),
      details: valueLabel('ParameterOrigin', row.origin),
    },
    { term: sentence('crossCutting.parametersSource'), details: row.source },
    ...changeFacts(row, zone),
  ];
}

const isEditable = (row: RegistryRow): row is EditableRow =>
  row.setting !== null && row.editedOn === null;

/** The editor of a parameter that this screen sets, filled with its value in force. */
function Editor({ row }: Readonly<{ row: EditableRow }>): ReactNode {
  const { setting } = row;
  return (
    <ParameterEditor
      parameterKey={row.key}
      label={row.label}
      allowed={row.allowed}
      input={setting.input}
      formValues={setting.formValues}
      version={setting.version}
      isAtDefault={setting.written === setting.defaultWritten}
      consequence={consequenceOf(row)}
      save={saveParameter}
      restore={restoreDefault}
    />
  );
}

/** One parameter: its name, what it sets, its mark, its facts, and its editor or the link to where it is set. */
function ParameterRow({ row, zone }: Readonly<{ row: RegistryRow; zone: string }>): ReactNode {
  const term = TERMS[row.key];
  const editScreen = row.editedOn === null ? undefined : EDIT_SCREENS[row.editedOn];
  return (
    <Card
      title={term === undefined ? row.label : <GlossaryTerm term={term} label={row.label} />}
      headingLevel="h3"
    >
      <div className="flex flex-col gap-3">
        <p>{row.sentence}</p>
        {row.affectsCalculations && (
          <div>
            <Badge label={sentence('crossCutting.parametersInfluencesCalculations')} />
          </div>
        )}
        <DefinitionList items={factsOf(row, zone)} />
        {editScreen !== undefined && (
          <TextLink
            href={editScreen.href}
            label={sentence('crossCutting.parametersReadOnly', {
              section: sentence(editScreen.section),
            })}
          />
        )}
        {isEditable(row) && <Editor row={row} />}
      </div>
    </Card>
  );
}

/** The parameters of one owning file, under its heading. */
function Group({ group, zone }: Readonly<{ group: ParameterGroup; zone: string }>): ReactNode {
  const id = `parameters-file-${group.file}`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-4">
      <h2 id={id} className="text-lg leading-snug font-semibold">
        {sentence(FILE_NAMES[group.file])}
      </h2>
      <ul className="flex flex-col gap-4">
        {group.rows.map((row) => (
          <li key={row.key}>
            <ParameterRow row={row} zone={zone} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Every parameter of the active lot, grouped by owning spec file (TRV-34, TRV-38, CL-IHM-23):
 * its name, what it sets, its unit, its value in force, its default, its allowed values, its
 * owning file and requirement, its origin with the source of its default, and its last change
 * in the owner's zone; marked when it influences calculations (CL-TRV-17). A quota limit
 * reads "not entered yet" until the owner enters it, and has no default (CL-TRV-12). A value
 * set on another screen is listed read only, with a link to that screen; every other has its
 * editor.
 */
export function ParameterList({ screen }: ParameterListProps): ReactNode {
  return (
    <div className="flex flex-col gap-8">
      {screen.groups.map((group) => (
        <Group key={group.file} group={group} zone={screen.zone} />
      ))}
    </div>
  );
}
