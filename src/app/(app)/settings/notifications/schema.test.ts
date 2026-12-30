import { describe, expect, it } from 'vitest';

import { KEY_FIELD, notificationFormOf, SECTION_OF, VERSION_FIELD } from './schema';

const CAP = 'notifications.dailyCap';
// The largest version that the integer column holds, and the first beyond it.
const LARGEST_VERSION = '2147483647';
const BEYOND_LARGEST_VERSION = '2147483648';

/** A form of the notification settings with these fields. */
function form(fields: Readonly<Record<string, string | Blob>>): FormData {
  const formData = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    formData.set(name, value);
  }
  return formData;
}

/** The keys of the screen that show in `section`, in the order of the screen. */
const keysOf = (section: string): readonly string[] =>
  Object.entries(SECTION_OF)
    .filter(([, shownIn]) => shownIn === section)
    .map(([key]) => key);

describe('SECTION_OF', () => {
  it('[TEL-27] places the twenty notification settings in the sections of the screen, in its order', () => {
    const sections = [...new Set(Object.values(SECTION_OF))];

    expect(sections.map((section) => [section, keysOf(section)])).toStrictEqual([
      ['sending', ['notifications.enabled']],
      [
        'categories',
        [
          'notifications.category.backtestRequests',
          'notifications.category.alerts',
          'notifications.category.trackedResults',
          'notifications.category.typeProposals',
          'notifications.category.incidents',
        ],
      ],
      [
        'reminders',
        [
          'notifications.reminderEnabled',
          'notifications.reminderLeadHours',
          'notifications.inconclusiveAlerts',
          'notifications.incidentEnd',
        ],
      ],
      ['quietHours', ['notifications.quietHours', 'notifications.urgentException']],
      [
        'limits',
        [
          'notifications.dailyCap',
          'notifications.alertGroupingThreshold',
          'notifications.maxDetailedFacts',
        ],
      ],
      [
        'delays',
        [
          'notifications.retryIntervalsMinutes',
          'notifications.catchUpIntervalMinutes',
          'notifications.incidentReminderDays',
          'notifications.incidentRecurrenceGraceHours',
          'notifications.linkCodeValidityMinutes',
        ],
      ],
    ]);
  });
});

describe('notificationFormOf', () => {
  it('[CL-IHM-18] reads the key and the version that the screen showed, the value not judged', () => {
    expect(
      notificationFormOf(form({ [KEY_FIELD]: CAP, [VERSION_FIELD]: '12', value: 'not read here' })),
    ).toStrictEqual({ key: CAP, version: 12 });
    expect(notificationFormOf(form({ [KEY_FIELD]: CAP, [VERSION_FIELD]: '0' }))).toStrictEqual({
      key: CAP,
      version: 0,
    });
    expect(
      notificationFormOf(form({ [KEY_FIELD]: CAP, [VERSION_FIELD]: LARGEST_VERSION })),
    ).toStrictEqual({ key: CAP, version: 2_147_483_647 });
  });

  it.each([
    ['a missing key', { version: '3' }],
    ['a key sent as a file', { key: new Blob([CAP]), version: '3' }],
    ['a key of another screen', { key: 'players.maxActive', version: '3' }],
    ['a key of no parameter', { key: 'notifications.unknown', version: '3' }],
    ['the name of a property of every object', { key: 'toString', version: '3' }],
    ['a missing version', { key: CAP }],
    ['a version with a leading zero', { key: CAP, version: '03' }],
    ['a negative version', { key: CAP, version: '-1' }],
    ['a fractional version', { key: CAP, version: '1.5' }],
    ['a version beyond the integer column', { key: CAP, version: BEYOND_LARGEST_VERSION }],
  ])('refuses a form that no screen sends: %s', (_case, fields) => {
    expect(notificationFormOf(form(fields))).toBeUndefined();
  });
});
