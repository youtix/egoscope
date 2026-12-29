# Games and statistics

Schedules, results and box scores fetched from the statistics source (`docs/07-statistiques-de-match.md`),
the fetch queue that brings them in under quota, the indicators the player page shows, and each
followed player's statistics-source mapping with its candidates (JOU-10, STA-03). The
chosen source is the SportsDataverse release of ESPN data (`docs/services/statistics-source.md`):
season files from 1993-94, whole minutes, no ejection data; the schedule's own record columns
are not used, team records coming from the stored final scores (CL-STA-19).
Everything computed from these rows — Game Score, index, usable status, season baselines, team
records, next game — is derived by the pure engine at recalculation (STA-43); what a case used is
stored on the case ([events-and-cases.md](events-and-cases.md)).

## 1. Entities

### 1.1 `teams` — `Team`

An NBA franchise with the application's own identifier, mapped from each statistics source's
identifier, so that team history and opponents run across sources (CL-STA-23, CL-TRV-14). Created by
ingestion from the team list that comes with each season's games; `abbreviation` and `name` follow
the latest season stored, so they are the current ones (JOU-08, STA-26); the names of earlier
seasons are in `team_seasons` (1.11). Never edited in the app, never deleted; nothing is seeded (the
app starts empty). A franchise that moved or was renamed stays one team when the source keeps its
identifier (CL-JOU-18).

| column         | type    | null | default  | constraint or reference                  | class | spec IDs                    |
| -------------- | ------- | ---- | -------- | ---------------------------------------- | ----- | --------------------------- |
| `id`           | integer | no   | identity | primary key                              | —     | CL-STA-23                   |
| `abbreviation` | text    | no   | —        | unique; NBA.com style, for example `BOS` | —     | JOU-08 (choice among teams) |
| `name`         | text    | no   | —        | the franchise's current name             | —     | JOU-08, STA-26              |

Unique: `teams_abbreviation_key (abbreviation)`.

```ts
type TeamId = Brand<number, 'TeamId'>;
```

### 1.2 `team_source_refs` — the source identifiers of each team

| column            | type    | null | default | constraint or reference                            | class | spec IDs          |
| ----------------- | ------- | ---- | ------- | -------------------------------------------------- | ----- | ----------------- |
| `team_id`         | integer | no   | —       | `REFERENCES teams(id) ON DELETE RESTRICT`          | —     | CL-STA-23         |
| `stats_source`    | text    | no   | —       | `CHECK (stats_source IN ('sportsdataverse_espn'))` | —     | STA-02, CL-STA-23 |
| `source_team_ref` | text    | no   | —       | the source's stable franchise identifier           | —     | STA-02            |

Primary key `(stats_source, source_team_ref)`: one application team per source identifier. Written
with the team at its first ingestion; a replacement source adds its rows by matching the games of
the open seasons on date, home team and away team (CL-TRV-14).

### 1.3 `games` — `Game`

A dated official NBA game: regular season, play-in or playoffs (STA-04, STA-05). The whole league
schedule of each fetched season is stored once, shared by every player (STA-42), because team
records and the opponent criterion need every team's results (STA-06, SEN-15). Games that never
count — All-Star games, the NBA Cup final, preseason and exhibition games — are dropped by the
adapter and never stored (STA-04, CL-STA-16). Canceled games are stored with their status and
ignored by every rule. A schedule row whose status the adapter does not recognize yet is held back
by the port, which reports its game identifier and the value: the game keeps what is stored, and
`games` journals a warning naming the value, with the value as the source wrote it, cut to a
bounded length, in the entry's parameters and the source's game identifier in its technical
details (operations.md §1.2, CL-DSN-11); a status value mapped after its rows were held back
applies at the next read of that schedule, the next changed file while the season runs, a forced
refetch (STA-44) for a season the daily update no longer reads; a game the source cancels under such a value
therefore stays scheduled until the adapter recognizes it, its cases waiting with "statistics pending" without limit, an accepted limit and an exception to SEN-47 (CL-STA-17).

