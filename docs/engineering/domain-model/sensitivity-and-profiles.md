# Sensitivity and profiles

Sensitivity profiles, general trends, the verdict history and the recalculation jobs that write
them (`docs/08-sensibilite-et-verdict.md`). Profiles and trends are stored results of a
deterministic recalculation from stored data (SEN-36); the cases they count, with their states,
reasons and gaps, are in [events-and-cases.md](events-and-cases.md); the parameter values a result
was computed with are referenced through `parameter_snapshots` ([operations.md](operations.md)).
Conventions are in the [README](README.md).

## 1. Entities

### 1.1 `sensitivity_profiles` — `SensitivityProfile`

The calculation for one player, one type and one view (SEN-19 to SEN-27, SEN-21). A profile exists
for a validated type, or a withdrawn one shown archived, while its tally holds at least one event,
the events that left the count included and withdrawn ones excepted (SEN-19, CL-SEN-26). While the
birthday type is validated, a followed player without a recorded birthday also has a birthday
profile: an empty tally, every count 0, the verdict inconclusive, whose page only says why, with the mention
"birthday not recorded: no birthday events" (glossary section 7.2; record 0015, CL-SEN-26,
CL-JOU-16). Every view is computed in full at each recalculation (CL-SEN-19). In
Lot 1 a case is historical except that of a calendar-derived event created before its game's
scheduled start, which is tracked in Lot 1 as in Lot 2 (CL-VUE-13, CL-IHM-24); the views on one
origin only are shown in Lot 2 (SEN-21).

| column                          | type             | null | default  | constraint or reference                                                                                                                    | class | spec IDs          |
| ------------------------------- | ---------------- | ---- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ----- | ----------------- |
| `id`                            | integer          | no   | identity | primary key                                                                                                                                | EV    | —                 |
| `player_id`                     | uuid             | no   | —        | `REFERENCES followed_players(id) ON DELETE CASCADE`                                                                                        | EV    | SEN-19            |
| `event_type_id`                 | text             | no   | —        | `REFERENCES event_types(id) ON DELETE RESTRICT`                                                                                            | EV    | SEN-19            |
| `view`                          | text             | no   | —        | `CHECK (view IN ('all_cases','historical_only','tracked_only'))`                                                                           | —     | SEN-21, CL-SEN-19 |
| `event_count`                   | integer          | no   | —        | events counted (exits excluded)                                                                                                            | EV    | SEN-20, SEN-32    |
| `case_count`                    | integer          | no   | —        | —                                                                                                                                          | EV    | SEN-20, SEN-32    |
| `grouped_event_count`           | integer          | no   | —        | events joined to an existing case                                                                                                          | EV    | SEN-20, SEN-32    |
| `awaiting_count`                | integer          | no   | —        | cases awaiting their game                                                                                                                  | EV    | SEN-20            |
| `valid_count`                   | integer          | no   | —        | n, the measured cases                                                                                                                      | EV    | SEN-20, SEN-38    |
| `excluded_count`                | integer          | no   | —        | —                                                                                                                                          | EV    | SEN-20            |
| `manually_excluded_count`       | integer          | no   | —        | of which by a manual decision                                                                                                              | EV    | SEN-20, SEN-27    |
| `not_measurable_count`          | integer          | no   | —        | —                                                                                                                                          | EV    | SEN-20            |
| `co_occurring_count`            | integer          | no   | —        | —                                                                                                                                          | EV    | SEN-06, SEN-20    |
| `provisional_gap_count`         | integer          | no   | —        | cases whose gap is provisional                                                                                                             | EV    | SEN-20            |
| `historical_valid_count`        | integer          | no   | —        | valid cases of historical origin                                                                                                           | EV    | SEN-21, IHM-46    |
| `tracked_valid_count`           | integer          | no   | —        | valid cases of tracked origin                                                                                                              | EV    | SEN-21, IHM-46    |
| `tally_reasons`                 | jsonb            | no   | —        | immutable snapshot: counts by awaiting reason, by not-measurable reason and by triggered criterion                                         | EV    | SEN-20            |
| `exit_counts`                   | jsonb            | no   | —        | immutable snapshot: events that left the count, by `TallyExitReason`; never a withdrawal                                                   | EV    | SEN-20, SEN-33    |
| `low_research_confidence_count` | integer          | no   | —        | valid cases resting on a low-confidence event; calendar-derived cases never counted                                                        | EV    | SEN-43, CL-SEN-03 |
| `mean_gap`                      | double precision | yes  | —        | null when n = 0                                                                                                                            | EV    | SEN-20, CL-SEN-15 |
| `gap_dispersion`                | double precision | yes  | —        | sample deviation of the valid gaps; null when n < 2                                                                                        | EV    | SEN-20, CL-SEN-15 |
| `retained_dispersion`           | double precision | yes  | —        | max(dispersion, 1), 1 when n < 2; null when n = 0                                                                                          | EV    | SEN-22            |
| `expected_noise`                | double precision | yes  | —        | null when n = 0                                                                                                                            | EV    | SEN-22            |
| `signal_to_noise`               | double precision | yes  | —        | null when n = 0                                                                                                                            | EV    | SEN-22            |
| `range_low`                     | double precision | yes  | —        | mean − 2 × noise                                                                                                                           | EV    | SEN-22, SEN-38    |
| `range_high`                    | double precision | yes  | —        | mean + 2 × noise                                                                                                                           | EV    | SEN-22, SEN-38    |
| `above_zero_count`              | integer          | no   | —        | —                                                                                                                                          | EV    | SEN-20, SEN-39    |
| `below_zero_count`              | integer          | no   | —        | —                                                                                                                                          | EV    | SEN-20, SEN-39    |
| `verdict_level`                 | text             | no   | —        | `CHECK (verdict_level IN ('inconclusive','possible','probable'))`                                                                          | EV    | SEN-23            |
| `verdict_direction`             | text             | yes  | —        | `CHECK (verdict_direction IN ('increase','decrease'))`                                                                                     | EV    | SEN-24            |
| `is_fragile`                    | boolean          | no   | —        | the robustness test, run only when n reaches the threshold                                                                                 | EV    | SEN-26, CL-SEN-14 |
| `profile_confidence`            | text             | no   | —        | `CHECK (profile_confidence IN ('low','medium','high'))`                                                                                    | EV    | SEN-25            |
| `confidence_step_down_reasons`  | text[]           | no   | `'{}'`   | `CHECK (confidence_step_down_reasons <@ ARRAY['high_dispersion','high_doubtful_share','fragile_verdict'])`                                 | EV    | SEN-25            |
| `control_case_count`            | integer          | no   | —        | valid cases plus excluded cases with a computable gap                                                                                      | EV    | SEN-27            |
| `control_mean_gap`              | double precision | yes  | —        | —                                                                                                                                          | EV    | SEN-27            |
| `control_range_low`             | double precision | yes  | —        | mean − 2 × noise of the control: `control_mean_gap` minus twice its expected noise; null exactly when `control_mean_gap` is null           | EV    | SEN-27, SEN-38    |
| `control_range_high`            | double precision | yes  | —        | mean + 2 × noise of the control; null exactly when `control_mean_gap` is null                                                              | EV    | SEN-27, SEN-38    |
| `control_verdict_level`         | text             | no   | —        | values of `verdict_level`                                                                                                                  | EV    | SEN-27            |
| `control_verdict_direction`     | text             | yes  | —        | values of `verdict_direction`                                                                                                              | EV    | SEN-27            |
| `depends_on_manual_exclusions`  | boolean          | no   | —        | undoing every manual decision would change level or direction                                                                              | EV    | SEN-27            |
| `valid_case_threshold`          | smallint         | no   | —        | the parameter in force at this calculation                                                                                                 | —     | SEN-20, SEN-31    |
| `parameter_snapshot_id`         | integer          | no   | —        | `REFERENCES parameter_snapshots(id) ON DELETE RESTRICT`, named `sensitivity_profiles_parameter_snapshot_id_fk`; every parameter value used | —     | SEN-36, TRV-35    |
| `computed_at`                   | timestamptz      | no   | —        | date of the last calculation                                                                                                               | —     | SEN-20            |

