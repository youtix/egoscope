# Events and cases

The events of every origin and the cases that measure them: `docs/00-vue-d-ensemble.md` (objects),
`docs/13-donnees-sensibles.md` (DSN-06, the exhaustive list of what an event holds),
`docs/06-import-des-resultats-de-recherche.md` (historical events),
`docs/04-detection-des-evenements.md` (detected events, Lot 2) and
`docs/08-sensibilite-et-verdict.md` (cases). Both lots share these tables: detection creates
detected events and their tracked cases here; the Lot 2 files add their own tables around them.
Conventions are in the [README](README.md).

An event has one of three origins (CL-VUE-12): `detected` (Lot 2, from articles), `historical`
(saved by an import) and `calendar` (created by the calendar derivation, ADR 0015; its screen label
is the glossary's). Only detected events have a status (CL-VUE-07). The code type is
`PlayerEvent`, keyed by `playerEventId`, so that it never shadows the DOM's `Event`; the table is
`events` and every foreign key to it is `player_event_id` (glossary section 2).

## 1. Entities

### 1.1 `events` — `PlayerEvent`

A public, dated fact about one followed player, of one event type (VUE-04, DSN-06). Columns are
the DSN-06 list and nothing else; the row checks of each origin say which apply.

| column                     | type        | null | default     | constraint or reference                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | class | spec IDs                             |
| -------------------------- | ----------- | ---- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------ |
| `id`                       | integer     | no   | identity    | primary key; never reused                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | EV    | DSN-06, CL-IHM-19                    |
| `player_id`                | uuid        | no   | —           | `REFERENCES followed_players(id) ON DELETE RESTRICT`                                                                                                                                                                                                                                                                                                                                                                                                                                        | EV    | VUE-04, DSN-06                       |
| `event_type_id`            | text        | no   | —           | `REFERENCES event_types(id) ON DELETE RESTRICT`; the type it counts under                                                                                                                                                                                                                                                                                                                                                                                                                   | EV    | DSN-06, TAX-23                       |
| `sheet_event_type_id`      | text        | no   | —           | with `sheet_version_number`, `REFERENCES type_sheet_versions(event_type_id, version_number) ON DELETE RESTRICT`, named `events_sheet_version_fk`                                                                                                                                                                                                                                                                                                                                            | EV    | TAX-23, CL-TAX-08, IMP-30, DET-53    |
| `sheet_version_number`     | smallint    | no   | —           | the version in force at creation (detection, the request's prompt, the derivation), replaced by the version in force at each correction of its type, requalification, reassignment, merge whose sheet covers the union, distribution after a split and full derivation after a substantive change; may name an absorbed type's sheet                                                                                                                                                        | EV    | TAX-23, CL-TAX-08, CL-TAX-22         |
| `origin`                   | text        | no   | —           | `CHECK (origin IN ('detected','historical','calendar'))`; fixed at creation                                                                                                                                                                                                                                                                                                                                                                                                                 | EV    | DSN-06, IMP-27, CL-VUE-12            |
| `type_link_mark`           | text        | yes  | —           | `CHECK (type_link_mark IN ('to_requalify','to_distribute'))`                                                                                                                                                                                                                                                                                                                                                                                                                                | EV    | TAX-25, TAX-29, DSN-06               |
| `reference_date_on`        | date        | yes  | —           | historical: the public date's calendar date as written; calendar-derived: the derived game's US date; detected: null                                                                                                                                                                                                                                                                                                                                                                        | EV    | TAX-05, IMP-12, CL-IMP-09, CL-VUE-12 |
| `reference_at`             | timestamptz | yes  | —           | historical: the instant of a timed public date; detected: always, the reference date of DET-30, or for a type with a coverage threshold the earliest instant the threshold is met (CL-DET-27); calendar-derived: null                                                                                                                                                                                                                                                                       | EV    | DET-30, CL-IMP-09, TRV-68, CL-DET-27 |
| `reference_offset_minutes` | smallint    | yes  | —           | historical: the offset the date-time was written with — for a timed date the owner typed in a correction, the offset of the time zone he chose at that instant (CL-IMP-31, stored like an imported value, CL-IMP-09)                                                                                                                                                                                                                                                                        | EV    | CL-IMP-09, TRV-68                    |
| `reference_date_precision` | text        | yes  | —           | `CHECK (reference_date_precision IN ('exact','approximate','none'))`; detected: the reference article's (COL-20); historical: `exact` when timed, `approximate` when date only; calendar-derived: null                                                                                                                                                                                                                                                                                      | EV    | DSN-06, COL-20, DET-30               |
| `description`              | text        | no   | —           | one factual sentence; length and quotation marks checked by the writing service (`events.maxDescriptionLength`, CL-DSN-03); calendar-derived: the application's template                                                                                                                                                                                                                                                                                                                    | EV TX | DSN-19 to DSN-24, IMP-13, CL-DSN-20  |
| `injury_return`            | text        | no   | `'unknown'` | `CHECK (injury_return IN ('yes','no','unknown'))`                                                                                                                                                                                                                                                                                                                                                                                                                                           | EV    | DSN-07, SEN-13, H-09                 |
| `injury_return_origin`     | text        | yes  | —           | `CHECK (injury_return_origin IN ('research','classification','user'))`                                                                                                                                                                                                                                                                                                                                                                                                                      | EV    | SEN-18, H-09                         |
| `game_stakes`              | text        | no   | `'unknown'` | `CHECK (game_stakes IN ('high','normal','unknown'))`                                                                                                                                                                                                                                                                                                                                                                                                                                        | EV    | DSN-07, SEN-14, H-09                 |
| `game_stakes_origin`       | text        | yes  | —           | as `injury_return_origin`                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | EV    | SEN-18, H-09                         |
| `case_id`                  | integer     | yes  | —           | with `player_id` and `event_type_id`, `REFERENCES cases(id, player_id, event_type_id) ON DELETE RESTRICT` (`events_case_fk`): a case that an event still names cannot be deleted, and the service clears `case_id` first                                                                                                                                                                                                                                                                    | EV    | SEN-05, SEN-32, CL-VUE-03            |
| `created_at`               | timestamptz | no   | `now()`     | creation instant, never changed (DET-33, SUI-01)                                                                                                                                                                                                                                                                                                                                                                                                                                            | EV    | DSN-06, SUI-01, DET-33               |
| `updated_at`               | timestamptz | no   | `now()`     | modification instant                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | EV    | DSN-06                               |
| `row_version`              | integer     | no   | `1`         | incremented by every save                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | —     | CL-IHM-18                            |
| `research_confidence`      | text        | yes  | —           | historical only; `CHECK (research_confidence IN ('high','medium','low'))`                                                                                                                                                                                                                                                                                                                                                                                                                   | EV    | IMP-15, CL-VUE-08, ADR 0022          |
| `unverified_note`          | text        | yes  | —           | historical only; within the description length, no quotation mark (CL-IMP-05)                                                                                                                                                                                                                                                                                                                                                                                                               | EV TX | IMP-15, DSN-06, DSN-10               |
| `precedence`               | text        | yes  | —           | historical only; `CHECK (precedence IN ('established','uncertain','not_established','to_verify'))`                                                                                                                                                                                                                                                                                                                                                                                          | EV    | IMP-18, SEN-44, CL-IMP-17            |
| `origin_import_id`         | integer     | yes  | —           | historical only; `REFERENCES imports(id) ON DELETE RESTRICT`                                                                                                                                                                                                                                                                                                                                                                                                                                | EV    | IMP-31                               |
| `detected_status`          | text        | yes  | —           | detected only; `CHECK (detected_status IN ('detected','dismissed'))`                                                                                                                                                                                                                                                                                                                                                                                                                        | EV    | DET-43, DET-45, CL-VUE-07            |
| `dismissal_reason`         | text        | yes  | —           | `CHECK (dismissal_reason IN ('not_an_event','no_validated_type_fits','old_fact','non_public_or_unverifiable','duplicate_of_historical_event','other'))`                                                                                                                                                                                                                                                                                                                                     | EV    | DET-43                               |
| `dismissal_comment`        | text        | yes  | —           | required for `other`                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | EV TX | DET-43, DSN-10                       |
| `dismissed_at`             | timestamptz | yes  | —           | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | EV    | DET-46                               |
| `detection_confidence`     | smallint    | yes  | —           | detected only; `CHECK (detection_confidence BETWEEN 0 AND 100)`; the highest among its model-origin results, maintained by detection at every attachment change; null when it has none (CL-DET-07)                                                                                                                                                                                                                                                                                          | EV    | DET-16, DET-25, CL-VUE-08            |
| `reference_date_rule`      | text        | yes  | —           | detected only; `CHECK (reference_date_rule IN ('earliest_source','coverage_threshold'))`, set at creation: `coverage_threshold` for an event the model's facts created at a coverage threshold, `earliest_source` otherwise, owner-created events included; every later recomputation of `reference_at` follows it                                                                                                                                                                          | EV    | DET-30, DET-31, CL-DET-27            |
| `classification_origin`    | text        | yes  | —           | detected only; `CHECK (classification_origin IN ('model','user'))`; `user` when every result that attaches the event is of origin user, maintained by detection with `detection_confidence`; an owner's classification has no confidence, which the row check `events_user_classification_check` holds once a later schema task (`F-followups-events-check`) adds it with its migration: on `main` the schema has no such check and `applyCorrection` changes the two columns independently | EV    | DET-13, DET-49, CL-DET-07            |
| `derived_game_id`          | integer     | yes  | —           | calendar-derived only; `REFERENCES games(id) ON DELETE RESTRICT`                                                                                                                                                                                                                                                                                                                                                                                                                            | EV    | CL-VUE-12, CL-DSN-20, CL-TAX-18      |

Row checks:

- Historical: `reference_date_on`, `reference_date_precision`, `research_confidence`, `precedence`
  and `origin_import_id` are not null; `(reference_at IS NULL) = (reference_offset_minutes IS NULL)`;
  `reference_date_precision = CASE WHEN reference_at IS NULL THEN 'approximate' ELSE 'exact' END`;
  every detected-only and calendar-only column is null.
- Detected: `detected_status`, `reference_at`, `reference_date_precision`, `reference_date_rule`
  and `classification_origin` are not null; `reference_date_on`, `reference_offset_minutes` and the
  historical-only and calendar-only columns are null; `events_dismissed_check`,
  `(detected_status = 'dismissed') = (dismissal_reason IS NOT NULL AND dismissed_at IS NOT NULL) AND (detected_status = 'dismissed' OR dismissal_reason IS NULL)`,
  which also refuses a dismissal reason on a detected event that is not dismissed;
  `dismissal_comment IS NOT NULL` when `dismissal_reason = 'other'`;
  `events_user_classification_check`,
  `classification_origin IS DISTINCT FROM 'user' OR detection_confidence IS NULL`: an owner's
  classification has no confidence (CL-DET-07), added by a later schema task
  (`F-followups-events-check`) with its migration. No check holds the context, which the owner
  corrects (DET-47).
- Calendar-derived: `derived_game_id` and `reference_date_on` are not null; `reference_at`,
  `reference_offset_minutes`, `reference_date_precision`, and the historical-only and
  detected-only columns are null; `type_link_mark` is null.
- Every origin: `injury_return = 'unknown' OR injury_return_origin IS NOT NULL`, and the same for
  `game_stakes`.

Unique: `events_calendar_game_key (player_id, event_type_id, derived_game_id) WHERE origin = 'calendar'`
— one derived event per player, type and game (CL-TAX-18).

Indexes, with the query each serves:

- `events_case_idx (case_id)` — the events of a case (SEN-05, SEN-40).
- `events_player_type_idx (player_id, event_type_id)` — the events of a profile, its tally, the
  derivation of one player and type (SEN-20, SEN-32, CL-TAX-19).
- `events_type_idx (event_type_id) WHERE type_link_mark IS NOT NULL` — the to-do items "to
  requalify" and "to distribute" (TAX-25, TAX-29, IHM-20).
- `events_player_reference_date_idx (player_id, reference_date_on)` and
  `events_player_reference_at_idx (player_id, reference_at)` — the matching windows of the import
  and of detection (IMP-25, DET-58, CL-IMP-12).
- `events_origin_import_idx (origin_import_id)` — a replacement's scope and an import trace
  (IMP-29, IMP-31).

Deletion: an event row is deleted only by the erasure step of
[sensitive-data.md](sensitive-data.md) section 2.1, called by a withdrawal (DSN-27), a manual
deletion (IMP-33), a replacement (IMP-29), a requalification or split erasure (TAX-25, TAX-29), a
derivation drop (CL-TAX-19), a merge of detected events (DET-47, Lot 2) and a player-data deletion
(JOU-24). The row's deletion cascades to `event_sources`, `event_import_warnings`, `event_marks`,
`event_status_changes`, `event_corrections` and `backtest_request_events`, and sets to null the
import outcomes, possible-duplicate answers and journal references that point to it; a withdrawal
deletes those designating rows first, so that no trace keeps the event (DSN-27, IMP-37,
CL-TRV-10). The step deletes the case when the event was its last one, and writes the tally exit its
variant names: `merged` for a merge of detected events, none for a withdrawal, a player-data
deletion or the drop of an upcoming calendar-derived event (SEN-33).
No Lot 1 deletion is ever blocked by a Lot 2 row (CL-TRV-24): the two paths that run no Lot 2 step, the manual
deletion (IMP-33) and the replacement at import (IMP-29), delete historical events, which no Lot 2
`RESTRICT` reference names, and every Lot 2 reference to a case cascades (collection.md section
1.12).

```ts
type PlayerEventId = Brand<number, 'PlayerEventId'>;
type EventOrigin = 'detected' | 'historical' | 'calendar';
type DateOrInstant =
  { on: IsoDate; at: null } | { on: IsoDate; at: EpochMs; offsetMinutes: number }; // a historical public date
type PlayerEvent = HistoricalEvent | DetectedEvent | CalendarDerivedEvent; // discriminated by origin; see the row checks
```

### 1.2 `event_sources` — `PlayerEventSource`

A press article cited for an event, reduced to link, outlet, title and publication date (DSN-06,
DSN-08). Historical events get theirs from imports and corrections; a detected event's articles
are attached through `article_attachments` (`detection.md`), which also tells which article gives the reference date (the reference article, DET-30), and the sources the owner adds to move its
date earlier (DET-48) are rows here. Calendar-derived events have none (CL-DSN-20).

| column                       | type        | null | default  | constraint or reference                                                                                                                                                                         | class | spec IDs               |
| ---------------------------- | ----------- | ---- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---------------------- |
| `id`                         | integer     | no   | identity | primary key                                                                                                                                                                                     | EV    | —                      |
| `player_event_id`            | integer     | no   | —        | `REFERENCES events(id) ON DELETE CASCADE`                                                                                                                                                       | EV    | DSN-06                 |
| `position`                   | smallint    | no   | —        | order of CL-IMP-16 (calendar date, timed first, instant)                                                                                                                                        | EV    | IMP-14, CL-IMP-16      |
| `url`                        | text        | no   | —        | exactly as published, never rewritten                                                                                                                                                           | EV PR | DSN-08, H-DSN-04       |
| `cleaned_url`                | text        | no   | —        | technical: the link after the cleaning of CL-IMP-14, for the shared-link match                                                                                                                  | EV PR | IMP-25, CL-IMP-14      |
| `outlet`                     | text        | yes  | —        | a missing outlet is only a warning                                                                                                                                                              | EV PR | DSN-08, IMP-14         |
| `title`                      | text        | yes  | —        | as published, in its own language                                                                                                                                                               | EV PR | DSN-08, IMP-14         |
| `publication_date_on`        | date        | no   | —        | calendar date as written                                                                                                                                                                        | EV    | DSN-08, CL-IMP-09      |
| `publication_at`             | timestamptz | yes  | —        | when the value had a time                                                                                                                                                                       | EV    | CL-IMP-09              |
| `publication_offset_minutes` | smallint    | yes  | —        | set with `publication_at`; for a timed date the owner typed in a correction, the offset of the time zone he chose at that instant (CL-IMP-31)                                                   | EV    | CL-IMP-09, TRV-68      |
| `publication_precision`      | text        | yes  | —        | owner-added source of a detected event: `CHECK (publication_precision IN ('exact','approximate'))`; its `publication_at` is then always set, cautious per COL-21 when no time or zone was given | EV    | DET-48, CL-DET-26      |
| `added_by_import_id`         | integer     | yes  | —        | `REFERENCES imports(id) ON DELETE SET NULL`; null for a source the owner added                                                                                                                  | EV    | IMP-26, IMP-31, IMP-32 |
| `added_at`                   | timestamptz | no   | `now()`  | —                                                                                                                                                                                               | EV    | IMP-31                 |
| `link_status`                | text        | yes  | —        | `CHECK (link_status IN ('not_found'))`; null: nothing wrong, or not checked                                                                                                                     | EV    | IMP-17, CL-IMP-25      |
| `link_checked_at`            | timestamptz | yes  | —        | technical: the link check runs once per new or corrected link                                                                                                                                   | —     | CL-IMP-25              |
| `spot_check_verdict`         | text        | yes  | —        | `CHECK (spot_check_verdict IN ('consistent','inconsistent','inaccessible'))`                                                                                                                    | EV    | IMP-23                 |

Row check: `(publication_at IS NULL) = (publication_offset_minutes IS NULL)`, except for a source with `publication_precision`, whose `publication_at` is set and whose offset is null when none was given.

Indexes: `event_sources_event_idx (player_event_id, position)` — an event's sources;
`event_sources_cleaned_url_idx (cleaned_url)` — the shared-link match (IMP-25, CL-IMP-13);
`event_sources_unchecked_idx (id) WHERE link_checked_at IS NULL` — the link-check job (CL-IMP-25).

```ts
type SpotCheckVerdict = 'consistent' | 'inconsistent' | 'inaccessible';
```

### 1.3 `event_import_warnings` — `ImportWarning`

A warning received at import, kept on the saved event and visible on its page (IMP-19, DSN-06).

| column                    | type     | null | default  | constraint or reference                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | class | spec IDs                                          |
| ------------------------- | -------- | ---- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------- |
| `id`                      | integer  | no   | identity | primary key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | EV    | —                                                 |
| `player_event_id`         | integer  | no   | —        | `REFERENCES events(id) ON DELETE CASCADE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | EV    | IMP-19                                            |
| `import_id`               | integer  | yes  | —        | `REFERENCES imports(id) ON DELETE SET NULL`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | EV    | IMP-19, IMP-31                                    |
| `kind`                    | text     | no   | —        | `CHECK (kind IN ('attached_to_surviving_type','type_not_declared_covered','outside_declared_period','possible_statistics','source_dropped','source_outlet_or_title_missing','confidence_defaulted','context_defaulted','text_too_long_ignored','text_quotation_mark_ignored','shared_link','non_standard_date','time_ignored','possible_citation_marker'))`                                                                                                                                                                                        | EV    | IMP-11 to IMP-17, CL-IMP-03, CL-IMP-07, CL-IMP-08 |
| `field`                   | text     | yes  | —        | the format 1.0 key a text warning names, for example `description` or `unverified_note`                                                                                                                                                                                                                                                                                                                                                                                                                                                            | EV    | CL-IMP-02, CL-IMP-07                              |
| `source_drop_cause`       | text     | yes  | —        | `source_dropped` only: `CHECK (source_drop_cause IN ('incomplete_address','home_page','disallowed_domain','publication_date_missing','publication_date_malformed','publication_date_in_future'))`                                                                                                                                                                                                                                                                                                                                                  | EV    | IMP-14, CL-IMP-10, CL-IMP-15                      |
| `related_position`        | smallint | yes  | —        | the 1-based position of the source that the warning concerns (CL-IMP-02): required for `source_dropped` and `source_outlet_or_title_missing`; allowed for `possible_citation_marker`, `non_standard_date` and `time_ignored`, set when the warning is about a source's outlet, title or date and null when it is about a field of the event itself; null for every other kind. The check on `main` keeps its older form, `event_import_warnings_source_position_check`, until the import save task (BI-imports-save) changes it with its migration | EV    | CL-IMP-02                                         |
| `related_player_event_id` | integer  | yes  | —        | `REFERENCES events(id) ON DELETE CASCADE`; for `shared_link` only, the other recorded event that cites the same link: the warning goes when that event is erased or deleted, since the link is then no longer shared, and is never stored for a declined event (IMP-17, IMP-37)                                                                                                                                                                                                                                                                    | EV    | IMP-17, IMP-37                                    |

Row checks: `(kind = 'source_dropped') = (source_drop_cause IS NOT NULL)`;
`CASE WHEN kind IN ('source_dropped','source_outlet_or_title_missing') THEN related_position IS NOT NULL WHEN kind IN ('possible_citation_marker','non_standard_date','time_ignored') THEN true ELSE related_position IS NULL END`
(CL-IMP-02; on `main`, until the import save task (BI-imports-save) changes it with its migration, the older
`(kind IN ('source_dropped','source_outlet_or_title_missing')) = (related_position IS NOT NULL)`);
`(kind = 'shared_link') = (related_player_event_id IS NOT NULL)`;
`(kind IN ('possible_statistics','text_too_long_ignored','text_quotation_mark_ignored','possible_citation_marker')) = (field IS NOT NULL)`.
The kinds are the event-scope values of the glossary's `ImportWarningKind`; the whole-result ones
are on the import (`imports.result_warnings`). A warning never quotes a free text of the result
(CL-IMP-02), and a `shared_link` warning names the other event by reference, shown as a link to it,
never by its rank in the import (IMP-37). Indexes: `event_import_warnings_event_idx
(player_event_id)`, `event_import_warnings_related_idx (related_player_event_id)`.

### 1.4 `event_marks` — `EventMark` (Lot 2)

A flag set on a detected event and later lifted (DET-21, DET-32, DET-58). « Détecté après le coup d'envoi » is not stored: it is computed from the creation instant and the measured or expected game (CL-DET-16). A lifted « datation à vérifier » is never set again for that event (CL-DET-06); « doublon possible » is lifted by "not the same fact" (CL-DET-10).

| column            | type        | null | default  | constraint or reference                                                                        | class | spec IDs                       |
| ----------------- | ----------- | ---- | -------- | ---------------------------------------------------------------------------------------------- | ----- | ------------------------------ |
| `id`              | integer     | no   | identity | primary key                                                                                    | EV    | —                              |
| `player_event_id` | integer     | no   | —        | `REFERENCES events(id) ON DELETE CASCADE`                                                      | EV    | DSN-06                         |
| `mark`            | text        | no   | —        | `CHECK (mark IN ('dating_to_verify','possible_historical_duplicate','description_to_review'))` | EV    | DET-21, DET-32, DET-33, DET-58 |
| `status`          | text        | no   | `'set'`  | `CHECK (status IN ('set','lifted'))`                                                           | EV    | DET-32, DET-33, DET-58         |
| `set_at`          | timestamptz | no   | `now()`  | —                                                                                              | EV    | DET-32                         |
| `resolved_at`     | timestamptz | yes  | —        | when lifted                                                                                    | EV    | DET-32, SUI-17                 |

Unique: `event_marks_event_mark_key (player_event_id, mark)`. Detected events only (service).

### 1.5 `event_status_changes` — dismissals and reinstatements (Lot 2)

Every dismissal and reinstatement of a detected event, with its reason and its instant; its position
against tip-off is derived at each display, never stored (DET-43 to DET-46, DET-52, CL-DET-15).

| column              | type        | null | default  | constraint or reference                                          | class | spec IDs       |
| ------------------- | ----------- | ---- | -------- | ---------------------------------------------------------------- | ----- | -------------- |
| `id`                | integer     | no   | identity | primary key                                                      | EV    | —              |
| `player_event_id`   | integer     | no   | —        | `REFERENCES events(id) ON DELETE CASCADE`                        | EV    | DET-52         |
| `changed_at`        | timestamptz | no   | `now()`  | —                                                                | EV    | DET-46, DET-52 |
| `to_status`         | text        | no   | —        | `CHECK (to_status IN ('detected','dismissed'))`                  | EV    | DET-43, DET-45 |
| `dismissal_reason`  | text        | yes  | —        | the values of `events.dismissal_reason`; required when dismissed | EV    | DET-43         |
| `dismissal_comment` | text        | yes  | —        | required for `other`                                             | EV TX | DET-43         |

### 1.6 `event_corrections` — the correction history

Each correction with its instant and the fields changed (IMP-32, DET-47, DET-48, DET-52,
CL-DSN-15), and for a detected event the actions DET-52 traces: an article detached, another event
merged into it, a player added from its article, its creation by a rescue; its dismissals and
reinstatements are in `event_status_changes`. Values before and after are kept only for the
structured fields — type, player, dates, context indications — of a detected event (DET-52,
CA-DET-27) and for the context corrections of a calendar-derived event (CL-DSN-20). A historical
event keeps the date and the fields changed, never an old value (IMP-32, D-20); no event ever keeps
an earlier free text (CL-DSN-15).

| column            | type        | null | default  | constraint or reference                                                                                                                                                                                                                                                             | class | spec IDs                     |
| ----------------- | ----------- | ---- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ---------------------------- |
| `id`              | integer     | no   | identity | primary key                                                                                                                                                                                                                                                                         | EV    | —                            |
| `player_event_id` | integer     | no   | —        | `REFERENCES events(id) ON DELETE CASCADE`                                                                                                                                                                                                                                           | EV    | IMP-32, DET-52               |
| `corrected_at`    | timestamptz | no   | `now()`  | —                                                                                                                                                                                                                                                                                   | EV    | IMP-32, DET-52               |
| `field`           | text        | no   | —        | `CHECK (field IN ('player','event_type','reference_date','description','sources','injury_return','game_stakes','research_confidence','unverified_note','article_detached','event_merged_in','player_added','rescued'))`; the last four are the detected-event actions DET-52 traces | EV    | IMP-32, DET-47, DET-48       |
| `before_value`    | text        | yes  | —        | a detected event's structured field, or a calendar-derived event's `injury_return` or `game_stakes`; never for a historical event, a free text, `sources` or an action                                                                                                              | EV PI | DET-52, CA-DET-27, CL-DSN-15 |
| `after_value`     | text        | yes  | —        | as `before_value`                                                                                                                                                                                                                                                                   | EV PI | DET-52                       |

Row check: `field NOT IN ('description','unverified_note','sources','article_detached','event_merged_in','player_added','rescued') OR (before_value IS NULL AND after_value IS NULL)`.

The values of a `reference_date` correction are written `<ISO instant> <precision> <rule>`, one
space apart, since DSN-06 counts the precision as part of the date: `reference_at` as
`toISOString` writes it (UTC, with milliseconds and `Z`), then `reference_date_precision` and
`reference_date_rule`, for example `2026-03-14T19:30:00.000Z exact earliest_source`; null when
`reference_at` is null (`referenceValue`, `src/lib/events/correction-fields.ts`). The history screen
of DET-52 reads this format.
The service writes the values only for a detected event, or for the context fields of a
calendar-derived event (CL-DSN-15). Index:
`event_corrections_event_idx (player_event_id, corrected_at)`.

### 1.7 `cases` — `Case`

One measured game for one player and one type, holding one or more events of that type attached to
that game; the unit of calculation (SEN-05, SEN-07, CL-VUE-03). Every column but the identity,
origin and creation instant is a stored result of the last recalculation (CL-SEN-05).

| column                            | type             | null | default  | constraint or reference                                                                                                                                                                                                                                                                                                                                                    | class | spec IDs                             |
| --------------------------------- | ---------------- | ---- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------ |
| `id`                              | integer          | no   | identity | primary key; unique `(id, player_id, event_type_id)` is the target of the events' foreign key                                                                                                                                                                                                                                                                              | EV    | SEN-07                               |
| `player_id`                       | uuid             | no   | —        | `REFERENCES followed_players(id) ON DELETE CASCADE`                                                                                                                                                                                                                                                                                                                        | EV    | SEN-19                               |
| `event_type_id`                   | text             | no   | —        | `REFERENCES event_types(id) ON DELETE RESTRICT`                                                                                                                                                                                                                                                                                                                            | EV    | SEN-19                               |
| `origin`                          | text             | no   | —        | `CHECK (origin IN ('historical','tracked'))`; set by the first event recorded, never changed, except at the withdrawal of that event, or its erasure by requalification or split, while the case keeps others: it then becomes the origin that SUI-05, SUI-07 and CL-VUE-13 give the earliest-recorded remaining event (CL-SUI-17, CL-VUE-03)                              | EV    | SEN-21, SUI-07, CL-VUE-03, CL-VUE-13 |
| `created_at`                      | timestamptz      | no   | `now()`  | creation instant, never changed except as `origin` (CL-SUI-17: the creation instant of the earliest-recorded remaining event); for a detected event's case, the event's `created_at`, written in its transaction by `sensitivity.createCaseOfDetectedEvent` (DET-37, SUI-01; 2.4); a tracked case is recorded in time when it precedes its measured game's scheduled start | EV    | SUI-01, SUI-04, SUI-06               |
| `status`                          | text             | no   | —        | `CHECK (status IN ('awaiting_game','measured','excluded','not_measurable'))`                                                                                                                                                                                                                                                                                               | EV    | SEN-07                               |
| `status_reason`                   | text             | yes  | —        | `CHECK (status_reason IN ('game_not_played_yet','statistics_pending','mapping_not_established','baseline_building','precedence_to_verify','dating_to_verify','no_game_within_window','box_score_incomplete','box_score_suspect','box_score_unavailable','insufficient_baseline','season_not_covered','precedence_not_established','derived_game_missed'))`                 | EV    | SEN-07, SEN-47, CL-SEN-03, CL-SEN-05 |
| `reference_instant_at`            | timestamptz      | yes  | —        | the earliest reference instant of its events (CL-SEN-02); null for a type known in advance                                                                                                                                                                                                                                                                                 | EV    | SEN-01, SEN-05, CL-SEN-02            |
| `reference_instant_origin`        | text             | no   | —        | `CHECK (reference_instant_origin IN ('known_instant','date_only','known_in_advance','uncertain_precedence_shift'))`                                                                                                                                                                                                                                                        | EV    | SEN-01, SEN-02, SEN-44, CL-SEN-07    |
| `measured_game_id`                | integer          | yes  | —        | `REFERENCES games(id) ON DELETE RESTRICT`; the game at which the attachment walk stopped: the first game played, or the game that blocks it (not yet final, participation unknown)                                                                                                                                                                                         | EV    | SEN-03, CL-SEN-05, CL-SEN-06         |
| `team_games_missed_before`        | smallint         | yes  | —        | the run of team games missed right before the measured game, within its season                                                                                                                                                                                                                                                                                             | EV    | SEN-03, SEN-13, CL-SEN-09            |
| `playing_time_threshold_minutes`  | double precision | yes  | —        | the threshold applied to the season (CL-STA-07)                                                                                                                                                                                                                                                                                                                            | EV    | STA-14, SEN-12                       |
| `measured_minutes`                | double precision | yes  | —        | decimal minutes of the measured game                                                                                                                                                                                                                                                                                                                                       | EV    | SEN-40, STA-12                       |
| `has_rounded_minutes`             | boolean          | yes  | —        | the line's notice                                                                                                                                                                                                                                                                                                                                                          | EV    | STA-12, CL-STA-06                    |
| `measured_game_score`             | double precision | yes  | —        | Game Score of the measured game                                                                                                                                                                                                                                                                                                                                            | EV    | STA-11                               |
| `performance_index`               | double precision | yes  | —        | never rounded                                                                                                                                                                                                                                                                                                                                                              | EV    | SEN-08, STA-12                       |
| `baseline_season`                 | text             | yes  | —        | season of the baseline used                                                                                                                                                                                                                                                                                                                                                | EV    | SEN-08, STA-16                       |
| `baseline_phase`                  | text             | yes  | —        | `CHECK (baseline_phase IN ('regular_season','postseason'))`                                                                                                                                                                                                                                                                                                                | EV    | STA-16, STA-18, CL-STA-02            |
| `baseline_game_count`             | smallint         | yes  | —        | usable games retained, measured game excluded                                                                                                                                                                                                                                                                                                                              | EV    | STA-16, STA-19                       |
| `baseline_mean`                   | double precision | yes  | —        | —                                                                                                                                                                                                                                                                                                                                                                          | EV    | STA-16                               |
| `baseline_standard_deviation`     | double precision | yes  | —        | sample deviation                                                                                                                                                                                                                                                                                                                                                           | EV    | STA-16, H-STA-04                     |
| `baseline_status`                 | text             | yes  | —        | `CHECK (baseline_status IN ('final','provisional','building','insufficient'))`                                                                                                                                                                                                                                                                                             | EV    | STA-19 to STA-22                     |
| `baseline_is_partial`             | boolean          | yes  | —        | the « partielle » notice                                                                                                                                                                                                                                                                                                                                                   | EV    | STA-24                               |
| `normalized_gap`                  | double precision | yes  | —        | (index − mean) ÷ deviation, never rounded; also computed for an excluded case                                                                                                                                                                                                                                                                                              | EV    | SEN-08, SEN-09, SEN-10               |
| `gap_status`                      | text             | yes  | —        | `CHECK (gap_status IN ('provisional','final'))`                                                                                                                                                                                                                                                                                                                            | EV    | SEN-09                               |
| `opponent_strength_not_evaluable` | boolean          | no   | `false`  | the « non évaluable » notice of SEN-15                                                                                                                                                                                                                                                                                                                                     | EV    | SEN-15, H-SEN-07                     |
| `stakes_not_evaluable`            | boolean          | no   | `false`  | the calculated stakes condition could not be evaluated                                                                                                                                                                                                                                                                                                                     | EV    | CL-SEN-10, CL-STA-18                 |
| `computed_at`                     | timestamptz      | no   | `now()`  | the recalculation that last wrote the row                                                                                                                                                                                                                                                                                                                                  | EV    | SEN-20, SEN-36                       |
| `row_version`                     | integer          | no   | `1`      | incremented by every save of a manual decision                                                                                                                                                                                                                                                                                                                             | —     | CL-IHM-18                            |
| `status_without_decision`         | text             | yes  | —        | the status that the automatic rules give the case while a manual decision rules it, `measured` or `excluded` (`DECIDED_STATUSES` of `src/lib/db/schema/sensitivity.ts`); null while no decision rules the case; `cases_status_without_decision_check` `CHECK (status_without_decision IN ('measured','excluded'))`                                                         | EV    | SEN-17, SEN-27, CL-SEN-12            |

Row checks:

- `status IN ('awaiting_game','not_measurable')` iff `status_reason IS NOT NULL`; awaiting
  reasons are `game_not_played_yet`, `statistics_pending`, `mapping_not_established`,
  `baseline_building`, `precedence_to_verify` and `dating_to_verify`; the other eight belong to
  `not_measurable`.
- `status IN ('measured','excluded')` implies `measured_game_id`, `performance_index`, every
  `baseline_*` column, `normalized_gap` and `gap_status` are not null.
- `status_reason IN ('season_not_covered','no_game_within_window','precedence_not_established','mapping_not_established','precedence_to_verify','dating_to_verify')`
  implies `measured_game_id IS NULL`; `status_reason IN ('box_score_incomplete','box_score_suspect','box_score_unavailable','insufficient_baseline','derived_game_missed','baseline_building')`
  implies `measured_game_id IS NOT NULL`.
- `(reference_instant_origin = 'known_in_advance') = (reference_instant_at IS NULL)`.
- `cases_decided_status_check`: `status_without_decision IS NULL OR status IN ('measured','excluded')`: only a case whose status is `measured` or `excluded` holds a value in `status_without_decision`. Both checks come from the migration `0014_cases_status_without_decision`.

Unique: `cases_player_type_game_key (player_id, event_type_id, measured_game_id) WHERE measured_game_id IS NOT NULL`
— same-type events on one game form one case (SEN-05, CL-VUE-03, SUI-04); an event whose walk
reaches no game is its own case (CL-SEN-06).

Indexes, with the recalculation path each serves:

- `cases_player_type_idx (player_id, event_type_id)` — a profile and its case list (SEN-20, SEN-40).
- `cases_type_status_idx (event_type_id, status)` — a general trend (SEN-28).
- `cases_player_game_idx (player_id, measured_game_id)` — co-occurring cases of one game (SEN-06)
  and the cases a new or corrected line touches (SEN-34 b).
- `cases_player_baseline_season_idx (player_id, baseline_season)` — every case of a player whose
  provisional baseline a new game changes (STA-21, SEN-34 b).
- `cases_awaiting_idx (status_reason) WHERE status = 'awaiting_game'` — the pending cases each
  statistics update re-evaluates, the to-do list and Lot 2 game tracking (SEN-47, SUI-12).

Deletion: when its last event leaves it (CL-VUE-03), by the regrouping of section 2.5, and with
the player. It cascades to the four child tables below; the service first sets the events' `case_id`
to null, since the composite foreign key refuses the deletion of a case that an event names.

```ts
type CaseId = Brand<number, 'CaseId'>;
type CaseStatus = 'awaiting_game' | 'measured' | 'excluded' | 'not_measurable';
interface SeasonBaselineUsed {
  season: Season;
  phase: BaselinePhase;
  gameCount: number;
  mean: number;
  standardDeviation: number;
  status: SeasonBaselineStatus;
  isPartial: boolean;
}
```

### 1.8 `case_triggered_criteria` — the triggered criteria with their values

The doubtful-case criteria that apply to an excluded case, each with its triggering values
(SEN-11 to SEN-15, SEN-17). Rewritten whole at each recalculation of the case.

| column              | type    | null | default  | constraint or reference                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | class | spec IDs                                            |
| ------------------- | ------- | ---- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- | --------------------------------------------------- |
| `id`                | integer | no   | identity | primary key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | EV    | —                                                   |
| `case_id`           | integer | no   | —        | `REFERENCES cases(id) ON DELETE CASCADE`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | EV    | SEN-11                                              |
| `criterion`         | text    | no   | —        | `CHECK (criterion IN ('playing_time_too_low','injury_return','unusual_stakes','opponent_strength','co_occurring','manual'))`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | EV    | SEN-11 to SEN-17                                    |
| `condition`         | text    | yes  | —        | `CHECK (condition IN ('flagged','calculated'))`; for `injury_return` and `unusual_stakes` only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | EV    | SEN-13, SEN-14                                      |
| `triggering_values` | jsonb   | no   | —        | immutable snapshot, one shape per criterion and condition (`TriggeredCriterion` of `stats-engine/cases/doubtful-criteria.ts`): `{"minutes": 14, "threshold": 17.5}` (playing time); `{"injuryReturn": "yes"}` and `{"gameStakes": "high"}` (the flagged conditions); `{"runLength": 5, "gamesWithoutBoxScore": 1}` (a calculated return from injury); `{"phase": "play_in"}` or `{"phase": "playoffs", "isEliminationGame": true}` (calculated stakes, the flag null when unknown); `{"wins": 52, "losses": 18, "isPreviousSeason": false}` (the opponent); `{"coOccurringTypeIds": ["birthday"]}` (co-occurrence) | EV    | SEN-11, SEN-18, CL-SEN-09, SEN-13 to SEN-15, SEN-06 |

Unique: `case_triggered_criteria_key (case_id, criterion, condition) NULLS NOT DISTINCT`.

### 1.9 `case_review_flags` — `ReviewFlag`

Situations shown to the owner without automatic exclusion (SEN-16, CL-SEN-11, CL-SEN-12).

| column             | type        | null | default  | constraint or reference                                                               | class | spec IDs                     |
| ------------------ | ----------- | ---- | -------- | ------------------------------------------------------------------------------------- | ----- | ---------------------------- |
| `id`               | integer     | no   | identity | primary key                                                                           | EV    | —                            |
| `case_id`          | integer     | no   | —        | `REFERENCES cases(id) ON DELETE CASCADE`                                              | EV    | SEN-16                       |
| `flag`             | text        | no   | —        | `CHECK (flag IN ('first_game_with_new_team','ejection','manual_decision_to_review'))` | EV    | SEN-16, CL-SEN-11, CL-SEN-12 |
| `measured_game_id` | integer     | no   | —        | `REFERENCES games(id) ON DELETE RESTRICT`; the game the flag is about                 | EV    | SEN-16, CL-SEN-12            |
| `raised_at`        | timestamptz | no   | `now()`  | —                                                                                     | EV    | SEN-16                       |
| `acknowledged_at`  | timestamptz | yes  | —        | the owner has looked at it; the flag stays on the case, the to-do item goes           | EV    | SEN-16, IHM-20               |

Unique: `case_review_flags_key (case_id, flag)`. A flag about another game than the case's is
deleted by the next recalculation. When a withdrawal, or an erasure by requalification or split,
rebuilds the case from its remaining events, the flags raised before its new `created_at` are
deleted in that transaction, as its history rows are (CL-SUI-17, section 1.11); the recalculation
that follows raises again those that still apply.

### 1.10 `case_manual_decisions` — `ManualDecision`

The owner's exclusion of a measured case or reinstatement of an excluded one, with a closed-list
reason (SEN-17). Append-only; a decision belongs to the game it was made on (CL-SEN-12).

| column                 | type        | null | default  | constraint or reference                                                                                                        | class | spec IDs       |
| ---------------------- | ----------- | ---- | -------- | ------------------------------------------------------------------------------------------------------------------------------ | ----- | -------------- |
| `id`                   | integer     | no   | identity | primary key                                                                                                                    | EV    | —              |
| `case_id`              | integer     | no   | —        | `REFERENCES cases(id) ON DELETE CASCADE`                                                                                       | EV    | SEN-17         |
| `decided_at`           | timestamptz | no   | `now()`  | —                                                                                                                              | EV    | SEN-17, SUI-17 |
| `kind`                 | text        | no   | —        | `CHECK (kind IN ('exclude','reinstate'))`                                                                                      | EV    | SEN-17         |
| `exclusion_reason`     | text        | yes  | —        | `CHECK (exclusion_reason IN ('playing_time','injury_return','unusual_stakes','opponent_strength','other_confounding_factor'))` | EV    | SEN-17         |
| `reinstatement_reason` | text        | yes  | —        | `CHECK (reinstatement_reason IN ('incorrect_context_indication','criterion_unsuited_to_case'))`                                | EV    | SEN-17         |
| `comment`              | text        | yes  | —        | required for `other_confounding_factor` and `criterion_unsuited_to_case`                                                       | EV TX | SEN-17, DSN-10 |
| `previous_status`      | text        | no   | —        | `CHECK (previous_status IN ('measured','excluded'))`                                                                           | EV    | SEN-17         |
| `measured_game_id`     | integer     | no   | —        | `REFERENCES games(id) ON DELETE RESTRICT`                                                                                      | EV    | CL-SEN-12      |

Row checks: `kind = 'exclude'` iff (`exclusion_reason IS NOT NULL AND reinstatement_reason IS NULL AND previous_status = 'measured'`);
`kind = 'reinstate'` iff (`reinstatement_reason IS NOT NULL AND exclusion_reason IS NULL AND previous_status = 'excluded'`);
`comment IS NOT NULL` when the reason is `other_confounding_factor` or `criterion_unsuited_to_case`.

Index: `case_manual_decisions_case_idx (case_id, decided_at)`.

A case ruled by a manual decision keeps, in `cases.status_without_decision` (section 1.7), the status it would have without the decision: the general trend's loader (`decidedCaseOf` of `src/lib/sensitivity/trend-inputs.ts`) reads that stored value, and no decision, to give the engine the cases that a decision rules, from which the check "verdict depends on manual exclusions" compares the verdict with and without them (SEN-17, SEN-27, CL-SEN-12).

```ts
// derived: the effective decision is the latest one whose measuredGameId equals the case's;
// Lot 2 "after tip-off" is decidedAt >= the game's scheduled start (SUI-17)
```

### 1.11 `case_history_entries` — `CaseHistoryEntry`

The history of a case's status, measured game and gap (08 « Données manipulées », « Cas
limites »). A row is written only when one of these values changes, and is never updated. Its one
deletion besides the case's own: when a withdrawal, or an erasure by requalification or split,
rebuilds the case from its remaining events, the rows recorded before its new `created_at` are
deleted in that transaction (CL-SUI-17); the rebuild writes no row, and the recalculation job that
follows, the operation's own, records any change with its own cause: `recalculation` after a
withdrawal (a full job, CL-SEN-18), `event_corrected_or_removed` after a requalification or a split
(the job of the cases concerned, SEN-34 c, CL-SEN-17).

| column             | type             | null | default  | constraint or reference                                         | class | spec IDs          |
| ------------------ | ---------------- | ---- | -------- | --------------------------------------------------------------- | ----- | ----------------- |
| `id`               | integer          | no   | identity | primary key                                                     | EV    | —                 |
| `case_id`          | integer          | no   | —        | `REFERENCES cases(id) ON DELETE CASCADE`                        | EV    | SEN-08            |
| `recorded_at`      | timestamptz      | no   | `now()`  | —                                                               | EV    | SEN-08            |
| `status`           | text             | no   | —        | the values of `cases.status`                                    | EV    | SEN-07            |
| `status_reason`    | text             | yes  | —        | the values of `cases.status_reason`                             | EV    | SEN-07            |
| `measured_game_id` | integer          | yes  | —        | `REFERENCES games(id) ON DELETE RESTRICT`                       | EV    | SEN-03            |
| `normalized_gap`   | double precision | yes  | —        | —                                                               | EV    | SEN-08            |
| `gap_status`       | text             | yes  | —        | the values of `cases.gap_status`                                | EV    | SEN-09            |
| `cause`            | text             | no   | —        | the recalculation job's cause (`VerdictChangeCause`, CL-SEN-17) | EV    | SEN-37, CL-SEN-17 |

Index: `case_history_entries_case_idx (case_id, recorded_at)`.

### 1.12 `tally_exits` — `TallyExit`, and the deletion trace

One row per event that left the count, by reason, so that a profile shows its exits after the
event is gone (SEN-33, CL-SEN-26; CL-SEN-25 for the drop of a calendar-derived event). The row of a manual deletion is the deletion trace of
IMP-33 (`EventDeletionTrace`). A dismissal leaves the event in place and is counted from `events`;
a withdrawal never leaves a row (SEN-33, DSN-29).

| column            | type        | null | default  | constraint or reference                                                                                                                | class | spec IDs                  |
| ----------------- | ----------- | ---- | -------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------- |
| `id`              | integer     | no   | identity | primary key                                                                                                                            | PI    | —                         |
| `player_id`       | uuid        | no   | —        | `REFERENCES followed_players(id) ON DELETE CASCADE`                                                                                    | PI    | SEN-33                    |
| `event_type_id`   | text        | no   | —        | `REFERENCES event_types(id) ON DELETE RESTRICT`                                                                                        | PI    | SEN-33, IMP-33            |
| `exit_reason`     | text        | no   | —        | `CHECK (exit_reason IN ('merged','deleted','replaced_at_import','erased','no_longer_derived'))`                                        | PI    | SEN-33, CL-SEN-25         |
| `exited_at`       | timestamptz | yes  | —        | the deletion date, for `deleted` only; the other reasons keep only the count, with no date (SEN-33; CL-SEN-25 for `no_longer_derived`) | PI    | IMP-33, SEN-33, CL-SEN-25 |
| `import_id`       | integer     | yes  | —        | `REFERENCES imports(id) ON DELETE SET NULL`; the replacing import                                                                      | PI    | IMP-29                    |
| `deletion_reason` | text        | yes  | —        | `CHECK (deletion_reason IN ('inaccurate_fact_or_false_source','outside_type_criteria','duplicate','other'))`                           | PI    | IMP-33                    |
| `deletion_detail` | text        | yes  | —        | the short precision required for `other`                                                                                               | PI TX | IMP-33, DSN-10            |
| `public_date_on`  | date        | yes  | —        | the deleted event's public date                                                                                                        | PI    | IMP-33                    |
| `public_at`       | timestamptz | yes  | —        | when that date had a time                                                                                                              | PI    | IMP-33                    |

Row checks: `(exit_reason = 'deleted') = (deletion_reason IS NOT NULL AND public_date_on IS NOT NULL AND exited_at IS NOT NULL)`;
`exited_at IS NULL OR exit_reason = 'deleted'`; `deletion_detail IS NOT NULL` iff
`deletion_reason = 'other'`; `import_id IS NULL OR exit_reason = 'replaced_at_import'`. A calendar-derived
event dropped before its game's scheduled start leaves no row (CL-SEN-25).

Indexes: `tally_exits_player_type_idx (player_id, event_type_id)` — a profile's tally (SEN-20);
`tally_exits_type_idx (event_type_id)` — a trend's tally.

```ts
type TallyExitReason =
  'dismissed' | 'merged' | 'deleted' | 'replaced_at_import' | 'erased' | 'no_longer_derived'; // dismissed is counted from events
```

### 1.13 `calendar_derivation_requests` — `DerivationRequest`

The pending runs of the calendar derivation (2.3), so that a trigger never waits for the run and an
interrupted run resumes: the `calendar-derivation` task of the module map takes them one at a time,
chained after the statistics tasks or at the earliest pending one (CL-TAX-19, ADR 0015).

| column                 | type        | null | default  | constraint or reference                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | class | spec IDs             |
| ---------------------- | ----------- | ---- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | -------------------- |
| `id`                   | integer     | no   | identity | primary key; the run order                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | —     | —                    |
| `kind`                 | text        | no   | —        | `CHECK (kind IN ('regular','full'))`: the games started since the player's previous run and his next game, or every started game                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | —     | CL-TAX-19            |
| `player_id`            | uuid        | yes  | —        | `REFERENCES followed_players(id) ON DELETE CASCADE`; null for every active or paused player with an established mapping                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | PI    | CL-TAX-19, CL-SUI-14 |
| `event_type_id`        | text        | yes  | —        | `REFERENCES event_types(id) ON DELETE RESTRICT`; a calendar-derived type, null for both                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | —     | CL-TAX-18            |
| `cause`                | text        | no   | —        | `CHECK (cause IN ('statistics_update','collection_pass','history_stored','type_validated','type_reactivated','type_changed','birthday_changed','mapping_changed','team_change_entered','team_history_changed'))`: `team_change_entered` for the owner's entered team change, `team_history_changed` for what a game or a box-score correction shows; a `mapping_changed` need that joins a pending request of the same scope replaces that request's cause, and every other join keeps the row's cause (SS-calendar-derive changes the code of the join, which keeps the row's cause on every join today) | —     | CL-TAX-19, CL-SEN-17 |
| `follows_owner_change` | boolean     | no   | —        | true at insert when the cause is one only an owner action records (`type_validated`, `type_reactivated`, `type_changed`, `birthday_changed`, `mapping_changed`, `team_change_entered`); a need that joins the pending request leaves the flag true only when both the row and the joining need are the owner's, whatever cause the row keeps; passed by the run to the derivation reactions (2.3)                                                                                                                                                                                                         | —     | CL-TEL-21, TEL-18    |
| `requested_at`         | timestamptz | no   | `now()`  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | —     | CL-TAX-19            |
| `lease_expires_at`     | timestamptz | yes  | —        | technical: the running invocation holds it until then (TRV-30)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | —     | TRV-30               |
| `progress_cursor`      | text        | yes  | —        | technical: the next player or game to derive                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | —     | TRV-30               |

Row checks: `calendar_derivation_requests_regular_check`,
`(kind = 'regular') = (cause IN ('statistics_update','collection_pass'))` — only those two start
regular runs; `calendar_derivation_requests_follows_owner_change_check`,
`NOT follows_owner_change OR cause IN ('type_validated','type_reactivated','type_changed','birthday_changed','mapping_changed','team_change_entered')`
(migration 0006) — only an owner's cause carries the flag.

Unique: `calendar_derivation_requests_scope_key (kind, coalesce(player_id::text, ''), coalesce(event_type_id, '')) WHERE lease_expires_at IS NULL`,
a unique index on the expressions: Drizzle 0.45 cannot write `NULLS NOT DISTINCT` on a partial
index, so a request for every player or every type is keyed by the empty string, which no player's
id and no type's slug is (`src/lib/db/schema/calendar-events.ts`, migration 0003). A new need for a
scope not yet taken joins its request: a `mapping_changed` need replaces the request's cause, and
every other join keeps the row's cause; `follows_owner_change` stays true only when both the row and
the joining need are the owner's, whatever cause the row keeps. SS-calendar-derive changes the code
of the join, which keeps the row's cause on every join today. A need that arrives while a run holds
the request adds a row, run after (the derivation is idempotent).

Lifetime: deleted when its run ends, in the run's last transaction; the journal records the run
and each creation and deletion it made (CL-TAX-19). A player-data deletion cascades to his rows.

```ts
type DerivationRequestKind = 'regular' | 'full';
type DerivationCause =
  | 'statistics_update'
  | 'collection_pass'
  | 'history_stored'
  | 'type_validated'
  | 'type_reactivated'
  | 'type_changed'
  | 'birthday_changed'
  | 'mapping_changed'
  | 'team_change_entered'
  | 'team_history_changed';
```

## 2. Lifecycles

### 2.1 Detected-event status (Lot 2; DET-43 to DET-46, SEN-48)

| from      | to        | trigger                                                                           | guard                                                                                                                | side effects                                                                                                                                                                                                                                                                  |
| --------- | --------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (none)    | detected  | classification at or above the threshold, or the owner's classification or rescue | no matching historical event (DET-58); for a model-origin fact, no live withdrawal fingerprint (ADR 0017, CL-DSN-06) | event and its tracked case created pending (SUI-01); routing (DET-37 to DET-40)                                                                                                                                                                                               |
| detected  | dismissed | owner dismisses                                                                   | a reason; a comment for `other`                                                                                      | status change row with its instant, its position against tip-off derived (CL-DET-15); the event leaves every calculation, and its case too when no event of it is left undismissed, keeping its values (SEN-48, CL-VUE-03, CL-DET-09); recalculation, cause "event dismissed" |
| dismissed | detected  | owner reinstates                                                                  | —                                                                                                                    | back into the calculations; recalculation, cause "event reinstated" (CL-SEN-17)                                                                                                                                                                                               |

Historical and calendar-derived events have no status (CL-VUE-07): they exist until erased.

### 2.2 Precedence of a historical event (IMP-18, SEN-44, CL-IMP-17)

| from                | to                                        | trigger                                                                                            | guard | side effects                                                               |
| ------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------- | ----- | -------------------------------------------------------------------------- |
| (none)              | to_verify                                 | saved before its games are known                                                                   | —     | the case waits, `precedence_to_verify`                                     |
| (none) or to_verify | established, uncertain or not_established | a source precedes the first team game after the reference instant, or the measured game G is known | —     | classified against G before any shift; `uncertain` shifts once (CL-SEN-07) |
| any                 | any                                       | sources, public date, schedule or participation change (IMP-26, IMP-32)                            | —     | classified again, before any calculation                                   |

### 2.3 Calendar-derived events — the derivation (CL-TAX-18, CL-TAX-19, CL-STA-25)

The derivation (CL-TAX-18, CL-TAX-19) works for each validated calendar-derived type and each
active or paused player with an established mapping, over the official games of covered seasons.
The birthday type counts every game of his team whose day (`game_day_on`, CL-TRV-03) has his day
and month of birth — 28 February in common years for a 29 February birthday (CL-JOU-17); the
former-team type counts, per stint with a former team, the first game between his team and it after
his last game played for it in that stint, when every season in between is covered (CL-JOU-18); a
period in which he played no official game for that team is no stint (CL-JOU-18, CL-TAX-18). "His
team", at a past game and at his next game alike, is the membership of CL-STA-05 (CL-TAX-18): a team
change read from the source's player file while current ends the old membership and starts the new
one at its recorded instant; an entered one does so at its entry, and the first game he plays after
it can then make it void or end the entered membership unconfirmed (CL-JOU-03); the team chosen at addition starts his
membership at the addition when the player file gives the same team, and is otherwise an entered
change ([players.md](players.md) 1.4). The next game (STA-26) is his current team's, and it
qualifies only when he belongs to that team at its scheduled start (CL-STA-25).

- **Regular runs**, at the end of every statistics update and, in Lot 2, of every
  collection-and-detection pass: every qualifying game started since the player's previous run
  (`followed_players.last_calendar_derivation_at`), and his next game (STA-26) if it qualifies,
  gets an event when it has none. A regular run never revisits a game it has derived.
- **His history stored**: when a season of his history is stored for the first time (CL-STA-25), a full derivation for
  him (cause `history_stored`).
- **Full derivations**, over every game already started: at the validation, the reactivation and
  the substantive change of the type, for every eligible player; for one player, at a change of his
  birthday (birthday type), of his mapping, at a box-score correction that changes his team history
  (former-team type), at a team change the owner enters (both types; cause `team_change_entered`), and when his first game after it makes the
  entry void or ends its membership unconfirmed (both types; cause `team_history_changed`, which stays for what a game or a box-score correction shows). They
  create the missing events and delete those whose game no longer qualifies, started or not: after
  a void entry or an unconfirmed end, the events the entry's membership gave. These deletions are
  the exception to JOU-14 that register row JOU-14 records (CL-TAX-19).
- **Every run**, regular or full, re-checks the upcoming events of the players it covers and deletes,
  before tip-off, one whose game no longer qualifies (CL-TAX-19).

Each trigger records a `calendar_derivation_requests` row (1.13) in the transaction of the change
that calls for it, through `calendarEvents.requestDerivation` (module map section 1.7: the edit
screen's action for an entered team change; module map section 4: the statistics update and fetch,
through the hooks they pass to `games.processFetchQueue`, which calls them in the transaction of
the unit that ingested the change, for a void entry, an unconfirmed end, a box-score correction of
the team history or a stored history), and the `calendar-derivation` task runs it. In Lot 1 as in Lot 2 an upcoming
event is created only for his next game not yet started, with a case of origin `tracked`
(CL-VUE-13); in Lot 2 `game-tracking`,
chained after the derivation, then creates its tracked-case rows and alert sheet (CL-SUI-14,
CL-ALE-13). Before the derivation deletes an event and its case — an upcoming one, or one whose
game started, after a correction — it runs the derivation reactions of the module map (section
1.10): notifications, alerts, tracking, passing them the request's `follows_owner_change` (1.13),
so that alerts emits no `alert_sheet_updated` fact for a drop that follows the owner's own change
(CL-TEL-21, TEL-18). A regular run that drops such an event after the owner's change, before the
full run it requested, sends the update: at most one message the owner could have guessed, never a
lost one.

| from     | to        | trigger                                                              | guard                                                                                                                                | side effects                                                                                                                                                                     |
| -------- | --------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (none)   | (exists)  | a regular run, a season stored, a full derivation                    | the game qualifies; no live withdrawal fingerprint on the game's day itself, with no window (CL-DSN-06)                              | event with its template description and the type's current version; its case is tracked if created before the game's scheduled start, else historical (CL-VUE-13); journal entry |
| (exists) | (exists)  | a full derivation after a substantive change                         | —                                                                                                                                    | takes the new version (CL-TAX-20, CL-TAX-22)                                                                                                                                     |
| (exists) | (deleted) | a derivation run, regular or full, before the game's scheduled start | the game no longer qualifies: postponed, canceled, moved, opponent changed, no longer his team's, birthday or team history corrected | deleted with its case; no fingerprint, no counter, no tally exit (CL-SUI-14, CL-SEN-25); journal entry                                                                           |
| (exists) | (deleted) | a full derivation after the game's scheduled start                   | a correction of its inputs removes the qualification                                                                                 | deleted with its case; no fingerprint, no counter; tally exit `no_longer_derived`, a count only (CL-SEN-25); journal entry                                                       |
| (exists) | (erased)  | the owner withdraws it                                               | —                                                                                                                                    | the withdrawal of sensitive-data 2.1, with a fingerprint (CL-DSN-09)                                                                                                             |

A withdrawn player's events are neither created nor deleted while he stays withdrawn; after his
reactivation the next regular run covers the gap (CL-JOU-05, CL-TAX-19). A withdrawn type deletes
nothing: it keeps its events and cases, upcoming ones included, which are still measured and count
only in its archived profiles and trend, and gets no new event (CL-TAX-20, CL-SUI-14). Every
creation and deletion by the derivation is journaled (CL-TAX-19). These events are never dismissed;
a withdrawn one can come back only through a full derivation after its fingerprint expired
(CL-DSN-09). They never take part in duplicate matching (CL-IMP-29).

### 2.4 Case status (SEN-07, CL-SEN-05)

The state comes from the ordered rules of CL-SEN-05, re-run at every recalculation; the table lists
the transitions that rules produce.

| from                                      | to                                                                | trigger                                                           | guard                        | side effects                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ----------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (none)                                    | any                                                               | an event recorded by an import or a derivation                    | —                            | case created or event grouped (2.5); history entry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| (none)                                    | awaiting_game (`game_not_played_yet`)                             | a detected event recorded (Lot 2)                                 | —                            | its own case, written in the routing's transaction by `sensitivity.createCaseOfDetectedEvent(eventId)`: origin `tracked`, `created_at` the event's `created_at`, the reference instant taken from the event, no measured game, linked through `events.recordCaseLinks`, no history entry; `tracking.createTrackedCase(caseId)` follows, then the recalculation request the routing records, whose job attaches the case to its game as for any case, the regrouping rules of 2.5 applying unchanged when a case already stands on that game |
| awaiting_game (`game_not_played_yet`)     | measured or excluded                                              | the first game he plays is final with a usable line and baseline  | —                            | gap computed; criteria applied                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| awaiting_game (`game_not_played_yet`)     | not_measurable (`no_game_within_window`)                          | no game played within `sensitivity.maxAttachmentDays` (240 hours) | not a calendar-derived event | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| awaiting_game (`statistics_pending`)      | not_measurable (`box_score_unavailable`)                          | the sheet becomes unavailable (STA-35)                            | —                            | never slides to a later game (CL-STA-04)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| awaiting_game (`statistics_pending`)      | not_measurable (`box_score_incomplete` or `box_score_suspect`)    | the game is consolidated with that sheet                          | —                            | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| awaiting_game (`baseline_building`)       | measured or excluded, or not_measurable (`insufficient_baseline`) | the minimum is reached, or the phase ends without it              | —                            | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| awaiting_game (`precedence_to_verify`)    | per the precedence (2.2)                                          | the schedule becomes known                                        | historical event             | `not_established`: not measurable                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| awaiting_game (`dating_to_verify`)        | re-attached                                                       | the mark lifted or the reference date moved earlier (Lot 2)       | detected event               | measured game may change (CL-SEN-12)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| awaiting_game (`mapping_not_established`) | re-attached                                                       | the mapping is established                                        | —                            | may wait without limit (SEN-47)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| any (calendar-derived)                    | not_measurable (`derived_game_missed`)                            | the derived game is final and he did not play it                  | —                            | no skipping, no window (CL-SEN-03)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| measured                                  | excluded                                                          | a criterion now applies, or a manual exclusion                    | —                            | criterion rows; recalculation of profiles                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| excluded                                  | measured                                                          | manual reinstatement, or no criterion applies any more            | —                            | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| not_measurable (`box_score_unavailable`)  | measured, excluded or pending                                     | a manual refetch supplies the sheet                               | —                            | (STA-35)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| any                                       | re-attached                                                       | a corrected date, an older source, a new derivation               | —                            | measured-game change in the history; decisions on the old game stop applying and flag `manual_decision_to_review` (CL-SEN-12)                                                                                                                                                                                                                                                                                                                                                                                                               |

A season not covered by the source gives `not_measurable` (`season_not_covered`) before any
attachment (CL-SEN-05 step 2). An outage alone never changes a status (STA-36). A game the source cancels under a status the adapter does not recognize yet stays scheduled, so its cases, once its start has passed, wait with `statistics_pending` without limit, an exception to SEN-47 (CL-STA-17). Lot 2 reads
what changed rather than being called: `game-tracking`, chained after the statistics tasks,
`calendar-derivation` and `recalculation`, finds the tracked cases whose measured game was set or
changed, that left awaiting their game, or whose gap, status, baseline or category changed (SUI-12,
SUI-15, SUI-21, ALE-26, CL-ALE-12; module map section 1.10). The owner's composed actions
(exclusion, reinstatement, dismissal, corrections, the lift of the dating mark) record their
post-tip-off decision for tracking in their own transaction, through their composition caller
(module map section 1.7). In Lot 2, a case that keeps an event not dismissed is evaluated again
from those events and counts as usual in profiles and trends (CL-VUE-03, CL-SEN-28); when
dismissing or reinstating one of its events changes, at or after its measured game's scheduled
start, whether a tracked case is measured, that composed action records it as a post-tip-off
decision, an entry or an exit (CL-DET-09); a case all of whose detected events are dismissed, the last of them at or
after its expected game's scheduled start, keeps being evaluated, outside every profile, trend,
control and verdict, so that the validation table counts it apart (SUI-17); one whose last
dismissal came earlier keeps the state and gap it had until a reinstatement (SEN-48, CL-SEN-05,
CL-DET-09).

### 2.5 Case grouping (SEN-05, SEN-06, CL-VUE-03, CL-SEN-06, SUI-04)

Each event is attached on its own (its own window, precedence and shift). After each attachment
run, for each player and type:

1. Events whose walk ended on the same `measured_game_id` form one case; an event whose walk
   reached no game is a case of its own.
2. A group keeps the existing case that already has that measured game; if none has it, the case
   of the group's earliest-recorded event; otherwise a new case with the origin of the group's
   earliest-recorded event (CL-VUE-03). The earliest-recorded event is the one with the earliest
   `created_at`; of two events recorded at the same instant, as the events of one import are, since
   they share their transaction's instant, the one stored first, with the lower `id`, counts as the
   earlier.
3. Cases left without events are deleted with their history, criteria, flags and decisions; their
   events now belong to the surviving case, whose `created_at` and origin do not change (SUI-04,
   CL-VUE-03). In Lot 2 the recalculation (`sensitivity.processRecalculationJobs`) runs the
   regrouping reactions of the module map (section 1.10), in order notifications, then tracking:
   `moveCaseReferences(fromCaseId, intoCaseId)`; alerts holds no reference to a case. They run in
   the regrouping's transaction, after the events have joined the surviving case and before the
   emptied case is deleted, while the emptied case's row is still readable with its measured game
   and its gap as they were before the regrouping; the emptied case is not recalculated in between.
   When one write empties several cases of a player, the reactions run over the emptied cases in
   ascending id, so that the result does not depend on the physical order of their rows (SEN-36).
   Each moves the rows that point at the emptied case to the surviving case, or deletes them when
   that case already has one; tracking first records the exit (`regrouping_exits`, CL-SUI-16),
   tied to the emptied case's earliest-recorded detected or calendar-derived event, and records
   none for a case left with imported or hand-entered events only. The deletion of the emptied case
   then cascades to the Lot 2 rows still pointing at it (`tracking-and-validation.md`).
4. Events of other types on the same game keep their own cases, co-occurring (SEN-06).

## 3. Invariants

| rule                                                                                                                                                                                           | spec IDs                                     | enforced by                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| An event concerns exactly one followed player and one type, and names an existing sheet version                                                                                                | VUE-04, TAX-23, CL-TAX-08                    | not-null foreign keys                                                                                               |
| An event holds the DSN-06 items of its origin and no other                                                                                                                                     | DSN-06, CL-DSN-20                            | table shape; per-origin row checks                                                                                  |
| No event is ever stored with a "withdrawn" state; a withdrawal erases the row                                                                                                                  | DSN-26, glossary 4.2                         | no such value in `detected_status`                                                                                  |
| A description is one sentence within `events.maxDescriptionLength` with no quotation mark                                                                                                      | DSN-20, DSN-21, CL-DSN-03                    | writing services (import, detection, correction, derivation template)                                               |
| A historical event produces no counted case while its precedence is to verify or not established                                                                                               | IMP-18, SEN-44, CL-SEN-08                    | engine (CL-SEN-05 steps 5 and 7)                                                                                    |
| An event belongs to at most one case, of its own player and type                                                                                                                               | CL-VUE-03, SEN-05                            | `case_id` column with the composite foreign key                                                                     |
| One case per player, type and measured game; a case always holds at least one event                                                                                                            | SEN-05, CL-VUE-03                            | partial unique index; recalculation service deletes empty cases in the same transaction                             |
| A case's origin and creation instant never change, except at the rebuild of a case whose event recorded first is withdrawn, or erased by requalification or split, while the case keeps others | SUI-04, SUI-07, CL-VUE-03, CL-SUI-17         | recalculation service (no other update of these columns); the erasure step of sensitive-data.md section 2.1, step 9 |
| A measured case is a valid case: it carries no triggered criterion                                                                                                                             | SEN-07, CL-SEN-27                            | recalculation service                                                                                               |
| A manual decision applies only to the game it was made on                                                                                                                                      | CL-SEN-12                                    | engine reads `case_manual_decisions.measured_game_id`                                                               |
| Only cases holding at least one non-dismissed, non-erased event of a validated or archived type count                                                                                          | SEN-19, SEN-48                               | engine                                                                                                              |
| One calendar-derived event per player, type and game; its player, type and date are never edited                                                                                               | CL-TAX-18, ADR 0015                          | partial unique index; event service                                                                                 |
| A detected event's reference date moves earlier by itself, never later except by detaching its reference article                                                                               | DET-31                                       | detection service (Lot 2)                                                                                           |
| Every exit from the count but a withdrawal leaves a tally exit                                                                                                                                 | SEN-33; CL-SEN-25 for calendar-derived drops | the erasure step                                                                                                    |
| No rule and no action selects cases by their gap                                                                                                                                               | SEN-33, SEN-11                               | no reason value refers to performance                                                                               |

## 4. Stored or derived

| item                                                                        | stored or derived | recalculated when                                                                                                                                                            | spec IDs                             |
| --------------------------------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Every case column but identity, origin and `created_at`                     | stored            | each recalculation job covering the case (SEN-34)                                                                                                                            | SEN-07 to SEN-17, CL-SEN-16          |
| Status of a decided case without its decision (`status_without_decision`)   | stored            | same: written by the recalculation with the rest of the case's row, from the engine's `EvaluatedCase.statusWithoutDecision`; null while no decision rules the case           | SEN-17, SEN-27, CL-SEN-12            |
| Triggered criteria, review flags                                            | stored            | same; acknowledgments kept while the flag's game is unchanged                                                                                                                | SEN-11, SEN-16                       |
| Reference instant of a case and its origin                                  | stored            | same, from its events (CL-SEN-02)                                                                                                                                            | SEN-01, SEN-05                       |
| Valid case                                                                  | derived           | `status = 'measured'`                                                                                                                                                        | SEN-07, CL-SEN-27                    |
| Co-occurring mark and the other types                                       | derived           | cases of the same player and measured game, other types                                                                                                                      | SEN-06                               |
| Uncertain-precedence mention                                                | derived           | `reference_instant_origin = 'uncertain_precedence_shift'`                                                                                                                    | SEN-44                               |
| Effective manual decision, "after tip-off"                                  | derived           | on read                                                                                                                                                                      | SEN-17, SUI-17, CL-SEN-12            |
| Recording timing of a tracked case (Lot 2)                                  | derived           | `created_at` against the measured game's scheduled start                                                                                                                     | SUI-06                               |
| « Détecté après le coup d'envoi » and the position of a dismissal (Lot 2)   | derived           | the creation or dismissal instant against the measured game's scheduled start, else the expected game's; with neither known, the mark is not set and a dismissal is "before" | DET-33, DET-46, CL-DET-15, CL-DET-16 |
| Grouped-event count of a case                                               | derived           | its events minus one                                                                                                                                                         | SEN-20, SEN-32                       |
| Expected game of a detected event (Lot 2)                                   | derived           | first team game after the reference instant, moved to the next one when it is postponed or he is known not to have played it (SUI-18)                                        | SUI-03, SUI-18, ALE-15, CL-BKT-23    |
| Reference article of a detected event (Lot 2)                               | held by Lot 2     | `article_attachments`, at every attachment change                                                                                                                            | DET-30, CL-DET-27                    |
| Basis of a calendar-derived event (birthday, last game for the former team) | derived           | on read, from the player's birthday and box scores                                                                                                                           | CL-VUE-15                            |

## 5. Exchange formats

None of this area's own: historical events arrive through the research result
([backtest-and-import.md](backtest-and-import.md) section 5), detected events through detection
(`detection.md`).

## 6. Rulings applied

- ADR 0015, CL-VUE-12, CL-DSN-20: the third origin `calendar`, its reduced
  data and its game.
- CL-VUE-03, CL-SEN-06, SUI-04: the case key and the grouping rule of 2.5.
- CL-VUE-07: no status on historical and calendar-derived events.
- CL-VUE-13: the origin of a calendar-derived case.
- CL-SEN-02, CL-SEN-07: the reference instant of each kind of event and the single shift.
- CL-SEN-03, CL-SEN-05: the ordered state rules and the reason `derived_game_missed`
  (glossary section 10).
- CL-SEN-09, CL-SEN-10: absence runs within the season, the not-evaluable stakes; a team game that
  is not final yet, before the measured game, counts neither as played nor as missed in the absence
  run, as the consecutive team games missed of STA-46 are counted.
- CL-SEN-11, CL-SEN-12: the ejection flag stays empty with the chosen source; decisions bound to
  their game and the new flag `manual_decision_to_review`.
- CL-SEN-25, CL-SEN-26: the exit reason `no_longer_derived` as a dateless count, beside the
  journal entry of the drop, nothing for a drop before tip-off; exits keep a profile alive.
- CL-TAX-18, CL-TAX-19, CL-TAX-20, CL-JOU-17, CL-SUI-14: the derivation's regular runs, full
  derivations, upcoming events, a withdrawn type that deletes nothing, and the 28 February rule;
  `last_calendar_derivation_at` on the player.
- CL-TAX-22: when an event's sheet version is replaced, distribution after a split included.
- CL-DSN-09: calendar-derived events can be withdrawn; never dismissed.
- CL-DET-06, CL-DET-07, CL-DET-10, CL-DET-15, CL-DET-16, CL-DET-26, CL-DET-27 (Lot 2 rulings on
  shared columns): a lifted dating mark is never set again; a detected event with only owner-origin
  results has no detection confidence; the possible-duplicate mark is lifted by "not the same fact";
  the dismissal position and the late-detection mark are derived, not stored, where the glossary
  records a dismissal timing; an owner-added source gets a cautious instant and a precision; a
  coverage-threshold type is dated when its threshold is met.
- CL-IMP-09, CL-IMP-16, CL-IMP-25: dates stored as calendar date, instant and offset; the order of
  sources; the link check.
- CL-DSN-03, CL-IMP-05, CL-DSN-15: the quotation-mark set, apostrophes always passing; no old free
  text in corrections.
- CL-DSN-15, CL-STA-26, IMP-32, D-20: before and after values for the structured fields of a
  detected event and the context of a calendar-derived event; for a historical event the date and
  the fields changed only; never an earlier free text.
- Glossary row « précision » (section 3.3) and `DatePrecision`: a historical date-only public date
  has the precision `approximate`, a timed one `exact` (COL-20's definitions applied to the
  research's dates).
- CL-VUE-12 and the glossary's `EventOrigin`: the third origin is stored `calendar`, never
  `schedule`.
- Lot 2 requests (detection.md section 8): `detected_status`, an immutable `created_at`,
  `reference_date_rule`, the three stored marks, the owner-added source with its precision, and the
  detected-event actions in `event_corrections`. The reference article is not a column of `events`:
  no core table may reference a Lot 2 table, so `article_attachments` tells which attachment gives
  the reference date.
- Module map: the derivation runs from durable requests (`DerivationRequest`, 1.13).
- Own choice: `measured_game_id` also holds the blocking game while a case waits for it, so that a
  second same-type event before the same game joins the pending case (SUI-04) and tracked cases
  keep a stable identity.
- CL-SEN-28: when the grouped events' context indications disagree, the flagged conditions of
  SEN-13 and SEN-14 hold if any counted event of the case carries `yes` or `high`.
- `event_import_warnings.kind` takes the event-scope values of the glossary's `ImportWarningKind`
  (section 1.3); own choice: `event_corrections.field` is a new code list, listed in README
  section 6.
- Own choice: `acknowledged_at` on review flags gives the SEN-16 to-do item an end when the owner
  keeps the case as it is.
- Own choice: the composite foreign key of `events.case_id`, `events_case_fk`, is `ON DELETE
RESTRICT` (`src/lib/db/schema/events.ts`): Drizzle cannot write the column list of
  `SET NULL (case_id)`, and a plain `SET NULL` would also null `player_id` and `event_type_id`, which
  are not null; the service that deletes a case clears `case_id` first.

## 7. Diagram

```mermaid
erDiagram
  followed_players ||--o{ events : concerns
  event_types ||--o{ events : "counts under"
  type_sheet_versions ||--o{ events : "qualified under"
  events ||--o{ event_sources : cites
  events ||--o{ event_import_warnings : "import warnings"
  events ||--o{ event_marks : "Lot 2 marks"
  events ||--o{ event_status_changes : "Lot 2 dismissals"
  events ||--o{ event_corrections : "correction history"
  imports ||--o{ events : "origin import"
  games ||--o{ events : "derived game"
  cases ||--|{ events : groups
  games ||--o{ cases : "measured game"
  cases ||--o{ case_triggered_criteria : "excluded by"
  cases ||--o{ case_review_flags : "flagged"
  cases ||--o{ case_manual_decisions : "decided"
  cases ||--o{ case_history_entries : history
  followed_players ||--o{ tally_exits : "left the count"
  followed_players ||--o{ calendar_derivation_requests : "derivation runs"
  event_types ||--o{ calendar_derivation_requests : "calendar-derived type"
```