| column                    | type        | null | default  | constraint or reference                                                                                                                                                                                                                                                                                 | class | spec IDs                                                |
| ------------------------- | ----------- | ---- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------- |
| `id`                      | integer     | no   | identity | primary key                                                                                                                                                                                                                                                                                             | —     | —                                                       |
| `stats_source`            | text        | no   | —        | `CHECK (stats_source IN ('sportsdataverse_espn'))`; the source the season is assigned to                                                                                                                                                                                                                | —     | STA-02, CL-STA-23                                       |
| `source_game_ref`         | text        | no   | —        | the source's stable game identifier                                                                                                                                                                                                                                                                     | —     | STA-02                                                  |
| `make_up_source_game_ref` | text        | yes  | —        | identifier of the make-up game folded into this postponed game                                                                                                                                                                                                                                          | —     | CL-STA-17                                               |
| `season`                  | text        | no   | —        | `REFERENCES seasons(season) ON DELETE RESTRICT`; assigned from the date, never from the file                                                                                                                                                                                                            | —     | STA-05, STA-48, CL-STA-28                               |
| `phase`                   | text        | no   | —        | `CHECK (phase IN ('regular_season','play_in','playoffs'))`                                                                                                                                                                                                                                              | —     | STA-04, STA-05, CL-STA-02                               |
| `status`                  | text        | no   | —        | `CHECK (status IN ('scheduled','in_progress','final','postponed','canceled'))`                                                                                                                                                                                                                          | —     | STA-05                                                  |
| `scheduled_start_at`      | timestamptz | no   | —        | the latest known scheduled start; for a time to be determined, the deemed start: 00:00 New York time on `game_day_on`                                                                                                                                                                                   | —     | STA-05, STA-29, STA-31, CL-STA-14, CL-TRV-03, CL-SEN-23 |
| `is_start_time_tbd`       | boolean     | no   | `false`  | the source flags the time as not valid                                                                                                                                                                                                                                                                  | —     | STA-31, CL-STA-14                                       |
| `game_day_on`             | date        | no   | —        | the day of the game: the calendar date of its scheduled start in `America/New_York`, the source's league date; it also stands for the venue's local date (SEN-02, STA-31, the birthday)                                                                                                                 | —     | TRV-72, CL-TRV-03, CL-IHM-07, STA-32, ADR 0015          |
| `home_team_id`            | integer     | yes  | —        | `REFERENCES teams(id) ON DELETE RESTRICT`; null only for a placeholder whose teams are still to be determined                                                                                                                                                                                           | —     | STA-05, CL-STA-14                                       |
| `away_team_id`            | integer     | yes  | —        | as `home_team_id`                                                                                                                                                                                                                                                                                       | —     | STA-05, CL-STA-14                                       |
| `home_score`              | smallint    | yes  | —        | final score; stored, never a measure                                                                                                                                                                                                                                                                    | —     | STA-05, VUE-03                                          |
| `away_score`              | smallint    | yes  | —        | as `home_score`                                                                                                                                                                                                                                                                                         | —     | STA-05, VUE-03                                          |
| `overtime_count`          | smallint    | yes  | —        | `CHECK (overtime_count >= 0)`; null when the final period is missing                                                                                                                                                                                                                                    | —     | STA-09, CL-STA-03                                       |
| `series_id`               | integer     | yes  | —        | `REFERENCES series(id) ON DELETE RESTRICT`; play-in and playoff games only                                                                                                                                                                                                                              | —     | STA-05, CL-STA-18                                       |
| `game_number`             | smallint    | yes  | —        | `CHECK (game_number >= 1)`; rank in its series: the source's number wherever the source gives one (from 2008-09), also when the series cannot be rebuilt, for which `rebuildSeries` answers null for every game; otherwise the number the rebuild derives from the date order; null when neither exists | —     | STA-05, CL-STA-18                                       |
| `home_series_wins_before` | smallint    | yes  | —        | `CHECK (home_series_wins_before >= 0)`                                                                                                                                                                                                                                                                  | —     | STA-05, CL-STA-18                                       |
| `away_series_wins_before` | smallint    | yes  | —        | `CHECK (away_series_wins_before >= 0)`                                                                                                                                                                                                                                                                  | —     | STA-05, CL-STA-18                                       |
| `is_elimination_game`     | boolean     | yes  | —        | a loss eliminates one of the teams; null when unknown or outside the playoffs                                                                                                                                                                                                                           | —     | STA-07, CL-STA-18, CL-SEN-10                            |
| `home_lines_published`    | boolean     | no   | `false`  | the source holds player lines for the home team in this game                                                                                                                                                                                                                                            | —     | CL-STA-04, CL-STA-22                                    |
| `away_lines_published`    | boolean     | no   | `false`  | as `home_lines_published`, away team                                                                                                                                                                                                                                                                    | —     | CL-STA-04, CL-STA-22                                    |
| `consolidated_at`         | timestamptz | yes  | —        | set by the first statistics update after the correction window of the game; never cleared                                                                                                                                                                                                               | —     | STA-33, STA-42                                          |
| `last_fetched_at`         | timestamptz | no   | —        | —                                                                                                                                                                                                                                                                                                       | —     | STA-42                                                  |
| `schedule_changed_at`     | timestamptz | no   | —        | technical: the last ingestion that changed its date, instant, time-to-be-determined mark, teams or status; serves "schedule changes since an instant" (STA-28, ALE-23, the module map's `changedSince`)                                                                                                 | —     | STA-28, ALE-23                                          |

Row checks:

- `phase = 'regular_season'` implies `series_id`, `game_number`, both wins and
  `is_elimination_game` are null.
- `home_team_id IS NULL OR away_team_id IS NULL` implies `status = 'scheduled'`.
- `home_team_id IS DISTINCT FROM away_team_id OR home_team_id IS NULL`.
- `status = 'final'` implies both scores are not null.

Unique: `games_source_ref_key (stats_source, source_game_ref)`;
`games_make_up_ref_key (stats_source, make_up_source_game_ref) WHERE make_up_source_game_ref IS NOT NULL`.

Indexes, with the query each serves:

- `games_home_team_start_idx (home_team_id, scheduled_start_at)` and
  `games_away_team_start_idx (away_team_id, scheduled_start_at)` — a team's games in time order:
  the next game (STA-26), the attachment walk over the player's team games (SEN-03, CL-SEN-05),
  the absence counts (STA-46, SEN-13), the calendar derivation (CL-TAX-18) and team records.
- `games_season_phase_idx (season, phase)` — every game of a season and phase: baselines through
  `box_scores`, team records (STA-06, CL-STA-19), the phase-finished test (CL-STA-02), series
  rebuilding (CL-STA-18), season coverage (CL-STA-22), filing a date by season (CL-STA-28).
- `games_game_day_idx (game_day_on)` — the games of competition day D for the daily update
  (STA-32, CL-STA-10) and the 30 counted days of STA-35.
- `games_open_status_idx (scheduled_start_at) WHERE status IN ('scheduled','in_progress','postponed')`
  — the upcoming schedule (STA-26, STA-28) and "is a phase still under way" (CL-STA-02, CL-STA-20).
- `games_schedule_changed_idx (schedule_changed_at)` — the games whose schedule changed since an
  instant: dependent cases, next games and, in Lot 2, the expected games of alert sheets (STA-28,
  ALE-23).

Deletion: never. At a source replacement, stored seasons keep the rows and identifiers of the
source they came from; the season in progress is fetched again whole from the new source, its games
matched to the stored rows by date, home team and away team, which then take the new source's
identifiers, so that no season mixes two sources (CL-STA-23, CL-TRV-14). No venue time zone is
stored (CL-TRV-03).

```ts
type GameId = Brand<number, 'GameId'>;
type Season = Brand<string, 'Season'>; // '2024-25'
type GameConsolidation = 'in_correction_window' | 'consolidated'; // derived from consolidatedAt
interface Game {
  id: GameId;
  season: Season;
  phase: GamePhase;
  status: GameStatus;
  scheduledStartAt: EpochMs;
  gameDayOn: IsoDate;
  finalScore: { home: number; away: number } | null;
}
```

### 1.4 `series` — a play-in or playoff pairing

The set of a season's postseason games between the same two teams, rebuilt from the schedule
because the source labels rounds only from 2003-04 and game numbers only from 2008-09 (STA-05,
CL-STA-18).

| column        | type     | null | default  | constraint or reference                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | class | spec IDs                        |
| ------------- | -------- | ---- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------- |
| `id`          | integer  | no   | identity | primary key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | —     | —                               |
| `season`      | text     | no   | —        | `REFERENCES seasons(season) ON DELETE RESTRICT`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | —     | STA-05                          |
| `phase`       | text     | no   | —        | `CHECK (phase IN ('play_in','playoffs'))`                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | —     | STA-05                          |
| `round`       | text     | yes  | —        | `CHECK (round IN ('first_round','conference_semifinals','conference_finals','finals','play_in_7_vs_8','play_in_9_vs_10','play_in_8th_seed'))`; the source's label, else derived from the order of the season's series (before 2003-04); null when neither tells it                                                                                                                                                                                                                                                   | —     | STA-05, CL-STA-18               |
| `team_a_id`   | integer  | no   | —        | `REFERENCES teams(id) ON DELETE RESTRICT`; the lower team id                                                                                                                                                                                                                                                                                                                                                                                                                                                         | —     | STA-05                          |
| `team_b_id`   | integer  | no   | —        | `REFERENCES teams(id) ON DELETE RESTRICT`; `CHECK (team_a_id < team_b_id)`                                                                                                                                                                                                                                                                                                                                                                                                                                           | —     | STA-05                          |
| `wins_needed` | smallint | no   | —        | `CHECK (wins_needed >= 1)`; from the fixed round-length table (best of five in the first round up to 2001-02, best of seven otherwise; 1 for play-in)                                                                                                                                                                                                                                                                                                                                                                | —     | CL-STA-18                       |
| `is_rebuilt`  | boolean  | no   | —        | false when a game is missing, the numbers disagree with the source's or the series ended without a team reaching `wins_needed`; a series of the latest stored season, the Finals included, ends on wins only, so that while no later season has a stored game a missing game leaves it under way, keeping its numbers and flags, and only a later season's stored game ends it without a winner (CL-STA-18, CL-STA-20); when false, its games have no rebuilt number, no wins before and an unknown elimination flag | —     | CL-STA-18, CL-STA-20, CL-SEN-10 |

Unique: `series_season_teams_key (season, phase, team_a_id, team_b_id)` — two teams meet at most
once in a postseason (CL-STA-18).

### 1.5 `box_scores` — `BoxScore`

One followed player's line for one official game in which he played, or the placeholder that marks
his sheet unavailable (STA-08, STA-35). A did-not-play line, a missing line while his team's lines
are published, and a line with zero minutes and no non-zero element all mean "not played" and are
not stored (CL-STA-04). The did-not-play reason is dropped by the adapter (JOU-21, DSN-15). A
season's read stores lines only for the games of that season (`games.season` equal to the season
read, CL-STA-28): a game that another season owns is not that read's (`src/lib/games/lines.ts`).

| column                  | type        | null | default  | constraint or reference                                                                                                                                                 | class | spec IDs                  |
| ----------------------- | ----------- | ---- | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------- |
| `id`                    | integer     | no   | identity | primary key                                                                                                                                                             | —     | —                         |
| `player_id`             | uuid        | no   | —        | `REFERENCES followed_players(id) ON DELETE CASCADE`                                                                                                                     | PI    | STA-08, CL-JOU-06         |
| `game_id`               | integer     | no   | —        | `REFERENCES games(id) ON DELETE RESTRICT`                                                                                                                               | PI    | STA-08                    |
| `stats_source`          | text        | no   | —        | `CHECK (stats_source IN ('sportsdataverse_espn'))`; equals the game's                                                                                                   | —     | CL-STA-23                 |
| `source_player_ref`     | text        | no   | —        | the identity the line came from; lets a mapping change delete the former identity's lines                                                                               | PI    | STA-03, CL-JOU-11         |
| `status`                | text        | no   | —        | `CHECK (status IN ('complete','incomplete','suspect','unavailable'))`                                                                                                   | PI    | STA-09, STA-10, STA-35    |
| `team_id`               | integer     | yes  | —        | `REFERENCES teams(id) ON DELETE RESTRICT`; the team he played for; null only on an unavailable placeholder                                                              | PI    | STA-08, JOU-13, CL-STA-05 |
| `minutes`               | smallint    | yes  | —        | as the source gives it; whole minutes for the chosen source; no range check here (STA-09 marks the sheet instead)                                                       | PI    | STA-08, STA-12, CL-STA-06 |
| `seconds`               | smallint    | yes  | —        | null when the source gives whole minutes                                                                                                                                | PI    | STA-08, CL-STA-06         |
| `has_rounded_minutes`   | boolean     | no   | —        | the « minutes arrondies » notice                                                                                                                                        | PI    | STA-12, CL-STA-06         |
| `points`                | smallint    | yes  | —        | null means not provided, never zero-filled; no sign check (a negative value makes the sheet suspect)                                                                    | PI    | STA-08, STA-10            |
| `field_goals_made`      | smallint    | yes  | —        | as `points`                                                                                                                                                             | PI    | STA-08                    |
| `field_goals_attempted` | smallint    | yes  | —        | as `points`                                                                                                                                                             | PI    | STA-08                    |
| `three_pointers_made`   | smallint    | yes  | —        | used only by the points check                                                                                                                                           | PI    | STA-08, STA-09            |
| `free_throws_made`      | smallint    | yes  | —        | as `points`                                                                                                                                                             | PI    | STA-08                    |
| `free_throws_attempted` | smallint    | yes  | —        | as `points`                                                                                                                                                             | PI    | STA-08                    |
| `offensive_rebounds`    | smallint    | yes  | —        | as `points`                                                                                                                                                             | PI    | STA-08                    |
| `defensive_rebounds`    | smallint    | yes  | —        | as `points`                                                                                                                                                             | PI    | STA-08                    |
| `assists`               | smallint    | yes  | —        | as `points`                                                                                                                                                             | PI    | STA-08                    |
| `steals`                | smallint    | yes  | —        | as `points`                                                                                                                                                             | PI    | STA-08                    |
| `blocks`                | smallint    | yes  | —        | as `points`                                                                                                                                                             | PI    | STA-08                    |
| `turnovers`             | smallint    | yes  | —        | as `points`                                                                                                                                                             | PI    | STA-08                    |
| `personal_fouls`        | smallint    | yes  | —        | as `points`                                                                                                                                                             | PI    | STA-08                    |
| `ejected`               | boolean     | yes  | —        | null when the source does not say, which the chosen source never does; never inferred                                                                                   | PI    | SEN-16, CL-SEN-11         |
| `failed_checks`         | text[]      | no   | `'{}'`   | `CHECK (failed_checks <@ ARRAY['negative_value','made_above_attempted','points_mismatch','minutes_above_game_length','statistic_without_minutes'])`; the traced anomaly | PI    | STA-09                    |
| `fetched_at`            | timestamptz | no   | —        | last write by ingestion                                                                                                                                                 | —     | STA-42                    |