Row checks:

- `event_count = case_count + grouped_event_count` and
  `case_count = awaiting_count + valid_count + excluded_count + not_measurable_count` (SEN-32).
- `valid_count = historical_valid_count + tracked_valid_count`.
- `(verdict_level = 'inconclusive') = (verdict_direction IS NULL)`, and the same for the control
  verdict (SEN-24).
- `(valid_count = 0) = (mean_gap IS NULL)`; `valid_count < 2` iff `gap_dispersion IS NULL`.
- `sensitivity_profiles_control_range_check`: `(control_range_low IS NULL) = (control_mean_gap IS NULL)
AND (control_range_high IS NULL) = (control_mean_gap IS NULL)` (SEN-27, SEN-38;
  `src/lib/db/schema/sensitivity-profiles.ts`).

Unique: `sensitivity_profiles_key (player_id, event_type_id, view)`.

Indexes: the unique index serves the player page and the profile detail;
`sensitivity_profiles_type_view_idx (event_type_id, view)` serves the profile list by type, the
alert sheet's copy (Lot 2) and the evaluated pairs of SEN-41.

Deletion: with the player; by a withdrawal or player deletion that leaves the pair with no event in
its tally, together with its verdict history (CL-SEN-18); by the job that finds a profile no longer
meeting the existence rule, such as an empty birthday profile once the birthday is recorded without
bringing an event, or once the birthday type is no longer validated.

```ts
type ProfileView = 'all_cases' | 'historical_only' | 'tracked_only';
type Verdict =
  | { level: 'inconclusive'; direction: null }
  | { level: 'possible' | 'probable'; direction: 'increase' | 'decrease' };
type ProfileConfidence = 'low' | 'medium' | 'high';
```

### 1.2 `general_trends` — `GeneralTrend`

The same calculation for one type and one view over all followed players, each case weighing the
same (SEN-28 to SEN-30). Archived when the type is withdrawn (SEN-19); a withdrawn player's valid
cases keep counting (H-JOU-07).

Columns: every
column of `sensitivity_profiles` from `event_count` to `computed_at` with the same types and checks,
except that `confidence_step_down_reasons` also admits `dominant_player` (SEN-29), the control range
`control_range_low` and `control_range_high` included, under `general_trends_control_range_check`.
The reference of its `parameter_snapshot_id` is named `general_trends_parameter_snapshot_id_fk`.
Plus:

| column                        | type    | null | default  | constraint or reference                                                             | class | spec IDs          |
| ----------------------------- | ------- | ---- | -------- | ----------------------------------------------------------------------------------- | ----- | ----------------- |
| `id`                          | integer | no   | identity | primary key                                                                         | —     | —                 |
| `event_type_id`               | text    | no   | —        | `REFERENCES event_types(id) ON DELETE RESTRICT`                                     | —     | SEN-28            |
| `view`                        | text    | no   | —        | `CHECK (view IN ('all_cases','historical_only','tracked_only'))`                    | —     | SEN-21, CL-SEN-19 |
| `distinct_player_count`       | integer | no   | —        | players with at least one valid case                                                | —     | SEN-28, SEN-29    |
| `top_contributor_valid_count` | integer | no   | —        | valid cases of the player who brings the most; the share is this over `valid_count` | —     | SEN-28, SEN-29    |

The trend carries no `player_id`, so its tally is classed `EV` only through its counts; it names no
player.

Unique: `general_trends_key (event_type_id, view)`.

Deletion: a trend left with no event by a withdrawal is erased with its verdict history (CL-SEN-18).

### 1.3 `verdict_history_entries` — `VerdictHistoryEntry`

Every change of verdict level or direction, or of profile confidence, with its cause (SEN-37).
Written for the default view only, in the transaction that writes the profile's or trend's new
values, player by player as the job advances; the job's end writes none and deletes the job (§1.4; CL-SEN-16,
CL-SEN-19).

| column                   | type        | null | default  | constraint or reference                                                                                                                                                                                          | class | spec IDs                  |
| ------------------------ | ----------- | ---- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------- |
| `id`                     | integer     | no   | identity | primary key                                                                                                                                                                                                      | EV    | —                         |
| `sensitivity_profile_id` | integer     | yes  | —        | `REFERENCES sensitivity_profiles(id) ON DELETE CASCADE`, named `verdict_history_entries_sensitivity_profile_id_fk`                                                                                               | EV    | SEN-37                    |
| `general_trend_id`       | integer     | yes  | —        | `REFERENCES general_trends(id) ON DELETE CASCADE`                                                                                                                                                                | EV    | SEN-37                    |
| `changed_at`             | timestamptz | no   | `now()`  | the instant the job wrote the new values                                                                                                                                                                         | EV    | SEN-37, CL-SEN-18         |
| `old_verdict_level`      | text        | no   | —        | values of `verdict_level`                                                                                                                                                                                        | EV    | SEN-37                    |
| `old_verdict_direction`  | text        | yes  | —        | values of `verdict_direction`                                                                                                                                                                                    | EV    | SEN-37                    |
| `old_profile_confidence` | text        | no   | —        | values of `profile_confidence`                                                                                                                                                                                   | EV    | SEN-37                    |
| `new_verdict_level`      | text        | no   | —        | values of `verdict_level`                                                                                                                                                                                        | EV    | SEN-37                    |
| `new_verdict_direction`  | text        | yes  | —        | values of `verdict_direction`                                                                                                                                                                                    | EV    | SEN-37                    |
| `new_profile_confidence` | text        | no   | —        | values of `profile_confidence`                                                                                                                                                                                   | EV    | SEN-37                    |
| `cause`                  | text        | no   | —        | `CHECK (cause IN ('new_cases','stats_correction','baseline_updated','manual_decision','event_dismissed','parameter_change','recalculation','event_corrected_or_removed','event_reinstated','taxonomy_changed'))` | EV    | SEN-37, SEN-48, CL-SEN-17 |

Row check: exactly one of `sensitivity_profile_id` and `general_trend_id` is not null; at least one
old value differs from its new value.

Indexes: `verdict_history_entries_profile_idx (sensitivity_profile_id, changed_at)` and
`verdict_history_entries_trend_idx (general_trend_id, changed_at)` serve the history views.

A withdrawal's or a player deletion's changes carry `recalculation` and nothing else (SEN-48,
CL-SEN-18). The entries written earlier for actions on the withdrawn event — `event_dismissed`,
`event_reinstated`, `manual_decision`, `event_corrected_or_removed` — name no event and stay with
their profile and date, an accepted residual limit (CL-SEN-18).