Row checks:

- `box_scores_placeholder_check`: `status <> 'unavailable' OR ((team_id, minutes, seconds, points,
field_goals_made, field_goals_attempted, three_pointers_made, free_throws_made,
free_throws_attempted, offensive_rebounds, defensive_rebounds, assists, steals, blocks, turnovers,
personal_fouls) IS NULL AND failed_checks = '{}')`. Its clause `failed_checks = '{}'` repeats what
  `box_scores_suspect_check` implies, since an unavailable sheet is not suspect; the schema keeps it.
- `box_scores_team_check`: `status = 'unavailable' OR team_id IS NOT NULL`.
- `box_scores_suspect_check`: `(status = 'suspect') = (failed_checks <> '{}')`.

Unique: `box_scores_player_game_key (player_id, game_id)`.

Indexes:

- `box_scores_player_game_key` serves every per-player read: the season's lines of one player
  joined to `games` for his baselines, threshold and absence runs (STA-14 to STA-24, SEN-13), the
  indicators (STA-46) and the derivation (CL-TAX-18).
- `box_scores_game_idx (game_id)` serves ingestion and corrections by game (STA-32, STA-33).

Deletion: with the player (CL-JOU-06); the lines of a former identity when a mapping changes
(CL-JOU-11); a stored line that a correction turns into "not played". Each change of an element is
traced in `stat_corrections` first.

```ts
type BoxScoreStatus = 'complete' | 'incomplete' | 'suspect' | 'unavailable';
type GamePlayClassification = 'not_played' | 'played_not_usable' | 'usable'; // derived per season threshold
type Participation = 'played' | 'not_played' | 'unknown'; // derived (CL-STA-04): row, or the team's lines flag
```

### 1.6 `stat_corrections` — `StatCorrection`

The statistics correction journal: every changed element with its old and new values. Unlike
event corrections, old values are kept, because statistics are not sensitive (STA-33, STA-34,
CL-STA-26).

| column         | type        | null | default  | constraint or reference                                                                                                                                                                                                                                                   | class | spec IDs       |
| -------------- | ----------- | ---- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | -------------- |
| `id`           | integer     | no   | identity | primary key                                                                                                                                                                                                                                                               | —     | —              |
| `player_id`    | uuid        | no   | —        | `REFERENCES followed_players(id) ON DELETE CASCADE`                                                                                                                                                                                                                       | PI    | STA-33         |
| `game_id`      | integer     | no   | —        | `REFERENCES games(id) ON DELETE RESTRICT`                                                                                                                                                                                                                                 | PI    | STA-33         |
| `element`      | text        | no   | —        | `CHECK (element IN ('team','minutes','seconds','points','field_goals_made','field_goals_attempted','three_pointers_made','free_throws_made','free_throws_attempted','offensive_rebounds','defensive_rebounds','assists','steals','blocks','turnovers','personal_fouls'))` | PI    | STA-33         |
| `old_value`    | integer     | yes  | —        | null means absent (no line, or element not provided); for `team`, a team id                                                                                                                                                                                               | PI    | STA-33         |
| `new_value`    | integer     | yes  | —        | as `old_value`                                                                                                                                                                                                                                                            | PI    | STA-33         |
| `corrected_at` | timestamptz | no   | `now()`  | —                                                                                                                                                                                                                                                                         | —     | STA-33         |
| `origin`       | text        | no   | —        | `CHECK (origin IN ('correction_window','manual_refetch'))`                                                                                                                                                                                                                | —     | STA-33, STA-34 |

Indexes: `stat_corrections_player_game_idx (player_id, game_id)` serves the correction list of a
case's game and the cause "statistics correction" of a recalculation (CL-SEN-17).

It references the player and the game rather than the line, so the trace survives a line that a
correction removes.

### 1.7 `player_indicators` — the indicators provided to the player page

Stored results recomputed from stored lines at each statistics update (STA-46, STA-47); one row
per followed player with an established mapping.

| column                          | type             | null | default | constraint or reference                                                                                                                       | class | spec IDs                          |
| ------------------------------- | ---------------- | ---- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----- | --------------------------------- |
| `player_id`                     | uuid             | no   | —       | primary key; `REFERENCES followed_players(id) ON DELETE CASCADE`                                                                              | PI    | STA-46                            |
| `indicator_season`              | text             | no   | —       | the season the two next columns cover: the season in progress, or between seasons the last season played                                      | PI    | JOU-02, CL-STA-21, CL-JOU-15      |
| `games_played_this_season`      | smallint         | no   | —       | official games played in `indicator_season`                                                                                                   | PI    | JOU-02, STA-46                    |
| `average_minutes_this_season`   | double precision | yes  | —       | mean minutes per game played; null with no game                                                                                               | PI    | JOU-02, STA-46                    |
| `last_game_played_id`           | integer          | yes  | —       | `REFERENCES games(id) ON DELETE RESTRICT`                                                                                                     | PI    | JOU-21, STA-46                    |
| `last_game_played_on`           | date             | yes  | —       | US date of that game                                                                                                                          | PI    | JOU-21, STA-26                    |
| `consecutive_team_games_missed` | smallint         | no   | `0`     | his team games missed since his last game played, across seasons and trades (CL-STA-05)                                                       | PI    | JOU-21, JOU-22, STA-46, CL-JOU-15 |
| `first_nba_game_id`             | integer          | yes  | —       | `REFERENCES games(id) ON DELETE RESTRICT`                                                                                                     | PI    | STA-47                            |
| `first_nba_game_on`             | date             | yes  | —       | US date; null means « date inconnue » until the earliest season listing him is stored, and when that season is the source's first (CL-STA-12) | PI    | STA-47, CL-STA-12, BKT-08, IMP-12 |
| `computed_at`                   | timestamptz      | no   | —       | —                                                                                                                                             | —     | STA-46                            |

```ts
interface PlayerIndicators {
  playerId: PlayerId;
  gamesPlayedThisSeason: number;
  averageMinutesThisSeason: number | null;
  lastGamePlayedOn: IsoDate | null;
  consecutiveTeamGamesMissed: number;
  firstNbaGameOn: IsoDate | null;
}
```

### 1.8 `fetch_queue_items` — `FetchQueueItem`