```ts
type VerdictChangeCause =
  | 'new_cases'
  | 'stats_correction'
  | 'baseline_updated'
  | 'manual_decision'
  | 'event_dismissed'
  | 'parameter_change'
  | 'recalculation'
  | 'event_corrected_or_removed'
  | 'event_reinstated'
  | 'taxonomy_changed';
```

### 1.4 `recalculation_jobs` — the recorded recalculations

Every change SEN-34 or SEN-35 lists records a job in its own transaction, with its scope and its
cause; jobs run one at a time in the order recorded, chunked from the external trigger when they do
not fit one request (CL-SEN-16).

| column                  | type        | null | default     | constraint or reference                                                                                                                                                                                                                                                   | class | spec IDs          |
| ----------------------- | ----------- | ---- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----------------- |
| `id`                    | integer     | no   | identity    | primary key; the run order                                                                                                                                                                                                                                                | —     | CL-SEN-16         |
| `recorded_at`           | timestamptz | no   | `now()`     | —                                                                                                                                                                                                                                                                         | —     | CL-SEN-16         |
| `scope`                 | text        | no   | —           | `CHECK (scope IN ('import','statistics_update','event_or_case_change','full'))`; items a to d of SEN-34                                                                                                                                                                   | —     | SEN-34            |
| `player_ids`            | uuid[]      | yes  | —           | players concerned; null with `full`                                                                                                                                                                                                                                       | PI    | SEN-34            |
| `event_type_ids`        | text[]      | yes  | —           | types concerned (their trends); null means every type of those players; a job of players redoes their profiles of every type whatever types it names, its trends being those of the named types and of its players' profiles, cases and events when it starts (CL-SEN-33) | —     | SEN-34            |
| `game_ids`              | integer[]   | yes  | —           | the new or modified games a statistics update signals (STA-32)                                                                                                                                                                                                            | —     | STA-32, SEN-34    |
| `cause`                 | text        | no   | —           | values of `VerdictChangeCause`; never merged with another cause                                                                                                                                                                                                           | —     | SEN-37, CL-SEN-17 |
| `status`                | text        | no   | `'pending'` | `CHECK (status IN ('pending','running'))`; a job is deleted when it ends                                                                                                                                                                                                  | —     | CL-SEN-16         |
| `started_at`            | timestamptz | yes  | —           | —                                                                                                                                                                                                                                                                         | —     | CL-SEN-16         |
| `lease_expires_at`      | timestamptz | yes  | —           | technical: neither written nor read on `main`, since passes never overlap (the scheduler's single lease) and each unit locks the job's row; it stays null (CL-SEN-33)                                                                                                     | —     | TRV-30, CL-TRV-07 |
| `progress_cursor`       | text        | yes  | —           | technical: where the next chunk resumes, a JSON `JobCursor` (`phase`, `after`, `trendTypes`, `profileCount`; `src/lib/sensitivity/job-scopes.ts`), which each unit saves on the job's row in its own transaction (`saveCursor` of `job-units.ts`)                         | —     | TRV-30            |
| `parameter_snapshot_id` | integer     | yes  | —           | `REFERENCES parameter_snapshots(id) ON DELETE RESTRICT`, named `recalculation_jobs_parameter_snapshot_id_fk`; set when it starts                                                                                                                                          | —     | SEN-36            |

Row check: `scope = 'full'` iff `player_ids IS NULL`.

Unique: `recalculation_jobs_one_running_key ((true)) WHERE status = 'running'` — one job at a time.

Indexes: the primary key's order serves the runner and the
"recalculation in progress" notice (SEN-36).

Lifetime: a job is deleted in the transaction that ends its last chunk. Nothing reads a finished
job, and its scope and cause would keep, for a withdrawn event, the player and type of each action
the owner took on it, beside a journal entry that no longer names it (TRV-41, DSN-27, DSN-29); its
`profile_recalculation` journal entry names neither player nor type (§2.1). A player-data deletion
removes his id from the pending and running jobs and deletes a job left with no player
(`sensitivity.erasePlayerJobs`, CL-JOU-06); a job running between two of its chunks is reached the
same way, so no job keeps his identifier.

### 1.5 `profile_value_versions` — `ProfileValueVersion`

The history of the historical-only view: for each player–type profile and each type's trend in
that view, a row per change of its values with the instant it took effect, never updated, replaced
after a withdrawal and pruned by the daily purge (below), which Lot 2
tracking reads to build forecast versions and freeze the last one before tip-off (SUI-08, SUI-09,
CL-SEN-19, CL-SUI-03). The glossary's `ProfileSnapshot` is the alert sheet's frozen copy, hence
another name.

| column                   | type             | null | default  | constraint or reference                                                                                                                                                                                                              | class | spec IDs          |
| ------------------------ | ---------------- | ---- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- | ----------------- |
| `id`                     | integer          | no   | identity | primary key                                                                                                                                                                                                                          | EV    | —                 |
| `sensitivity_profile_id` | integer          | yes  | —        | `REFERENCES sensitivity_profiles(id) ON DELETE CASCADE`, named `profile_value_versions_sensitivity_profile_id_fk`; a profile of view `historical_only`                                                                               | EV    | SUI-08, CL-SEN-19 |
| `general_trend_id`       | integer          | yes  | —        | `REFERENCES general_trends(id) ON DELETE CASCADE`; a trend of view `historical_only`                                                                                                                                                 | EV    | SUI-09, CL-SEN-19 |
| `effective_at`           | timestamptz      | no   | —        | the instant the job wrote these values, the row's `computed_at` (CL-SEN-16), except the single version that replaces all the others, effective as the Deletion paragraph below says (CL-SEN-18)                                      | EV    | SUI-08, CL-SUI-03 |
| `recorded_at`            | timestamptz      | yes  | —        | the instant of the job that wrote the version (`recordVersion` of `src/lib/sensitivity/profile-store.ts`); null for a row written before migration `0017_value_version_recorded_at`, which reads as written at its effective instant | EV    | CL-SEN-18         |
| `valid_count`            | integer          | no   | —        | —                                                                                                                                                                                                                                    | EV    | SUI-08            |
| `mean_gap`               | double precision | yes  | —        | null when no valid case                                                                                                                                                                                                              | EV    | SUI-08            |
| `verdict_level`          | text             | no   | —        | values of `verdict_level`                                                                                                                                                                                                            | EV    | SUI-08            |
| `verdict_direction`      | text             | yes  | —        | values of `verdict_direction`                                                                                                                                                                                                        | EV    | SUI-08            |
| `profile_confidence`     | text             | no   | —        | values of `profile_confidence`                                                                                                                                                                                                       | EV    | SUI-08            |
| `valid_case_threshold`   | smallint         | yes  | —        | the case threshold, the parameter `sensitivity.minValidCases` in force at this calculation; null for a row of a general trend                                                                                                        | EV    | SUI-08            |

Row checks: exactly one of `sensitivity_profile_id` and `general_trend_id` is not null;
`(verdict_level = 'inconclusive') = (verdict_direction IS NULL)`;
`profile_value_versions_threshold_check`,
`(sensitivity_profile_id IS NULL) = (valid_case_threshold IS NULL)`, the threshold set exactly when
the row is a profile's. The referenced
row's view is `historical_only` (recalculation service).

Written by the job, in the transaction that writes the profile or trend, when one of its values
differs from its latest version or it has none; never updated. The writer counts the case threshold
as a sixth value of a profile's version, so that a change of the threshold shows through the
versions that its recalculation writes.

Indexes: `profile_value_versions_profile_idx (sensitivity_profile_id, effective_at)` and
`profile_value_versions_trend_idx (general_trend_id, effective_at)` — "the values in force at
instant t" for a pair or a type (SUI-08, SUI-09). Two versions at one instant are ordered by the
instant, then by `id`, the later row winning, as `params.valueAt` breaks the same tie, and the
engine's `inHistoryOrder` of `src/lib/stats-engine/tracking/forecast.ts` sorts by `effectiveAt`,
then `id`.

Deletion: with its profile or trend, so a withdrawal or player deletion that erases them erases
these rows too (CL-SEN-18). The versions also leave no trace of a withdrawal on a profile or trend
that survives it (SEN-33, DSN-29, CL-SEN-18): the full job that follows a withdrawal, a player-data
deletion (JOU-24, which withdraws each of his events; sensitive-data.md section 2.2) or a restore's
re-application of the withdrawal ledger (CL-TRV-06; operations.md section 2.5) replaces all the
versions of every historical-only profile and trend whose values it changes by one version holding
the new values, effective at the creation of the earliest tracked case of that pair (for a trend, of
that type) whose measured game has not started — before the scheduled start of its measured game, or
of its expected game while no measured game is established, or at any time while no game is known —,
or at the job's instant when there is none; a waiting case whose expected game has started keeps its
forecast versions, since SUI-09 freezes the last one before that start, and gets a version dated at
the job's instant when the job changes its forecast (CL-SUI-03; tracking-and-validation.md section
1.8), unless it has no version, such as a case that the operation's rebuild turned tracked at or
after that start: that case gets none (CL-SUI-17) — unless SUI-18 moves its expected game: it then
gets versions like any waiting case (SUI-09) —, and CL-SUI-18 freezes « sans pronostic »; so no
count or mean gap from before the withdrawal stays in the history of the historical-only view to be
compared with the new one.

Outside a withdrawal, versions are kept only while needed. The daily purge keeps, for each pair and
each type's trend, every value version from the last one in force at the creation of the earliest
tracked case that still needs them: a case awaiting its game whose game, measured or expected, has
not started or is not known; a case awaiting its game whose game has started while its forecast is
not settled (`tracked_cases.forecast_state` unset); and a case whose measured game file 08 has
established while its forecast is not settled. With no such case, it keeps only the latest version.
A tracked case awaiting its game that waits for the owner (`mapping_not_established`,
`dating_to_verify`, `precedence_to_verify`) holds the pair's and the type's versions after its
expected game's start until the owner acts. As built, `holdingTimings` of
`src/lib/sensitivity/tracked-case-timing.ts` reads the tracked cases of status `awaiting_game` and
those with `forecast_state` unset whose measured game is established by the rule of
`isMeasuredGameEstablished` (measured or excluded, or held at `baseline_building`,
`insufficient_baseline`, `box_score_incomplete` or `box_score_suspect`), and
`purgeValueVersions(tx, at)` of `value-version-purge.ts` keeps the versions that those of them still
need, as `doesNeedVersions` judges: `isWaiting(timing, at) || !timing.isForecastSettled`.

As built: only the full job of cause `recalculation` replaces the versions of a profile or a trend
by one (`versionWrite` of `src/lib/sensitivity/job-units.ts`:
`job.scope === 'full' && job.cause === 'recalculation'`): the job that follows a withdrawal, a
player-data deletion or a restore's re-application of the withdrawal ledger, and the full
recalculation that the owner asks for, which is the same job; every other job appends one only when
one of the values that the versions keep changed, and the full job of cause `recalculation` replaces
them only when a value of the row changed (`recordVersion` of `src/lib/sensitivity/profile-store.ts`
returns early when `hasSameValues` finds the stored row unchanged). The single version is dated from
the waiting tracked cases (`trackedCaseTimings` of `tracked-case-timing.ts`). A waiting tracked case
is a case of origin `tracked` and status `awaiting_game` whose measured game, else expected game,
has not started at the instant, or which has no known game (`trackedCaseTimings` and `isWaiting` of
`tracked-case-timing.ts`; CL-SEN-18, CL-SEN-33).