Pending source requests with their priority, attempts and waiting reason (STA-36, STA-39, STA-40),
as resumable units of work (TRV-30; `FetchQueueItem`): the publication probe
(`publication_probe`), a season's games with its teams and coverage (`season_games`), a season's box scores of the followed
players together with its player directory (`season_box_scores`, the source's file read once), a
past season's directory alone (`season_players`, the one-time backfill, newest first), and the
followed players' records, current team and birthday (`player_records`); each kind is named after
its port operation (`getPublication`, `getSeasonGames`, `getSeasonBoxScores`, `getSeasonPlayers`,
`getPlayerRecords`). A
unit is deleted once done; runs are in the journal.

| column              | type        | null | default  | constraint or reference                                                                                                                                      | class | spec IDs               |
| ------------------- | ----------- | ---- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- | ---------------------- |
| `id`                | integer     | no   | identity | primary key                                                                                                                                                  | —     | —                      |
| `stats_source`      | text        | no   | —        | `CHECK (stats_source IN ('sportsdataverse_espn'))`                                                                                                           | —     | STA-02                 |
| `kind`              | text        | no   | —        | `CHECK (kind IN ('publication_probe','season_games','season_box_scores','season_players','player_records'))`                                                 | —     | STA-32, STA-41, STA-44 |
| `season`            | text        | yes  | —        | required for the three season kinds                                                                                                                          | —     | STA-40, STA-41         |
| `game_id`           | integer     | yes  | —        | `REFERENCES games(id) ON DELETE CASCADE`; narrows a manual refetch to one game                                                                               | —     | STA-44                 |
| `is_manual_refetch` | boolean     | no   | `false`  | forces consolidated data and traces corrections as `manual_refetch`                                                                                          | —     | STA-34, STA-44         |
| `priority`          | smallint    | no   | —        | `CHECK (priority BETWEEN 1 AND 5)`; the highest need among the cases and players it serves                                                                   | —     | STA-40, H-STA-15       |
| `attempts`          | smallint    | no   | `0`      | —                                                                                                                                                            | —     | STA-36                 |
| `next_attempt_at`   | timestamptz | no   | `now()`  | —                                                                                                                                                            | —     | STA-36, CL-STA-15      |
| `wait_reason`       | text        | yes  | —        | `CHECK (wait_reason IN ('outage','quota'))`                                                                                                                  | —     | STA-36, STA-39         |
| `failing_since`     | timestamptz | yes  | —        | the instant of the first failed attempt of the outages in a row that the unit waits after; set exactly when `wait_reason` is `outage`                        | —     | STA-37                 |
| `schema_changed_at` | timestamptz | yes  | —        | when the unit's file last answered with a changed layout, or was missing when due, until the file reads again; an outage or a quota wait in between keeps it | —     | CL-STA-15              |
| `lease_expires_at`  | timestamptz | yes  | —        | technical: an invocation holds the unit until then; an expired lease is free again (TRV-30)                                                                  | —     | TRV-29, TRV-30         |
| `cursor`            | text        | yes  | —        | technical: the port's resume point for a paged source                                                                                                        | —     | TRV-30                 |
| `requested_at`      | timestamptz | no   | `now()`  | —                                                                                                                                                            | —     | STA-41                 |

Row check: `kind IN ('season_games','season_box_scores','season_players')` iff `season IS NOT NULL`;
`game_id IS NOT NULL` implies `kind = 'season_box_scores' AND is_manual_refetch`;
`fetch_queue_items_failing_since_check`,
`(wait_reason IS NOT DISTINCT FROM 'outage') = (failing_since IS NOT NULL)` (migration 0005).
`schema_changed_at` has no check.

The answers of the source and the state they leave (`src/lib/games/outage.ts`, CL-STA-15):

- An outage counts one more failure in a row and keeps `failing_since`, or sets it now after any
  other answer. The incident "Stats source unavailable" starts at the earliest `failing_since` of
  the units waiting after an outage, once it is 12 hours old (`games.incidentAfterHours`, STA-37).
- A changed layout, or a current-season file missing when due, counts as an answer: it sets
  `schema_changed_at`, and `recordAnswer` closes `not_answering` and makes due at once the units
  that waited after an outage, clearing their `attempts`, `wait_reason` and `failing_since`. A
  normal answer does the same and clears the unit's `schema_changed_at`.
- A quota answer of the source itself ends the failures in a row. A deferral by the quota guard
  makes no call, so it leaves `wait_reason`, `attempts` and `failing_since` as they are and only
  moves `next_attempt_at`: `classifyAnswer` of `src/lib/games/outage.ts` gives the kind `deferred`
  for a call that the quota guard deferred, and `settleDeferral` of `outage-deferral.ts` moves
  `next_attempt_at` alone and releases the lease.

Unique: `fetch_queue_items_scope_key (stats_source, kind, season, game_id, is_manual_refetch) NULLS NOT DISTINCT`
— one pending unit per scope; a new need raises its priority instead of adding a row.

Indexes: `fetch_queue_items_due_idx (priority, next_attempt_at)` serves the leasing query "due
units in STA-40 order" (STA-39, STA-40).

```ts
type FetchPriority = 1 | 2 | 3 | 4 | 5;
type FetchWaitReason = 'outage' | 'quota';
type FetchUnitKind =
  'publication_probe' | 'season_games' | 'season_box_scores' | 'season_players' | 'player_records';
```

### 1.9 `stats_source_versions` — what was last read of each source resource

The source version and fetch date of the last answer of each port read, so that every request is
conditional and consolidated data is never requested again (STA-42). The port names no file
(module map, section 5): a resource is the publication or one season's games, lines, player
directory or player records — the player file that gives the current team and the birthday, read
by `getPlayerRecords` for the current season (CL-STA-27) — and the version is the port's opaque
`knownVersion`. Each resource is named after the port operation that reads it. A season's row is
written at the first answer that holds its file, so that its presence records that file's first
publication for the season, the player file's included, which CL-STA-15 and CL-STA-30 need: a
season file found missing after it tells "Stats source format changed" from the off-season state.

| column                | type        | null | default  | constraint or reference                                                                                    | class | spec IDs             |
| --------------------- | ----------- | ---- | -------- | ---------------------------------------------------------------------------------------------------------- | ----- | -------------------- |
| `id`                  | integer     | no   | identity | primary key                                                                                                | —     | —                    |
| `stats_source`        | text        | no   | —        | `CHECK (stats_source IN ('sportsdataverse_espn'))`                                                         | —     | STA-02               |
| `resource`            | text        | no   | —        | `CHECK (resource IN ('publication','season_games','season_box_scores','season_players','player_records'))` | —     | STA-42, CL-STA-30    |
| `season`              | text        | yes  | —        | required for every resource but `publication`; for `player_records`, the current season                    | —     | STA-42, CL-STA-22    |
| `version`             | text        | yes  | —        | technical: the source version sent back with the next request                                              | —     | STA-42               |
| `source_refreshed_at` | timestamptz | yes  | —        | `publication` only: the source's last refresh instant seen by the probe                                    | —     | CL-STA-10, CL-TRV-23 |
| `fetched_at`          | timestamptz | no   | —        | —                                                                                                          | —     | STA-42               |

Row check: `(resource = 'publication') = (season IS NULL)`;
`source_refreshed_at IS NULL OR resource = 'publication'`.

Unique: `stats_source_versions_key (stats_source, resource, season) NULLS NOT DISTINCT`.

A season's lines are read for the players who need them: when that set gains a player without
stored lines for the season, or when a requested player's mapping was established after the
version's `fetched_at`, as for `player_records` below, the fetch sends no version, so the answer is
never "not modified". As built (`processFetchQueue` of `src/lib/games/fetch-queue.ts`, and
`knownVersion` of `src/lib/games/fetch-read.ts`): a box-score or player-file read sends no version
when a mapping was established after the stored version was read (`established_at > fetched_at`),
and no version either for a manual refetch or before any answer. The manual refetch of one game,
once its season was read, stores that game's line of every player whose mapping that read
established (`established_at <= fetched_at`), whether the read gave him lines or not, and never
moves the season's `season_box_scores` version; before any read of the season stored a version, the
refetch stores the whole file it downloaded, with its version, as the season's first read
(`ingestBoxScores` of `src/lib/games/fetch-ingest.ts`; CL-STA-30, CL-STA-12, CL-STA-34). A season
whose games file was never stored has its lines read by no call (`games_not_stored`, before any
call: `readBoxScores` of `fetch-read.ts`).
The player file is read the same way, through `getPlayerRecords(season, players, knownVersion)`
(module map section 5), for the current season and the followed players with an established
mapping: `games` sends the stored `player_records` version, so an unchanged file answers "not
modified" and changes nothing, except when a requested player's mapping was established after that
version was read (`stats_source_mappings.established_at` later than the row's `fetched_at`): the
read then sends no version, so that a newly mapped player gets his current team and birthday at
once (CL-STA-05, CL-STA-27, CL-JOU-16). The answer gives the file's new version, stored with the
current season.

### 1.10 `seasons` — `Season` and its coverage

One row per season the source holds, from the first season the service sheet states (1993-94) on,
with the source assigned to it and what the season's games bring about its coverage (CL-STA-23,
CL-STA-22, STA-45; the module map's `Season`). The row is written when the app first meets the
season — the installation's read of every covered season's player directory (CL-STA-29), a career
fetch or the daily update — before its games are read. A season is not covered when it is earlier
than the service sheet's first season, or when it has ended — from the day after its last Finals game, that game's US Eastern date (CL-STA-30, record 0028) — after its
games have been read (`coverage_fetched_at` set), and none has player lines (`phases_with_lines`
empty) (CL-STA-22). A season that has not ended, the coming season between seasons included, is
never "not covered". A season whose games are not read yet is pending: its cases wait as step 5 of
CL-SEN-05 says (STA-41), except the coming season between seasons while the source has not
published its schedule, whose cases follow step 6 with no further game stored and become not
measurable once the SEN-04 window has passed (CL-STA-30).

| column                | type        | null | default | constraint or reference                                                                                                                                                                                                                                         | class | spec IDs          |
| --------------------- | ----------- | ---- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----------------- |
| `season`              | text        | no   | —       | primary key; `CHECK (CASE WHEN season !~ '^[0-9]{4}-[0-9]{2}$' THEN false ELSE right(season, 2)::integer = (left(season, 4)::integer + 1) % 100 END)` (`seasonLabel` of `src/lib/db/schema/games.ts`): the second year follows the first (`2024-25`, `1999-00`) | —     | STA-05, CL-STA-28 |
| `stats_source`        | text        | no   | —       | `CHECK (stats_source IN ('sportsdataverse_espn'))`; the one source that serves it, from the service sheet                                                                                                                                                       | —     | CL-STA-23         |
| `phases_with_lines`   | text[]      | no   | `'{}'`  | `CHECK (phases_with_lines <@ ARRAY['regular_season','play_in','playoffs'])`; the phases whose games have lines                                                                                                                                                  | —     | STA-45, CL-STA-22 |
| `games_without_lines` | integer     | no   | `0`     | final, counted games listed without lines                                                                                                                                                                                                                       | —     | STA-35, CL-STA-22 |
| `coverage_fetched_at` | timestamptz | yes  | —       | the season's games read last; null until they are first read, the season then counting as pending, not as uncovered                                                                                                                                             | —     | STA-42            |

Written when the season is first met, completed when its games are read; at a replacement, the
season in progress changes source with its refetch (CL-TRV-14). Never deleted.

### 1.11 `team_seasons` — `TeamSeason`

A team's name, abbreviation and location in one season, as the season's team list gives them, so
that a game of an earlier season shows its opponent under the name it had then (JOU-08, STA-26).

| column         | type    | null | default | constraint or reference                         | class | spec IDs |
| -------------- | ------- | ---- | ------- | ----------------------------------------------- | ----- | -------- |
| `team_id`      | integer | no   | —       | `REFERENCES teams(id) ON DELETE RESTRICT`       | —     | STA-02   |
| `season`       | text    | no   | —       | `REFERENCES seasons(season) ON DELETE RESTRICT` | —     | STA-05   |
| `name`         | text    | no   | —       | for example `SuperSonics`                       | —     | JOU-08   |
| `location`     | text    | no   | —       | for example `Seattle`                           | —     | JOU-08   |
| `abbreviation` | text    | no   | —       | for example `SEA`                               | —     | JOU-08   |

Primary key `(team_id, season)`.

### 1.12 `player_directory_entries` and `player_directory_teams` — `DirectoryEntry`

Every player with a line in a season the source holds, with his names and the teams of his lines:
the stored directory in which candidate search runs (JOU-10, STA-03), so that a search never reads
the source (module map, choice 31: a search through the source would read up to 34 seasons). Every covered season's directory is read once, at installation, and the season in progress's again
at each daily update (CL-STA-29), from whichever of the `season_players` backfill and the season's
box-score read (`season_box_scores`) reads its file first. It is
read for search only: whether a followed player played for a team comes from his own box-score
lines (CL-JOU-18, CL-STA-04), never from here. It is public roster data, linked to no followed
player, so it says nothing about whom the owner follows.

| column              | type        | null | default  | constraint or reference                                                               | class | spec IDs       |
| ------------------- | ----------- | ---- | -------- | ------------------------------------------------------------------------------------- | ----- | -------------- |
| `id`                | integer     | no   | identity | primary key                                                                           | —     | —              |
| `stats_source`      | text        | no   | —        | `CHECK (stats_source IN ('sportsdataverse_espn'))`                                    | —     | STA-02         |
| `season`            | text        | no   | —        | `REFERENCES seasons(season) ON DELETE RESTRICT`                                       | —     | STA-03         |
| `source_player_ref` | text        | no   | —        | the source's player identifier                                                        | —     | STA-02, STA-03 |
| `display_name`      | text        | no   | —        | as the source writes it                                                               | —     | JOU-10         |
| `search_names`      | text[]      | no   | —        | the names the source gives (display and short), folded as CL-JOU-13 does, accents off | —     | JOU-10         |
| `fetched_at`        | timestamptz | no   | —        | —                                                                                     | —     | STA-42         |

Unique: `player_directory_entries_key (stats_source, season, source_player_ref)`.

Indexes: `player_directory_entries_ref_idx (stats_source, source_player_ref)` — a candidate's
seasons and teams across seasons. The search scans `search_names` (about 20,000 rows over 34
seasons; no search index, store less).

Written with the season's lines (or alone for a past season's backfill), replaced whole at each
read of the season; never deleted, not even by a player-data deletion, since nothing in it
designates a followed player.

```ts
interface DirectoryEntry {
  season: Season;
  sourcePlayerRef: string;
  displayName: string;
  teams: { teamId: TeamId; firstGameOn: IsoDate; lastGameOn: IsoDate }[];
}
```

#### `player_directory_teams` — the teams of an entry's lines

| column          | type    | null | default | constraint or reference                                     | class | spec IDs |
| --------------- | ------- | ---- | ------- | ----------------------------------------------------------- | ----- | -------- |
| `entry_id`      | integer | no   | —       | `REFERENCES player_directory_entries(id) ON DELETE CASCADE` | —     | JOU-10   |
| `team_id`       | integer | no   | —       | `REFERENCES teams(id) ON DELETE RESTRICT`                   | —     | JOU-10   |
| `first_game_on` | date    | no   | —       | US date of his first line with that team that season        | —     | JOU-10   |
| `last_game_on`  | date    | no   | —       | US date of his last line with that team that season         | —     | JOU-10   |

Primary key: `(entry_id, team_id)`.

### 1.13 `stats_source_mappings` — `StatsSourceMapping`

The owner-confirmed link between a followed player and his identity in one statistics source; no
statistic is fetched for that source before it is established (JOU-10, STA-03). One row per player
and source in use (CL-JOU-21); with the chosen source there is one source (CL-STA-23).

| column                | type        | null | default          | constraint or reference                                                                                                                                                                                                                                                                                                          | class | spec IDs                        |
| --------------------- | ----------- | ---- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------- |
| `id`                  | integer     | no   | identity         | primary key                                                                                                                                                                                                                                                                                                                      | —     | —                               |
| `player_id`           | uuid        | no   | —                | `REFERENCES followed_players(id) ON DELETE CASCADE`                                                                                                                                                                                                                                                                              | PI    | JOU-10                          |
| `stats_source`        | text        | no   | —                | `CHECK (stats_source IN ('sportsdataverse_espn'))`; a replacement source extends the list                                                                                                                                                                                                                                        | —     | STA-02, CL-JOU-21, CL-STA-23    |
| `status`              | text        | no   | `'to_establish'` | `CHECK (status IN ('to_establish','established'))`                                                                                                                                                                                                                                                                               | PI    | JOU-10, STA-03                  |
| `source_player_ref`   | text        | yes  | —                | the source's stable player identifier                                                                                                                                                                                                                                                                                            | PI    | STA-02, STA-03                  |
| `established_at`      | timestamptz | yes  | —                | date of the owner's confirmation                                                                                                                                                                                                                                                                                                 | PI    | 07 « Données manipulées »       |
| `last_searched_at`    | timestamptz | yes  | —                | last candidate search (retried at each statistics update while to establish)                                                                                                                                                                                                                                                     | —     | JOU-10, STA-03                  |
| `player_file_team_id` | integer     | yes  | —                | `REFERENCES teams(id) ON DELETE RESTRICT`, as `followed_players.current_team_id`; the team that the source's current-season player file gave at its last read that listed him, null when that read gave a release or when no read has listed him yet; back to null when the mapping changes, since it described another identity | PI    | CL-JOU-25, CL-STA-27, CL-STA-31 |
| `player_file_read_at` | timestamptz | yes  | —                | the instant of that read, null until a read lists him; back to null when the mapping changes. A read that does not list him leaves both columns as they are.                                                                                                                                                                     | PI    | CL-JOU-25                       |

Unique: `stats_source_mappings_player_source_key (player_id, stats_source)` (CL-JOU-21);
`stats_source_mappings_source_ref_key (stats_source, source_player_ref)` — an identity can be
linked to one followed player only, whatever his status (JOU-10, CL-JOU-04, CA-JOU-08); nulls do
not collide.

Row checks: `stats_source_mappings_established_check`
`(status = 'established') = (source_player_ref IS NOT NULL) AND (status = 'established') = (established_at IS NOT NULL)`:
the source identity and the confirmation date each follow the status, so a mapping to establish keeps neither;
`stats_source_mappings_player_file_check` `player_file_read_at IS NOT NULL OR player_file_team_id IS NULL`
(CL-JOU-25).

Indexes: the two unique indexes serve every lookup (by player for the fetch gate, by source
reference when ingesting box-score lines).

```ts
type StatsSourceMappingStatus = 'to_establish' | 'established';
type StatsSourceKey = 'sportsdataverse_espn'; // the port's ProviderId values, snake_case
```

### 1.14 `mapping_candidates` — `MappingCandidate`

The source identities offered for confirmation while a mapping is to establish, with what tells
namesakes apart: name, teams, seasons played (JOU-10, STA-03, 07 « Données manipulées »). The
search runs in the stored player directory (`player_directory_entries`, 1.12), never through the source, so adding a player never waits for it
(module map, choice 31); it runs at the addition and again after every statistics update while
the mapping is to establish.

| column              | type        | null | default  | constraint or reference                                                                                                                                                                                                                             | class | spec IDs          |
| ------------------- | ----------- | ---- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----------------- |
| `id`                | integer     | no   | identity | primary key                                                                                                                                                                                                                                         | —     | —                 |
| `mapping_id`        | integer     | no   | —        | `REFERENCES stats_source_mappings(id) ON DELETE CASCADE`                                                                                                                                                                                            | PI    | JOU-10            |
| `source_player_ref` | text        | no   | —        | the candidate's identifier in the source                                                                                                                                                                                                            | PI    | STA-03            |
| `display_name`      | text        | no   | —        | as the source writes it                                                                                                                                                                                                                             | PI    | JOU-10            |
| `current_team_id`   | integer     | yes  | —        | `REFERENCES teams(id) ON DELETE RESTRICT`                                                                                                                                                                                                           | PI    | JOU-10            |
| `first_season`      | text        | yes  | —        | the season-label check of `seasons.season` (`seasonLabel`), on `first_season`                                                                                                                                                                       | PI    | JOU-10, STA-03    |
| `last_season`       | text        | yes  | —        | the same check, on `last_season`                                                                                                                                                                                                                    | PI    | JOU-10, STA-03    |
| `team_ids`          | integer[]   | no   | `'{}'`   | teams of his lines in the directory, most recent first; display only                                                                                                                                                                                | PI    | JOU-10, STA-03    |
| `found_at`          | timestamptz | no   | `now()`  | —                                                                                                                                                                                                                                                   | —     | JOU-10            |
| `is_preselected`    | boolean     | no   | `false`  | at a statistics-source replacement, the candidate that the new source's published crosswalk matches to the player's identity in the former source (`mapPlayers`); only a preselection, which the owner confirms or replaces through the JOU-10 flow | —     | STA-03, CL-TRV-14 |

Unique: `mapping_candidates_mapping_ref_key (mapping_id, source_player_ref)`;
`mapping_candidates_preselected_key (mapping_id) WHERE is_preselected` — at most one preselected
candidate per mapping.

Lifetime: replaced at each search, except the candidate the crosswalk preselected, which keeps its
mark until the owner confirms a mapping, also when a later search no longer finds it (CL-TRV-14):
`storeCandidates` of `src/lib/games/mapping.ts` writes the candidates found, the preselected
identity marked, and, when the search misses it, keeps its stored description and `found_at` and
lists it after those found; a search that finds it again writes what it found, with that search's
`found_at`. All rows of a mapping are deleted when it becomes established (store less). Candidates
may describe NBA players who are not followed; they never leave this table. "Already followed as
{name}" is derived by joining `source_player_ref` with established mappings (CL-JOU-04).

## 2. Lifecycles

### 2.1 Game status (STA-05, CL-STA-17)

| from        | to                           | trigger                                                                                                                      | guard                                          | side effects                                                                                                                                                                                                                                                                                                                                                                                      |
| ----------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (none)      | scheduled                    | schedule ingested                                                                                                            | an official game (CL-STA-16)                   | stored with its season from its date (CL-STA-28)                                                                                                                                                                                                                                                                                                                                                  |
| (none)      | final, postponed or canceled | schedule ingested, the game already in that state, as every game of a backfilled season is final                             | an official game (CL-STA-16)                   | stored with its season from its date, its score for a final game (CL-STA-28); its lines are fetched with the season's box scores                                                                                                                                                                                                                                                                  |
| scheduled   | scheduled                    | time published, or a later time                                                                                              | —                                              | `scheduled_start_at` replaced, `is_start_time_tbd` false; next game and dependent cases recalculated (STA-28, STA-31)                                                                                                                                                                                                                                                                             |
| scheduled   | in_progress                  | source                                                                                                                       | —                                              | —                                                                                                                                                                                                                                                                                                                                                                                                 |
| in_progress | final                        | source                                                                                                                       | —                                              | scores set; the game day's update fetches lines (STA-32)                                                                                                                                                                                                                                                                                                                                          |
| scheduled   | final                        | source, the game never seen in progress — the chosen source's daily refresh shows a game either before or after it is played | —                                              | as from `in_progress`                                                                                                                                                                                                                                                                                                                                                                             |
| scheduled   | postponed                    | source                                                                                                                       | —                                              | not a team game, absence or next game while postponed (CL-STA-17)                                                                                                                                                                                                                                                                                                                                 |
| postponed   | scheduled                    | the adapter links the make-up game                                                                                           | same two teams, same season, the make-up label | takes the make-up's date, instant and status; `make_up_source_game_ref` stored; upcoming derived events re-checked (CL-TAX-19)                                                                                                                                                                                                                                                                    |
| scheduled   | canceled                     | source                                                                                                                       | —                                              | ignored by every rule; upcoming derived events on it dropped (CL-TAX-19)                                                                                                                                                                                                                                                                                                                          |
| final       | final                        | a correction of the score in the window                                                                                      | not consolidated, or a manual refetch          | team records and the opponent criterion recalculated                                                                                                                                                                                                                                                                                                                                              |
| any         | (unchanged)                  | the port holds back the game's row, its status value not recognized yet                                                      | —                                              | the game keeps what is stored; `games` journals a warning naming the value, the value in its parameters and the source's game identifier in its technical details (operations.md §1.2); a game canceled under that value stays scheduled until it is recognized, at the next read of that schedule, its cases waiting with "statistics pending" without limit, an exception to SEN-47 (CL-STA-17) |

### 2.2 Game consolidation (STA-33)

| from                 | to           | trigger                                  | guard                                               | side effects                                          |
| -------------------- | ------------ | ---------------------------------------- | --------------------------------------------------- | ----------------------------------------------------- |
| in_correction_window | consolidated | first statistics update after the window | `games.correctionWindowDays` elapsed since the game | `consolidated_at` set; never requested again (STA-42) |

### 2.3 Box-score status (STA-09, STA-10, STA-35, CL-STA-04, CL-STA-11)

| from                            | to                              | trigger                                                                                                                                                                 | guard                                                                                                                                                   | side effects                                                              |
| ------------------------------- | ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| (no row, participation unknown) | complete, incomplete or suspect | a fetch brings a played line                                                                                                                                            | mapping established                                                                                                                                     | checks run before any calculation; the case recalculated                  |
| (no row, participation unknown) | (no row, not played)            | a fetch brings his team's lines without a played line for him                                                                                                           | —                                                                                                                                                       | `*_lines_published` set; the walk skips the game as an absence            |
| (no row, participation unknown) | unavailable                     | first statistics update after more than `games.boxScoreUnavailableAfterDays` counted days since the game's US date; at once for a past-season game listed without lines | a day counts unless a `stats_source_unavailable`, `stats_source_schema_changed` or stats-source `quota_reached` incident was open during it (CL-STA-11) | placeholder row; the case becomes not measurable, `box_score_unavailable` |
| incomplete or suspect           | complete                        | a later fetch makes it complete and consistent                                                                                                                          | in the window, or a manual refetch                                                                                                                      | corrections traced; recalculation                                         |
| complete                        | incomplete or suspect           | a correction                                                                                                                                                            | as above                                                                                                                                                | corrections traced; recalculation                                         |
| unavailable                     | complete, incomplete or suspect | a manual refetch supplies the line                                                                                                                                      | —                                                                                                                                                       | the case can become measurable again (STA-35)                             |

### 2.4 Fetch queue item (STA-36, STA-39, STA-40)

| from    | to      | trigger                                                                                                                                                                                                               | guard                                                          | side effects                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| (none)  | pending | a need appears (mapping established, import, daily update, manual refetch)                                                                                                                                            | no unit with the same scope (unique index)                     | priority set; an existing unit takes the higher need and the later `requested_at`, and its next attempt comes forward only when it waits for no setback (`wait_reason` unset) and moves from level 3, 4 or 5 to level 1 or 2 (`request` of `src/lib/games/fetch-requests.ts`; STA-39, CL-STA-15)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| pending | leased  | an invocation leases it                                                                                                                                                                                               | due, quota left (the 10 % reserve kept for priorities 1 and 2) | `lease_expires_at` set                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| leased  | (done)  | the port returns `next = null`                                                                                                                                                                                        | —                                                              | rows upserted, the requests its changes call for recorded through the caller's hooks — recalculation jobs, full derivations for a changed team history or a stored history (module map §4; CL-SEN-16, CL-TAX-19) — and the unit deleted, in one transaction (TRV-29, TRV-30); after every answer that stores rows, the unit's transaction runs `consolidate`, `markUnavailable` and `refreshIndicators` (`derive` of `src/lib/games/fetch-derive.ts`). A unit that a mapping or a new request of its scope overtook during its read is kept, due at once, never deleted (`requested_at > read_at`, or a mapping established after `read_at`): `read_at` is the instant the read took its players, a mapping counts only for a unit read by player (`season_box_scores`, `player_records`), and the kept unit has its `attempts`, `wait_reason`, `failing_since` and `cursor` cleared (`finishUnit` of `src/lib/games/fetch-store.ts`; CL-STA-34) |
| leased  | pending | a refused answer (`StoreRefusal` of `src/lib/games/fetch-ingest.ts`: `unknown_teams`, `player_not_found` or `other_source`) or lines whose season's games file was never stored (`games_not_stored`, before any call) | —                                                              | `next_attempt_at` = now + `games.retryIntervalHours`; for `unknown_teams` and `games_not_stored` only, the season's games requested at the unit's level (`postpone` of `src/lib/games/fetch-requests.ts`; CL-STA-34)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| leased  | pending | outage answer                                                                                                                                                                                                         | —                                                              | `attempts` + 1; `next_attempt_at` per `games.retryFirstDelayHours` and `games.retryIntervalHours`; `wait_reason = 'outage'`; incident after `games.incidentAfterHours` (STA-37)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| leased  | pending | quota answer of the source                                                                                                                                                                                            | —                                                              | `wait_reason = 'quota'`; `next_attempt_at` = the quota reset; `quota_reached` incident (STA-39, CL-STA-15)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| leased  | pending | deferral by the quota guard (a ceiling reached, or the reserve kept)                                                                                                                                                  | no call made                                                   | `next_attempt_at` moves to the end of the wait (`quotaWaitEnd`) and the lease is released; `attempts`, `wait_reason`, `failing_since` and `schema_changed_at` kept (`settleDeferral` of `src/lib/games/outage-deferral.ts`; STA-36, STA-39, CL-STA-15); the guard opens `quota_reached` when a limit is reached (`admit` of `src/lib/quotas/guard.ts`: `verdict.reached`; TRV-05)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| leased  | pending | lease expires (crashed run)                                                                                                                                                                                           | —                                                              | resumes from `cursor` (TRV-30)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

### 2.5 Statistics-source mapping (JOU-10, JOU-12, STA-03)

| from         | to           | trigger                                                                                               | guard                                                                         | side effects                                                                                                                                                                                                                                                                                                                                                         |
| ------------ | ------------ | ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| (none)       | to_establish | player added                                                                                          | —                                                                             | candidate search; candidates stored                                                                                                                                                                                                                                                                                                                                  |
| (none)       | to_establish | a statistics-source replacement (CL-TRV-14), for every followed player, in the new source             | —                                                                             | candidate search in the new source's directory; the candidate its crosswalk matches to the player's established identity in the former source is stored with `is_preselected` (`mapPlayers`), never established without the owner; the player's cases of the seasons the new source serves wait with `mapping_not_established` until he confirms (STA-03, CL-JOU-21) |
| to_establish | to_establish | statistics update, or the owner's search                                                              | —                                                                             | `last_searched_at` set; candidates replaced, the crosswalk's preselected one kept (§1.14); new candidates shown in the to-do list (JOU-10)                                                                                                                                                                                                                           |
| to_establish | established  | owner confirms a candidate                                                                            | the reference is linked to no other followed player (unique index; CL-JOU-04) | candidates deleted; fetch units queued in STA-40 order; birthday filled from the source if empty (CL-JOU-16); current team observed (CL-STA-27); a full derivation for him (CL-TAX-19)                                                                                                                                                                               |
| established  | to_establish | owner changes the mapping (JOU-12), or the source no longer knows the identifier (07 « Cas limites ») | —                                                                             | nothing fetched for the player; his cases wait with `mapping_not_established` (SEN-07)                                                                                                                                                                                                                                                                               |
| to_establish | established  | owner confirms a different identity after a change                                                    | as above                                                                      | box-score lines of the former identity deleted; new lines fetched; every case of the player recalculated; a birthday from the source replaced, an owner-entered one kept; current team observed again; a full derivation (CL-JOU-11, CL-TAX-19)                                                                                                                      |

## 3. Invariants

| rule                                                                                                                                                                                                                                                                                                                                                          | spec IDs                                | enforced by                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------ |
| Only official games are stored; All-Star games and the NBA Cup final are flagged by the adapter and dropped at ingestion                                                                                                                                                                                                                                      | STA-04, CL-STA-16                       | statistics adapter and ingestion service               |
| Candidate search reads the stored directory, never the source; team history never reads the directory                                                                                                                                                                                                                                                         | JOU-10, CL-JOU-18, module map choice 31 | player and games services                              |
| One row per source game, a make-up folded into its postponed original                                                                                                                                                                                                                                                                                         | STA-05, CL-STA-17                       | unique indexes on `games`                              |
| The ingestion service decides a game's season, and the adapter returns the rows as the file has them: a row of season S's file is S's when dated on or after 1 July of S's first year, an earlier row belongs to the season before and is not stored from S's file, and a game that two files list is kept once, under the earlier season whose file lists it | STA-48, CL-STA-28                       | ingestion service                                      |
| All data of a season — schedule, results, series, lines — comes from the one source assigned to it                                                                                                                                                                                                                                                            | CL-STA-23                               | ingestion service; `stats_source` on every row         |
| No missing value is replaced by zero, an average or an estimate                                                                                                                                                                                                                                                                                               | STA-10                                  | adapter; nullable element columns                      |
| A sheet failing a check is suspect, and a suspect or incomplete sheet enters no calculation                                                                                                                                                                                                                                                                   | STA-09, STA-10                          | row check on `failed_checks`; engine reads `status`    |
| Lines exist only for followed players with an established mapping of that source                                                                                                                                                                                                                                                                              | JOU-10, STA-03                          | ingestion service                                      |
| Consolidated games are never requested again, except by a manual refetch                                                                                                                                                                                                                                                                                      | STA-42, STA-44                          | fetch-queue service                                    |
| Recalculations never call the source                                                                                                                                                                                                                                                                                                                          | STA-43, SEN-36                          | engine purity (`src/lib/stats-engine` is pure)         |
| A late source is not an outage: only failed requests count toward STA-36 and STA-37                                                                                                                                                                                                                                                                           | CL-STA-10, CL-TRV-23                    | statistics update service                              |
| A placeholder game with undetermined teams is no team's game                                                                                                                                                                                                                                                                                                  | CL-STA-14                               | row check (status scheduled); engine                   |
| The did-not-play reason is never stored                                                                                                                                                                                                                                                                                                                       | JOU-21, DSN-15                          | adapter; no column                                     |
| A statistics identity is linked to at most one followed player, whatever his status                                                                                                                                                                                                                                                                           | JOU-10, CL-JOU-04                       | unique index `stats_source_mappings_source_ref_key`    |
| A player has one mapping per statistics source                                                                                                                                                                                                                                                                                                                | CL-JOU-21                               | unique index `stats_source_mappings_player_source_key` |
| Nothing is fetched for a source whose mapping is not established                                                                                                                                                                                                                                                                                              | JOU-10, STA-03                          | fetch-queue service                                    |

## 4. Stored or derived

| item                                                                                                       | stored or derived                                                                     | recalculated when                                                                                                                                                                                                                              | spec IDs                  |
| ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| Series, game numbers, wins before, elimination flag                                                        | stored on `series` and `games`                                                        | each ingestion of a season's postseason games                                                                                                                                                                                                  | STA-05, STA-07, CL-STA-18 |
| Box-score status and failed checks                                                                         | stored                                                                                | each write of the line; `unavailable` at the daily update                                                                                                                                                                                      | STA-09, STA-10, STA-35    |
| US date (the day of the game) and the deemed start of a time to be determined                              | stored on `games`                                                                     | each schedule ingestion                                                                                                                                                                                                                        | CL-STA-14, CL-TRV-03      |
| Participation in a game (played, not played, unknown)                                                      | derived                                                                               | on read, from `box_scores` and the team's `*_lines_published`                                                                                                                                                                                  | CL-STA-04                 |
| Team membership at a date                                                                                  | derived                                                                               | from played lines and `player_team_changes`                                                                                                                                                                                                    | CL-STA-05                 |
| Game Score, decimal minutes, performance index                                                             | derived (engine)                                                                      | each recalculation                                                                                                                                                                                                                             | STA-11, STA-12, H-13      |
| Playing-time threshold per player and season, usable classification                                        | derived (engine)                                                                      | each recalculation of the season (CL-STA-07)                                                                                                                                                                                                   | STA-14, STA-15, CL-STA-07 |
| Season baseline                                                                                            | derived (engine); the case stores what it used                                        | each recalculation                                                                                                                                                                                                                             | STA-16 to STA-24          |
| Team win-loss record                                                                                       | derived (engine)                                                                      | each recalculation, from stored final regular-season scores                                                                                                                                                                                    | STA-06, CL-STA-19         |
| Phase finished (league-wide regular season; per team postseason)                                           | derived                                                                               | on read                                                                                                                                                                                                                                        | STA-20, CL-STA-02         |
| Next game, or « aucun match prévu » with its reason                                                        | derived                                                                               | on read; never copied (STA-28)                                                                                                                                                                                                                 | STA-26, STA-28, CL-STA-20 |
| A season's span (`SeasonSpan`: its first regular-season game day, and its last game day once it is closed) | derived (engine, `seasonSpan`), from the games module's aggregate reads of the season | on read; closed once its Finals are over, which `phaseState` also answers once a later season has a stored game, on its last final playoff game, or on its last game when none is final; open otherwise; no span without a regular-season game | STA-48, CL-STA-28         |
| Season covered by the source                                                                               | stored in `seasons`                                                                   | each read of the season's games (its coverage)                                                                                                                                                                                                 | STA-45, CL-STA-22         |
| Counted days before "unavailable"                                                                          | derived                                                                               | from stored incident periods (`incidents`)                                                                                                                                                                                                     | STA-35, CL-STA-11         |
| Long-fetch progress « 9 sur 14 saisons »                                                                   | derived                                                                               | from the player's career seasons, `stats_source_versions` and the queue                                                                                                                                                                        | STA-41                    |
| Indicators of the player page                                                                              | stored in `player_indicators`                                                         | each statistics update; each stored season (first NBA game)                                                                                                                                                                                    | STA-46, STA-47, CL-STA-12 |
| Indicative comparison (Lot 2)                                                                              | derived                                                                               | on read; never stored as a gap                                                                                                                                                                                                                 | STA-23, CL-STA-13         |
| Completeness of a competition day: which final games still lack lines                                      | derived                                                                               | after each ingestion, from `games` and its lines flags                                                                                                                                                                                         | STA-35, CL-TRV-23         |
| Mapping candidates                                                                                         | stored in `mapping_candidates`                                                        | searched in the directory at the addition and after each statistics update                                                                                                                                                                     | JOU-10, STA-03            |

## 5. Exchange formats

No format of the application's own. Data enters through the source-neutral `stats-source` port of
the module map (section 5; the adapter's field mapping is in the statistics-source evaluation,
section 12):

| port operation       | stored in                                                                                                                                                                                                                                                                                                                        |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `getPublication`     | `stats_source_versions` (`publication`: last refresh instant and version)                                                                                                                                                                                                                                                        |
| `getSeasonGames`     | `games` (tip-off instant, "time known", the game's day, teams, status, score, overtimes, series round and number, make-up link), `series`, `teams`, `team_source_refs`, `team_seasons` (the season's team list) and `seasons` (its coverage); excluded games are dropped; the neutral-site flag is not stored (no rule reads it) |
| `getSeasonBoxScores` | `box_scores` of the followed players (did-not-play lines and their reason never stored; an unknown ejection stays null) and the lines flags of `games`                                                                                                                                                                           |
| `getSeasonPlayers`   | `player_directory_entries` and `player_directory_teams`, after writing the season's `seasons` row if it has none yet (coverage still pending), so that a past season's directory can be stored before its games are read                                                                                                         |
| `getPlayerRecords`   | the current-team and birthday observations of [players.md](players.md) (day and month only); its version in `stats_source_versions` (`player_records`, the current season), sent back with the next read except for a newly mapped player (§1.9)                                                                                 |
| `mapPlayers`         | nothing until a replacement; then, for each player, the preselected `mapping_candidates` row of his new mapping to establish, never an established mapping: the owner confirms each one (STA-03, CL-TRV-14, record 0012)                                                                                                         |

Every read records its version in `stats_source_versions`; instants cross the port as epoch
milliseconds and dates as `YYYY-MM-DD`, a game's day being its US Eastern date (CL-TRV-03).

## 6. Rulings applied

- Schema files: the games module's tables span three files of `src/lib/db/schema/`: `games.ts`
  (`teams`, `team_source_refs`, `seasons`, `team_seasons`, `series`, `games`,
  `player_directory_entries`, `player_directory_teams`), `games-fetch.ts` (`fetch_queue_items`,
  `stats_source_versions`) and `games-followed-players.ts` (`stats_source_mappings`,
  `mapping_candidates`, `box_scores`, `stat_corrections`, `player_indicators`).
- ADR 0012: coverage gives way; uncovered seasons make cases not measurable (CL-STA-22).
- CL-STA-02: two phases, `GamePhase` on games, `BaselinePhase` on cases.
- CL-STA-03: `overtime_count`, null when unknown.
- CL-STA-04, CL-STA-11: the lines-published flags, the unavailable placeholder, the counted days.
- CL-STA-06: whole minutes, `seconds` null, the rounded-minutes notice.
- CL-STA-10, CL-TRV-23: `stats_source_versions.source_refreshed_at` holds the probe's answer;
  each competition day's result and the consecutive late days are counted from `task_runs`
  ([operations.md](operations.md)).
- CL-STA-12: `first_nba_game_on` stays null until it is certain.
- CL-TRV-03, CL-STA-14, CL-IHM-07: the day of a game is its US Eastern date for every rule and
  display, the venue's local date included; no venue time zone, venue date or venue table is
  stored; a time to be determined is deemed to start at 00:00 US Eastern time on that day.
- CL-STA-16: All-Star games and the NBA Cup final are dropped at ingestion and never stored: no
  flag, no row (an All-Star game's teams are not franchises in any case).
- CL-STA-17: one game, with the make-up identifier as an alias.
- CL-STA-18: `series` and the nullable elimination flag.
- CL-STA-19: records from stored scores only.
- CL-STA-21, CL-JOU-15: the indicators cover the season in progress, or between seasons the last
  season played, and name it.
- CL-STA-23, CL-TRV-14: application team ids, `team_source_refs`, `stats_source` on every row,
  `seasons.stats_source` for the source serving each season; at a replacement the season in
  progress is fetched again whole as a forced refetch (STA-44), every differing value replaced and
  traced in `stat_corrections` with origin `manual_refetch`, and its rows take the new source's
  identifiers.
- Module map (choice 31, section 5): the team list, the coverage and the player directory come with
  each season's reads; candidate search runs in the stored directory; series round and game number
  missing in old seasons are derived when the series are rebuilt.
- CL-STA-26: `stat_corrections` keeps old values; event corrections keep them only as CL-DSN-15
  says.
- CL-STA-28: seasons are written `2024-25` in data and on screen, from the date.
- Own choice: lines for "not played" are not stored; participation is derived from the published
  flags, which is all CL-STA-04 needs (store less).
- Own choice: `failed_checks` keeps the STA-09 anomaly on the line itself, so the case can say why
  its sheet is suspect after the journal's 90 days; its five values are new code names for the
  glossary.
- Own choice: `fetch_queue_items.kind` names the module map's units of work and
  `stats_source_versions.resource` its season reads; `series.round` uses the evaluation's round
  values. These lists are new to the glossary.
- Own choice: `games.schedule_changed_at` serves the "changes since an instant" read that the
  next game, dependent cases and Lot 2's expected games need (STA-28, ALE-23).
- CL-JOU-11: consequences of a mapping change.
- CL-JOU-21, CL-STA-23: one mapping per source; one source today.
- Own choice: candidates are rows rather than a snapshot, because "already followed as {name}"
  joins them with the established mappings.
- Module map: `games` writes the mapping and its candidates, so they are described here (schema
  file `games.ts`); `players` reads them.

## 7. Diagram

```mermaid
erDiagram
  teams ||--o{ team_source_refs : "mapped by"
  teams ||--o{ games : "home / away"
  series ||--o{ games : groups
  teams ||--o{ series : "pairs"
  games ||--o{ box_scores : "lines of followed players"
  followed_players ||--o{ box_scores : has
  teams ||--o{ box_scores : "played for"
  followed_players ||--o{ stat_corrections : has
  games ||--o{ stat_corrections : on
  followed_players ||--|| player_indicators : "computed for"
  games ||--o{ fetch_queue_items : "manual refetch"
  seasons ||--o{ games : "assigned source"
  seasons ||--o{ team_seasons : "team list"
  teams ||--o{ team_seasons : "name that season"
  seasons ||--o{ player_directory_entries : "directory"
  player_directory_entries ||--o{ player_directory_teams : "teams of his lines"
  teams ||--o{ player_directory_teams : "stint"
  followed_players ||--o{ stats_source_mappings : "one per source"
  stats_source_mappings ||--o{ mapping_candidates : "while to establish"
```