```ts
type ConclusiveLevel = Exclude<VerdictLevel, 'inconclusive'>;
type ProfileValueVersion = Readonly<{
  id: number; // orders two versions at one instant
  effectiveAt: EpochMs;
  recordedAt: EpochMs; // the job's instant (`recordedAt` of `profileValueVersionsUntil`)
  validCount: number;
  profileConfidence: ProfileConfidence;
  validCaseThreshold: number | null; // null for a trend
}> &
  (
    | Readonly<{ verdictLevel: 'inconclusive'; verdictDirection: null; meanGap: number | null }>
    | Readonly<{
        verdictLevel: ConclusiveLevel;
        verdictDirection: VerdictDirection;
        meanGap: number;
      }>
  ); // of a historical-only profile or trend; the engine's `ValueVersion`, `PairValueVersion` and `TrendValueVersion` of `src/lib/stats-engine/tracking/forecast.ts` carry `id` and, for a pair, `validCaseThreshold`
```

## 2. Lifecycles

### 2.1 Recalculation job (CL-SEN-16)

| from    | to        | trigger                                                 | guard                                      | side effects                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------- | --------- | ------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (none)  | pending   | a change listed by SEN-34 or SEN-35, in its transaction | —                                          | profiles and trends it covers show "recalculation in progress"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| pending | running   | right after the commit, or the next trigger wake-up     | it is the oldest pending job; none running | `parameter_snapshot_id`, `started_at` and the first `progress_cursor` set, in the transaction of the job's first unit (`started` of `full-recalculation.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| running | running   | a chunk ends                                            | —                                          | cases written; each profile and trend written whole, with its verdict-history entries (default view) and its value version (historical-only view); `progress_cursor` moved; one unit, one player or one trend, per transaction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| running | (deleted) | the last chunk ends                                     | —                                          | the job deleted in that transaction, the one of the last trend's unit, or of a unit of its own when it has no trend left (`isLastJobEnded` of `src/lib/sensitivity/job-units.ts`); journal entry of the key `profiles_recalculated`, of category `profile_recalculation`, with the parameters `cause` (the job's) and `profileCount` (the profiles written or erased), written in that same transaction (the catalog of `src/lib/journal/catalog-machinery.ts`; `src/lib/sensitivity/full-recalculation.ts`), naming no player and no type (TRV-41, DSN-29); the triggering operation reports itself complete; Lot 2 reads the change: `game-tracking`, chained after `recalculation`, compares each open sheet's frozen sections with the current default-view profiles (ALE-19, module map section 1.10) |
| running | running   | an invocation ends before the job does                  | —                                          | the next wake-up resumes from `progress_cursor`, the running job before any pending one (`lockedJob` of `full-recalculation.ts`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

### 2.2 Profile and trend presentation states — `ProfileNotice`, derived

| state               | when                                                                                | spec IDs           |
| ------------------- | ----------------------------------------------------------------------------------- | ------------------ |
| below_threshold     | `valid_count < valid_case_threshold`: the SEN-31 presentation with the type's trend | SEN-31             |
| archived            | the player or the type is withdrawn                                                 | SEN-19             |
| recalculating       | a pending or running job covers it                                                  | SEN-36, CL-SEN-16  |
| awaiting_statistics | its cases all wait with `statistics_pending` or `mapping_not_established`           | 12 « Cas limites » |

## 3. Invariants

| rule                                                                                                                                                                                                                                                                           | spec IDs                  | enforced by                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------- | ----------------------------------------------------------- |
| Tally invariants: events = cases + grouped events; cases = pending + valid + excluded + not measurable                                                                                                                                                                         | SEN-32                    | row checks                                                  |
| A direction exists exactly when the level is not inconclusive                                                                                                                                                                                                                  | SEN-24                    | row checks                                                  |
| A recalculation is deterministic: same data, same parameters, same bits (fixed order of sums)                                                                                                                                                                                  | SEN-36, CL-STA-09         | pure engine; `parameter_snapshot_id` records the parameters |
| A recalculation never calls the statistics source and keeps every manual decision on an unchanged game                                                                                                                                                                         | SEN-36, CL-SEN-12         | engine purity; recalculation service                        |
| A profile or trend is never half updated                                                                                                                                                                                                                                       | CL-SEN-16                 | one transaction per profile or trend write                  |
| Only the default view enters the verdict history and SEN-41                                                                                                                                                                                                                    | CL-SEN-19, CL-SEN-20      | recalculation service                                       |
| A withdrawal leaves no trace in profiles, trends or the history beyond a `recalculation` entry and the entries written earlier for actions on the withdrawn event, which name no event and keep their profile and date (an accepted residual limit); an emptied pair is erased | SEN-33, SEN-48, CL-SEN-18 | withdrawal step, then a full job                            |
| Profiles exist only for validated types and archived withdrawn ones                                                                                                                                                                                                            | SEN-19                    | recalculation service                                       |
| While the birthday type is validated, every followed player without a recorded birthday has a birthday profile                                                                                                                                                                 | CL-SEN-26, CL-JOU-16      | recalculation service                                       |
| A type with a switched-off criterion shows the confounder warning on every profile and its trend while the switch is on                                                                                                                                                        | ADR 0016, CL-SEN-13       | derived from `event_types.switched_off_criterion`           |
| Jobs with different causes are never merged; one job runs at a time                                                                                                                                                                                                            | CL-SEN-16                 | job service; unique index on the running job                |

## 4. Stored or derived

| item                                                                                                                                                                                | stored or derived | recalculated when                                                                                                                                                                                                                                                                                                                                                                 | spec IDs                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| Profile and trend values, tally                                                                                                                                                     | stored            | each job covering them (SEN-34: import; statistics update; event or case change; full)                                                                                                                                                                                                                                                                                            | SEN-20 to SEN-29, SEN-34                   |
| Verdict history                                                                                                                                                                     | stored            | with each profile or trend write, for changes of the default view                                                                                                                                                                                                                                                                                                                 | SEN-37                                     |
| Values of the historical-only view over time (Lot 2 forecasts)                                                                                                                      | stored            | with each profile or trend write, a version per change                                                                                                                                                                                                                                                                                                                            | SUI-08, SUI-09, CL-SEN-19                  |
| Archived, recalculating, below threshold                                                                                                                                            | derived           | on read                                                                                                                                                                                                                                                                                                                                                                           | SEN-19, SEN-31, SEN-36                     |
| Cases on an earlier sheet version (SEN-46, TAX-25)                                                                                                                                  | derived           | on read, with the profile: its cases holding at least one event marked `to_requalify`, that is qualified under an earlier version than the type's current one; for a trend, the same over all players; so a narrowing shows at once, with no job (CA-TAX-12, CL-TAX-07); a frozen alert-sheet snapshot keeps the count it showed ([alert-sheets.md](alert-sheets.md) section 1.3) | SEN-46, TAX-25, CL-TAX-07                  |
| The coverage warnings of SEN-46 (`type_not_covered`, `incomplete_profile`) and a trend's count of players with an incomplete profile                                                | derived           | on read, from `backtests` and `imports`, never stored: `sensitivity` sits below `backtests` in the module order; `alerts` copies them into a sheet's snapshot at freeze time; never shown for a calendar-derived type                                                                                                                                                             | SEN-46, TAX-20, TAX-24, CL-SEN-03          |
| Remaining refusals shown on profiles                                                                                                                                                | derived           | the sum over the player's requests (CL-SEN-22)                                                                                                                                                                                                                                                                                                                                    | SEN-46, CL-SEN-22                          |
| Confounder warning; "all cases are excluded for unusual stakes"                                                                                                                     | derived           | from the type's switch and the profile's criteria counts (CL-SEN-13)                                                                                                                                                                                                                                                                                                              | ADR 0016, CL-SEN-13                        |
| Calendar-derived profile warnings: the team-history mention on every former-team profile; "birthday not recorded" and "counted from the first covered season" on a birthday profile | derived           | from the type, the player's birthday and his first NBA game (CL-STA-24)                                                                                                                                                                                                                                                                                                           | CL-STA-24, CL-JOU-16, CL-JOU-18, CL-SEN-03 |
| Doubtful share, top contributor's share, proportions as counts                                                                                                                      | derived           | from stored counts; shown as "k out of m" below `sensitivity.countsBelowCases`                                                                                                                                                                                                                                                                                                    | SEN-25, SEN-29, SEN-39, CL-SEN-21          |
| Evaluated pairs and verdicts chance alone would produce                                                                                                                             | derived           | on read: the evaluated pairs are the player–type pairs, archived ones included, whose default-view profile has n at least the valid-case threshold in force; the verdicts chance alone would produce are the pairs × 2 × (1 − Φ(t)), t being the "possible" or the "probable" signal-to-noise threshold (CL-SEN-20)                                                               | SEN-41, CL-SEN-20, ADR 0021                |
| Date of the last change of a parameter that affects calculations                                                                                                                    | derived           | latest of `parameter_changes` (affects calculations) and criterion-switch changes                                                                                                                                                                                                                                                                                                 | SEN-37, TRV-35, CL-TRV-17                  |
| The cases without which a fragile verdict changes ("The verdict no longer holds without case C7.")                                                                                  | derived           | on read, by the robustness test over the profile's valid cases; never stored                                                                                                                                                                                                                                                                                                      | SEN-26                                     |
| The values a profile was computed with                                                                                                                                              | stored            | `parameter_snapshot_id` at each write                                                                                                                                                                                                                                                                                                                                             | SEN-36, TRV-35                             |

## 5. Exchange formats

Profiles appear in the spreadsheet export of profiles and in the full export
([operations.md](operations.md) section 5).

## 6. Rulings applied

- ADR 0016, CL-SEN-13: the confounder warning is derived from the type, never stored.
- ADR 0021, CL-SEN-20: editable thresholds; the chance count derived from the parameters in force.
- CL-SEN-14, CL-SEN-15: the robustness test only from the threshold; nulls below two cases.
- CL-SEN-16: recalculation jobs recorded with their change, chunked, one at a time. A verdict-history
  entry is written in the transaction of its profile's new values, player by player; the job's end
  writes none and deletes the job (§1.4; CL-SEN-16).
- CL-SEN-17: ten causes, three of them new (`event_corrected_or_removed`, `event_reinstated`,
  `taxonomy_changed`).
- CL-SEN-18, CL-SEN-26: when a profile exists, the empty birthday profile included, and when it is
  erased with its history.
- CL-SEN-19: every view computed, the default one historized.
- CL-SEN-22: remaining refusals summed over requests, derived.
- Own choice: `parameter_snapshots` record every parameter value a profile was computed with, so a
  verdict stays reproducible after the journal's 90 days (SEN-36, the traceability rule of the
  model).
- Own choice: the reason breakdown of the tally is a snapshot (`tally_reasons`, `exit_counts`):
  rewritten whole at each job and read back whole; the counts the invariants use are columns.
- Own choice: the job scopes are named after SEN-34's items; the list is new to the glossary.
- Module map (order of section 1.3, rule 7, section 1.10): the SEN-46 coverage warnings and the
  trend's incomplete-profile count are not stored, since they rest on backtest coverage, which
  `sensitivity` does not read; nothing is handed to Lot 2 when a job ends, `game-tracking` reading
  the profiles after `recalculation` instead.
- Own choice, at Lot 2's request: `profile_value_versions` (`ProfileValueVersion`) is the
  history of the historical-only view, its rows never updated, that the module map calls profile
  snapshots;
  it keeps only the values tracking reads (store less), and its name leaves `ProfileSnapshot`
  to the alert sheet's frozen copy (glossary section 3.10).

## 7. Diagram

```mermaid
erDiagram
  followed_players ||--o{ sensitivity_profiles : "per type and view"
  event_types ||--o{ sensitivity_profiles : "per player and view"
  event_types ||--o{ general_trends : "per view"
  sensitivity_profiles ||--o{ verdict_history_entries : "default view"
  general_trends ||--o{ verdict_history_entries : "default view"
  sensitivity_profiles ||--o{ profile_value_versions : "historical-only view"
  general_trends ||--o{ profile_value_versions : "historical-only view"
  parameter_snapshots ||--o{ sensitivity_profiles : "computed with"
  parameter_snapshots ||--o{ general_trends : "computed with"
  parameter_snapshots ||--o{ recalculation_jobs : "ran with"
  cases }o--|| sensitivity_profiles : "counted by player and type"
```
