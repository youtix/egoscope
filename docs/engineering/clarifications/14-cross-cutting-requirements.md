# Clarifications — 14 Exigences transverses

Rulings on the unclear points of the French spec [`docs/14-exigences-transverses.md`](../../14-exigences-transverses.md), numbered `CL-TRV-nn`.
The decision records (`docs/adr/`, with the register `docs/engineering/spec-deviations.md`) and these rulings override the spec text where they say so; the French spec is authoritative everywhere else.

## CL-TRV-01 — English everywhere

- **Affects:** TRV-24, TRV-26, TRV-42, TRV-79, CA-TRV-13; record 0010
- **Problem:** the interface, messages, journal, task names and documentation are required in French, with French date usage and a decimal comma.
- **Ruling:** as decided: interface, messages, journal and documentation are in English, with American spelling; task names are plain English (glossary); every message answers the four questions of TRV-42 in plain English; numbers use a decimal point and a comma for thousands, with an explicit sign and a true minus (+0.62, −0.40); dates follow CL-TRV-02. Criteria that expect French strings are tested against their English equivalents.
- **Why:** record 0010.
- **Owner review:** no

## CL-TRV-02 — How instants and games are displayed

- **Affects:** TRV-24, TRV-71, CA-TRV-36, IHM-13, IHM-14, TEL-04; record 0010
- **Problem:** TRV-71 always gives a game's US date and local time, while IHM-14 recalls the US date only when it differs; the examples of 12 omit the time zone.
- **Ruling:** 14 owns the rule, which the rulings on 11 and 12 apply (CL-IHM-04, CL-IHM-07, CL-TEL-03):
  - every instant shown to the owner — screens, Telegram, journal, readable exports — is in the owner's time zone (IHM-14, Paris by default), in the formats of record 0010 ("Wednesday 18 November 2026, 01:30 Paris time" in full, "Wed 18 Nov 2026, 01:30" in short); the zone is named by the full form, or once at the top of a screen that uses the short form, and after every clock time in Telegram; a date without a time shows no zone;
  - wherever a game is shown, its US date (CL-TRV-03) follows when it differs from the date of its start in the owner's zone, with the part of day of its Eastern start, as in "Wed 18 Nov 2026, 01:30 — Tuesday evening in the US" (IHM-14, CL-IHM-07);
  - the venue's local time is not shown: TRV-71's "and its local time" is read as that recall, and CA-TRV-36 expects "Wednesday 11 November 2026, 04:30 Paris time — Tuesday evening in the US";
  - machine formats stay ISO 8601 (record 0010).
- **Why:** the league's date already places the game; a third time on one phone line adds little, and every file then shows games the same way.
- **Owner review:** yes — a game's local time at the venue, which TRV-71 and CA-TRV-36 mention, is never displayed.

## CL-TRV-03 — The day of a game, inside and outside the US

- **Affects:** TRV-70, TRV-71, TRV-72, H-TRV-11, SEN-02, STA-31, STA-32; record 0015
- **Problem:** "the day of a game is its US date" does not say which US time zone applies, nor what it means for a game played in Mexico or Europe.
- **Ruling:** the day of a game, for every rule and every display, is the calendar date of its scheduled start in US Eastern time (America/New_York), the date the league's schedule uses, games played abroad included (CL-IHM-07). The stats source gives it directly, and it can always be computed from the tip-off instant. It is the "US date" recalled on screens and the competition day of STA-32. Rules that speak of the local date at the venue (SEN-02, STA-31, the birthday of record 0015) use the same date: for official games at their usual hours it is the venue's local date, in North America as abroad, since games in Mexico, Europe or Asia start in the US evening, afternoon or morning. No venue time zone is stored or needed.
- **Why:** one computable date, the league's, the same one every screen recalls; a venue table would change no game's day in practice.
- **Owner review:** no

## CL-TRV-04 — Backup storage: encryption, real deletion, privacy

- **Affects:** TRV-47, TRV-50, TRV-53, TRV-56, TRV-75 (steps 3, 5, 13), DSN-28, Q-TRV-01; record 0018
- **Problem:** rotation and withdrawal require an old backup to really disappear, and "reachable only after login" has to be given a meaning for storage outside the application.
- **Ruling:**
  - Each backup is one object in the owner's private space, encrypted with authenticated encryption (for example AES-256-GCM) under the key from the deployment configuration; its name holds only its creation instant in UTC and its kind (weekly, manual, before an update). It holds no key and no token (TRV-51, TRV-64).
  - Storage must delete for real. The adapter stores each backup as one deletable object, deletes it through the provider's interface, then checks that no listing and no address returns it. It never stores a backup in a git history (commits, the contents interface), a gist, or any storage that keeps versions, revisions, snapshots or a recycle bin; versioning and soft deletion must be off, which the installation check verifies where the provider allows. Release assets of a private repository deleted through the interface, or the host's file storage, qualify; the service sheet records the choice (record 0011).
  - Rotation: after each successful backup, every backup beyond the configured number is deleted, the most recent being kept, all kinds counted together. A failed or unverified deletion opens the "backup failed" incident, and the backup stays in the application's backup register as still stored.
  - "Only after login" (TRV-56) means never public: the space is private, and no address that reads a backup without the owner's credentials is ever created (no public link, no "anyone with the link"). Before each upload the adapter checks that the space is private; if it is not, it uploads nothing and opens "backup failed" with that cause. The application offers no download of backups; exports are downloaded only after login.
  - A missing key or token, an unreachable space or a failed upload opens "backup failed" (TRV-50), one incident per cause, closed by the next successful backup (TRV-45).
  - The installation check (TRV-47) writes a test object, reads it back, decrypts it, deletes it, verifies that it is gone, and checks that the space is private.
- **Why:** a backup kept anywhere after rotation would break TRV-50 and DSN-28 (record 0018).
- **Owner review:** no

## CL-TRV-05 — What backups and full exports contain

- **Affects:** TRV-51, TRV-52, TRV-53, TRV-57, TRV-63, DSN-32; records 0017 and 0018
- **Problem:** TRV-51 lists the content loosely; the drafts, the fingerprints and the account data need an explicit answer.
- **Ruling:**
  - A backup holds all the application's data — players, types and sheets, requests, events of every origin, import traces, articles, cases, statistics, profiles and verdict history, alert sheets, tracked cases, Telegram texts and the link to the conversation, settings, the activity journal with its technical details, incidents and task-run history — and the value of the withdrawn-events counter.
  - It never holds: deployment configuration values; drafts, server copies included (CL-DSN-17, CL-IHM-10); the entries of the withdrawal ledger (CL-DSN-08); the account's password data (its hash and the fingerprint of the initial password, TRV-63); sessions and login-failure state.
  - A full export (TRV-52) holds the same as a backup, unencrypted, in its documented open format.
  - A restore keeps the target database's account data, if it has any, and closes all sessions, with the end reason "restored"; otherwise the account is initialized from the configured initial password (TRV-57) and the owner chooses a new one. A device that presents a session the restore closed is told "Data restored" and erases its device data, drafts typed offline included, as at a reset (IHM-08, DSN-33, CL-IHM-10): what it holds came from the data before the restore.
  - A restore never calls `ensureAccount`, which would make the configured initial password the account's again when the account started from another one: `lockOrCreateAccount(tx)` of `@/lib/auth` locks an existing account and leaves it as it is, whatever the environment, and gives a target without an account one from the initial password. Not in the code on `main`: F-restore (issue #171) builds it.
- **Why:** the exclusions are what 13 forbids or what must not travel between installations; the rest rebuilds the application identically.
- **Owner review:** yes — after a restore into a new database the owner logs in with the initial password and sets a new one; after any restore, each device erases what it held, offline drafts included, at its next contact.

## CL-TRV-06 — What a restore does with withdrawals and deletions made since the backup

- **Affects:** TRV-53, TRV-77, CA-TRV-16, CA-TRV-25, DSN-28, DSN-29, JOU-24; records 0017 and 0018
- **Problem:** restoring an older backup brings back events withdrawn and players deleted after it, and an older counter value.
- **Ruling:**
  - A restore targets either the current database, whose application data it replaces, or a new empty one (TRV-53). It needs the backup key (record 0018) and runs as one documented command.
  - It never overwrites the withdrawal ledger (CL-DSN-08) nor the account data (CL-TRV-05). When the target is a new database and the previous one is still reachable, as when the database service is replaced (TRV-77), the command first copies the ledger from the previous database. The copy keeps, for a fingerprint already in the target, the later of its two instants, and gives a new one the instant it had in the previous database, never the clock's.
  - After loading the data it re-applies the ledger, without changing the counter and without creating any fingerprint:
    - a restored player whose identifier matches a deleted-player entry (CL-JOU-24) is deleted again, with the scope of JOU-24, with no new attempt to delete Telegram messages;
    - for each live fingerprint, the restored events of the same player and type are compared with its day: exactly one on that day is withdrawn again with the scope of DSN-27, with no new attempt to delete Telegram messages; when several fall on that day, or none does but some fall within the correspondence window (CL-DSN-06, CL-IMP-34), none is withdrawn and the restore summary lists them, each with a link, for the owner to check. Only a fingerprint recorded since the backup takes part, one whose instant is later than the backup's less one hour (`BACKUP_HOLD_MARGIN_MS`, the margin of CL-DSN-07: a withdrawal still open when the backup read the data can carry an earlier instant than the backup's); the backup already reflects an older one, so no event is withdrawn again nor listed for it.
  - The counter keeps the larger of the ledger's value and the backup's.
  - After the load, each gapless counter (request references, import numbers) and each identity sequence continues from the larger of the target database's value and the backup's — for an identity sequence, the last value it had issued when the backup was made, erased rows included, which every manifest records (`identity_sequences`), a full export's as a backup's, so that a full export restored into an empty database continues its sequences too (TRV-53); for a new database, the previous database's value when it can still be read —, so that no number or identifier is issued twice (CL-BKT-11, CL-ALE-11, CL-IHM-19). Without the previous database it continues from the backup's: numbers and identifiers issued after the backup's date may then be issued again, an accepted limit.
  - The re-application records a full recalculation (SEN-34), which the first database pass after the restore runs; the restore itself runs the consistency check. The summary (TRV-53, CA-TRV-16) shows the counts, the backup's date, the number of withdrawals and deletions re-applied (numbers only), the events to check, and these warnings: changes made after the backup's date — imports, corrections, dismissals, requalifications, settings — are lost; when the ledger could not be carried over, events withdrawn after that date may be back and must be withdrawn again; when the file is older than the fingerprint horizon (an old export), events withdrawn between the file's date and the start of the horizon may be back. Every draft is erased and every session closed.
  - The re-application of the withdrawal ledger writes no journal entry of its own, and the restore summary's `events_withdrawn_again` counts only the events withdrawn again under a recorded fingerprint.
  - The deletion of a restored player during it writes no deleted-player entry and no journal entry and records no job.
  - A restore whose consistency check fails is kept, its summary says so, and the command prints each failed check and ends in error (TRV-53).
  - `reapplyLedger` of `src/lib/withdrawal/reapply.ts`, which `scripts/restore.ts` gives to `restore` of `src/lib/backups/restore.ts`.
- **Why:** every withdrawal and deletion made since the backup still holds whenever the application can know it; a restored event is withdrawn automatically only when it is certainly the same one. The re-application repeats decisions that the ledger and the journal already record, so a new entry would only say again, beside a restored date, which player or event they concerned. A withdrawal older than the backup is already in the file: applied again, it could only erase another event; within the hour of the margin the application cannot tell, and a withdrawal holds first.
- **Owner review:** yes — a restore withdraws and deletes again on its own, with no new attempt to delete Telegram messages, and asks the owner to check the ambiguous cases, by the fingerprints recorded since the backup alone, less one hour (decided by the coordinator, 30 December); it continues every number and identifier from the larger of the target's value and the backup's, a restore into a new database without the previous one continuing from the backup's; it journals nothing of its own for the re-application, its summary counts only the events withdrawn again under a fingerprint, and a restore whose consistency check fails is kept. The other choices journal the re-application, count in the summary every event withdrawn again, apply every live fingerprint whatever its instant, or undo a restore whose consistency check fails.

## CL-TRV-07 — Runs that crashed

- **Affects:** TRV-26, TRV-28, TRV-30, CA-TRV-08, CA-TRV-09; records 0002 and 0025
- **Problem:** a task never starts while its previous execution is unfinished, and a crashed execution never finishes.
- **Ruling:**
  - Each run records its start, a progress mark at the end of each portion (TRV-30), its end and its result, one of succeeded, failed, interrupted or "source late" (CL-TRV-23). A run without a result yet is running; a postponement (TRV-28) and a missed run (TRV-31) are journal entries, never states of a run.
  - A run without a result stays running while its latest progress mark, or its start, is more recent than the stale delay: twice the host's maximum duration of one invocation, a constant of the code recorded in the hosting service sheet. The daily statistics update waiting for the source is the exception: it does no work between its probes, which need no database, and stays running until a probe sees the refresh or the cut-off comes (CL-TRV-23); the stale delay applies to it only once it fetches.
  - At each wake-up, a run older than that is closed as "interrupted", its end being the moment it was found stale; this is written to the journal at the warning level and its lock is released. The next portion resumes from the last progress mark (TRV-30), in the same wake-up if the task is still due.
  - Repeated interruptions open no incident of their own: once no run succeeds in time, the missed-run rule (CL-TRV-08) opens "task not run".
  - A postponement (TRV-28) is written to the journal once per postponed occurrence, not at every wake-up.
- **Why:** on serverless hosting a crashed invocation never marks its run finished; without a stale delay, the lock would block the task for good.
- **Owner review:** no

## CL-TRV-08 — Missed runs for timed, chained and conditional tasks

- **Affects:** TRV-25, TRV-31, CA-TRV-10, H-TRV-07, SUI-12, STA-32, ALE-05, ALE-19; records 0002, 0025
- **Problem:** the "planned interval" of TRV-31 is undefined for chained tasks, for the queue resumption that runs "while not empty", and for the notification task.
- **Ruling:** due occurrences are checked at each wake-up, at the end of each pass and at each opening of the application.
  - Timed tasks — collection and detection, statistics update, purge, backup: each configured time is an occurrence due at that time; the statistics update follows CL-TRV-23.
  - Chained tasks — detection after collection, each successful collection run being an occurrence; game tracking after the statistics update and the pending statistics fetch resumption when they ingested something, and after each run of the calendar derivation and of the recalculation. An occurrence is due at the parent's end. Game tracking is the task that reads what those runs changed for Lot 2 — tracked cases to create for new calendar-derived events, profile values to complete on the alert sheets that waited for them, "profile changed since issue", outcomes — so Lot 2 follows a derivation or a recalculation by that read; only the Lot 2 steps that must run before a calendar-derived event or a case emptied by a regrouping is deleted run inside them, through the reactions their composition caller passes (module map §1.10). Outside the chain, game tracking is due only at the expected availability of an awaiting tracked case's statistics — its game's scheduled start plus the delay of STA-32 — when that instant comes after its last run; it is never a query at each wake-up (record 0025).
  - Conditional tasks — classification queue resumption, retries of statistics fetches, sending of notifications: an occurrence is due one interval after the previous run started, except for the queue resumption, whose due instants CL-DET-04 rules, and exists only if the condition holds then (an eligible item in the queue, CL-DET-04; a fetch pending; a message due).
  - An occurrence is missed when no run of the task started at or after its due time has succeeded by the due time plus the margin (TRV-31, 2 hours by default). The application then writes one journal entry per missed occurrence, opens one "task not run" incident per task (TRV-45) and starts one catch-up run at once, not one per missed occurrence; a missed run is that journal entry, never a state of a run (CL-TRV-07), and the owning file's catch-up rules apply (COL-45). That run is a scheduled run, recorded with the scheduled origin (CL-COL-07), and it stands for the missed occurrences. The incident closes when a run of the task succeeds.
- **Why:** occurrences give every kind of task a precise due time, which an "interval" does only for timed ones.
- **Owner review:** no

## CL-TRV-09 — Collection and detection hours

- **Affects:** TRV-25, TRV-38, COL-12, CA-TRV-07, CA-TRV-40; record 0019
- **Problem:** TRV-25 allows "one or several" collections a day, while TRV-38 says the daily frequency is fixed and "only the hour" can be set.
- **Ruling:** as decided: two runs a day by default, at 16:30 and 23:00 Paris time, each a collection followed by detection in one pass. TRV-38 reads: the times of day can be set, from one to six a day (CL-TRV-16), but a daily run cannot be removed (D-15). CA-TRV-07 is tested with the 23:00 run; the announcement of CA-TRV-40 names both times in the new zone ("16:30 and 23:00 New York time").
- **Why:** record 0019; D-15 fixes a daily cadence, not a single run.
- **Owner review:** no

## CL-TRV-10 — Cleaning the journal when an event is withdrawn

- **Affects:** TRV-41, TRV-44, CA-TRV-39, DSN-29, IMP-37
- **Problem:** journal entries designate events by player, type and date, and these mentions must disappear at a withdrawal, which makes the journal mutable.
- **Ruling:**
  - An entry never copies an event's player, type, date, description or source into its text: it holds a fixed message and references by identifier (event, player, request, import, alert sheet, type), an entry about an event or a case naming it by that reference alone and the display reading its player and type through it, and the text shown is built when the entry is displayed or exported.
  - When an item is erased (withdrawal, deletion, replacement, requalification, dropped derivation, player deletion), its references are removed from every entry, a withdrawal also emptying the Lot 2 object, such as an alert sheet, that an entry names beside the event, and the entry then reads "an item that no longer exists" or "a deleted player"; technical details of an entry that concerned only that event are deleted.
  - Counts about an import are read from the import trace, which a withdrawal reduces (IMP-37), and are never stored in the entry.
  - The withdrawal itself is written as "an event was withdrawn", with no player, type or date (TRV-41).
  - Apart from this scrubbing and the retention purge (TRV-48), entries are never changed.
- **Why:** references resolved at display time erase every mention at once and keep the journal otherwise append-only.
- **Owner review:** no

## CL-TRV-11 — "Closed by the user" means hidden

- **Affects:** TRV-45, IHM-20, TEL-15
- **Problem:** TRV-45 lets an incident be closed automatically "or by the user", while 12 lets the owner only hide one, which stays open while its cause lasts.
- **Ruling:** the owner's only action on an incident is to hide it (IHM-20, as the screens apply it in CL-IHM-20), which is how TRV-45's « ou par l'utilisateur » is read; a hidden incident stays open while its cause lasts, in the journal and on the status screen, counted among the hidden incidents. Every incident closes automatically when its cause disappears. A refusal before the declared limit (TRV-06) is a cause of the quota incident of its service, whose message then carries TRV-06's invitation to check the service's terms and update the limit; that incident closes as the owning file rules for the service — for classification when no item of the queue is eligible (DET-11, CL-DET-04), for the stats source when its requests resume (STA-39, CL-STA-15) — and, for any other service, when the owner saves a new value for that limit or at the end of the next full period that passes without such a refusal.
- **Why:** a closure by hand while the cause lasts would contradict « reste ouvert tant que la cause subsiste »; every incident then has an automatic end.
- **Owner review:** yes — the owner can hide an incident but never close it.

## CL-TRV-12 — Quota periods and resets

- **Affects:** TRV-03, TRV-05, TRV-06, TRV-09, TRV-46, CA-TRV-02, CA-TRV-03
- **Problem:** "the limit is reached for the period" requires knowing when each period resets, which differs by provider.
- **Ruling:** each quota limit is a parameter with its service, its unit (calls, requests, tokens, bytes, files), its period (minute, day, month, or a rolling window of a stated length) and, for a fixed period, its reset instant and time zone (for example 00:00 UTC); the service sheet gives them (TRV-09 gains "period and reset"). Consumption is counted per limit and per period instance, and the warning of TRV-05 is given once per limit and period instance. A refusal for quota (TRV-06) marks the limit reached until the next reset or, for a rolling window, until the oldest counted operation leaves it. The status screen gives the next reset in the owner's time zone (TRV-46). A limit not yet entered makes the installation check fail for that service; consumption is still counted and TRV-06 still applies.
- **Why:** a period means nothing until its reset is known.
- **Owner review:** no

## CL-TRV-13 — What is reachable without a session

- **Affects:** TRV-58, TRV-65, CA-TRV-19, DSN-33
- **Problem:** "what is strictly necessary to install the application" is not listed.
- **Ruling:** without a session, only these answer: the login page and the static files it needs; the web app manifest; the icons; the service worker script; `robots.txt`; and the machine endpoints that check their own secret (the task trigger, TRV-65; Telegram updates if a webhook is used, with Telegram's secret token). Every other page redirects to the login page and every other data request is refused. Every response carries `X-Robots-Tag: noindex, nofollow`, and `robots.txt` disallows everything. The service worker caches no data before login and clears its data at logout (DSN-33).
- **Why:** a closed list makes TRV-58 testable.
- **Owner review:** no

## CL-TRV-14 — Replacing the stats source

- **Affects:** TRV-12, TRV-15, TRV-77, STA-03, STA-33, STA-34, STA-42, STA-44; CL-STA-23 (file 07 ruling)
- **Problem:** a replacement must lose no data, while stored statistics rest on the old source's identifiers, and the season in progress would otherwise mix two sources.
- **Ruling:** a replacement keeps every stored statistic — schedules, results, box-score lines — with the identifiers of the source it came from, and never fetches a consolidated game again (STA-42), with one exception: the season in progress at the replacement is fetched again whole from the new source, its consolidated games included, so that no season baseline mixes two sources (CL-STA-23). That refetch is a step of the replacement procedure and a forced refetch in the sense of STA-44: it follows the order of STA-40, consumes quota, and every value that differs from the stored one is replaced and traced as a correction (STA-34), so no old value is lost. The owner confirms each player's mapping to the new source through the JOU-10 flow, as STA-03 requires (CL-JOU-21): the new source's published crosswalk, where it has a match for the player, only preselects the candidate, and until the mapping is established nothing of that player is fetched from the new source and his cases wait (CL-STA-23); teams and games are matched between the sources by date, home team and away team for the seasons still open, the season in progress included. Outside the season in progress, no case changes because of the replacement alone; that season's cases follow the corrections of the refetch and the recalculation after it (SEN-34). The procedure is the one of the statistics service sheet (TRV-77); the application has no screen for it, since the sheet's steps rest on the forced refetch of one season from the source assigned to it (STA-44) and on the per-season source assignment (CL-STA-23).
- **Why:** "without loss of data" holds only if stored data never depends on the new source, and STA-44 already allows refetching consolidated data with every difference traced; one source per season keeps every baseline homogeneous (record 0012).
- **Owner review:** yes — at a replacement, the season in progress is fetched again whole from the new source, consolidated games included, and every value that differs is replaced and traced as a correction.

## CL-TRV-15 — TRV-60 cited twice by IHM-09

- **Affects:** TRV-60, IHM-09; CL-TRV-29
- **Problem:** IHM-09 cites TRV-60 for two different rules.
- **Ruling:** as written: TRV-60 covers both the minimum length and the closing of the other sessions when the password changes, at every change of the password, the forced first choice (`choosePassword`) included. A wrong current password at a change is a refused attempt under TRV-61 (CL-TRV-29).
- **Why:** both rules are in TRV-60.
- **Owner review:** no

## CL-TRV-16 — Bounds of every parameter

- **Affects:** TRV-34, TRV-35, TRV-38, TRV-39, TRV-40, CA-TRV-11, CA-TRV-28
- **Problem:** TRV-34 requires the allowed values of each parameter, and no file gives them.
- **Ruling:** the settings screen shows and enforces these bounds, inclusive, integers unless a step is given; a value outside is refused with the bounds in the message. A bound stated by the owning file or its clarifications wins over this table.

  | Parameter (requirement)                                                      | Default                                 | Allowed values                                                  |
  | ---------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------- |
  | Maximum active players (JOU-04)                                              | 30                                      | 1 to 100                                                        |
  | Indicative minimum of players (JOU-04)                                       | 20                                      | 0 to 100, at most the maximum; 0 means no reminder              |
  | Exposure indicator period (JOU-03)                                           | 30 days                                 | 1 to 90 days                                                    |
  | Prolonged-absence threshold (JOU-22)                                         | 10 games                                | 1 to 82 games                                                   |
  | Source indicator period (COL-11)                                             | 30 days                                 | 1 to 90 days                                                    |
  | Collection times (COL-12)                                                    | 16:30 and 23:00                         | 1 to 6 distinct times of day, at least 60 minutes apart         |
  | Read attempts per run (COL-13)                                               | 3                                       | 1 to 5                                                          |
  | Maximum article age (COL-24)                                                 | 3 days                                  | 1 to 14 days                                                    |
  | Excerpt length (COL-27)                                                      | 500 characters                          | 100 to 1,000                                                    |
  | Title dedup window (COL-30)                                                  | 6 hours                                 | 1 to 72 hours                                                   |
  | Dedup trace retention (COL-34)                                               | 180 days                                | 7 to 365 days, at least the maximum article age                 |
  | Not-relevant article retention (COL-36)                                      | 30 days                                 | 1 to 180 days                                                   |
  | Failed runs before "down" (COL-41)                                           | 2                                       | 1 to 10                                                         |
  | Silence period (COL-42)                                                      | 3 days                                  | 1 to 30 days                                                    |
  | Queue priority horizon (DET-09)                                              | 48 hours                                | 1 to 240 hours                                                  |
  | Queue resumption interval (DET-10)                                           | 6 hours                                 | 1 to 24 hours                                                   |
  | Classification attempts (DET-22)                                             | 2                                       | 1 to 5                                                          |
  | Detection threshold (DET-24)                                                 | 70                                      | 1 to 100                                                        |
  | Grouping window (DET-29)                                                     | 72 hours                                | 1 to 240 hours                                                  |
  | Confidence band width (DET-25, CL-DET-24)                                    | 10 points                               | 1 to 50 points                                                  |
  | Maximum sources per event (H-BKT-09)                                         | 3                                       | 1 to 10                                                         |
  | Maximum pasted size (IMP-02)                                                 | 2 MB                                    | 0.5 to 4 MB, step 0.5                                           |
  | Tolerated source lead (IMP-14)                                               | 1 day                                   | 0 to 7 days                                                     |
  | Disallowed source domains (IMP-14)                                           | list of H-IMP-13                        | 0 to 500 domain names, lowercase, without scheme or path        |
  | Link check (IMP-17)                                                          | on                                      | on, off                                                         |
  | Link-check timeout (IMP-17, CL-IMP-25)                                       | 10 seconds                              | 1 to 60 seconds                                                 |
  | Sources offered for the spot check (IMP-23)                                  | 3                                       | 1 to 20                                                         |
  | Correspondence window (IMP-25)                                               | 2 days                                  | 0 to 7 days                                                     |
  | Playing-time floor (STA-14)                                                  | 15 minutes                              | 0 to 48 minutes                                                 |
  | Share of average minutes (STA-14)                                            | 50 %                                    | 0 to 100 %                                                      |
  | Baseline for play-in and playoff games (STA-18)                              | postseason                              | postseason, regular season                                      |
  | Minimum baseline size (STA-19)                                               | 10 games                                | 2 to 82 games                                                   |
  | Partial baseline threshold (STA-24)                                          | 20 %                                    | 0 to 100 %                                                      |
  | Delay after the last tip-off (STA-32)                                        | 3 hours                                 | 1 to 12 hours                                                   |
  | Correction window (STA-33)                                                   | 7 days                                  | 1 to 30 days                                                    |
  | Delay before a box score is unavailable (STA-35)                             | 30 days                                 | 1 to 365 days, at least the correction window                   |
  | Retry delays (STA-36)                                                        | 1 hour, then every 4 hours              | first 0.25 to 24 hours, then 1 to 24 hours, step 0.25           |
  | Delay before an incident (STA-37)                                            | 12 hours                                | 1 to 72 hours                                                   |
  | Quota reserve (STA-39)                                                       | 10 %                                    | 0 to 50 %                                                       |
  | Attachment window (SEN-04)                                                   | 10 days                                 | 1 to 60 days                                                    |
  | Treat co-occurring cases as doubtful (SEN-06)                                | no                                      | yes, no                                                         |
  | Absence length, games after an absence (return from injury, SEN-13)          | 4, 2                                    | 1 to 82; 1 to 10                                                |
  | Treat every playoff game as unusual stakes (SEN-14)                          | no                                      | yes, no                                                         |
  | Opponent strength bounds: low, high (SEN-15)                                 | 25 %, 75 %                              | 0 to 49 %; 51 to 100 %                                          |
  | Opponent minimum games (SEN-15)                                              | 10                                      | 1 to 82                                                         |
  | Valid cases for a player verdict (SEN-23)                                    | 5                                       | 2 to 100                                                        |
  | Verdict thresholds: signal-to-noise for "possible", "probable" (SEN-23)      | 2, 3                                    | 0.5 to 10, step 0.1; "probable" at least "possible"             |
  | Verdict thresholds: mean gap for "possible", "probable" (SEN-23)             | 0.25, 0.40                              | 0 to 5, step 0.01; "probable" at least "possible"               |
  | Profile confidence thresholds: medium from, high from (SEN-25)               | 8, 15 cases                             | 1 to 200; 2 to 500, above medium                                |
  | Profile confidence thresholds: dispersion drop (SEN-25)                      | 1.5                                     | 0.1 to 10, step 0.1                                             |
  | Profile confidence thresholds: doubtful-share drop (SEN-25)                  | 30 %                                    | 0 to 100 %                                                      |
  | Minimum players for a trend, maximum share of one player in a trend (SEN-29) | 3, 50 %                                 | 1 to 30; 1 to 100 %                                             |
  | Counts instead of percentages below (SEN-39)                                 | 20 cases                                | 1 to 200 cases                                                  |
  | Vigilance margin (ALE-16)                                                    | 10 points                               | 0 to 100 points                                                 |
  | Category threshold (SUI-22)                                                  | 0.25                                    | 0 to 5, step 0.01                                               |
  | Minimum tracked cases for an assessment (SUI-26)                             | 10                                      | 1 to 200                                                        |
  | Reminder before the deadline (TEL-10)                                        | 6 hours                                 | 1 to 48 hours                                                   |
  | Incident reminder frequency, incident recurrence window (TEL-15)             | 3 days, 6 hours                         | 1 to 30 days; 0 to 48 hours                                     |
  | Alert grouping threshold, facts detailed per digest (TEL-19)                 | 3, 10                                   | 1 to 20; 1 to 50                                                |
  | Quiet hours (TEL-20)                                                         | 23:00 to 08:00                          | any start and end; equal means none; may span midnight          |
  | Urgent exception, notification categories and sub-options (TEL-21, TEL-24)   | on                                      | on, off                                                         |
  | Daily cap (TEL-22)                                                           | 20 messages                             | 1 to 200                                                        |
  | Link code validity (TEL-29)                                                  | 15 minutes                              | 5 to 60 minutes                                                 |
  | Retry intervals (TEL-35)                                                     | 1, 5, 15, 30, 60 minutes                | 1 to 10 values, strictly increasing, each 1 to 1,440 minutes    |
  | Catch-up interval (TEL-36, CL-TEL-12)                                        | 60 minutes                              | 15 to 1,440 minutes                                             |
  | Time zone (IHM-14)                                                           | Europe/Paris                            | any zone of the IANA time-zone database                         |
  | List page size (IHM-18)                                                      | 50                                      | 10 to 200                                                       |
  | "Deadline soon" delay (IHM-20)                                               | 24 hours                                | 1 to 168 hours                                                  |
  | Draft retention (IHM-42)                                                     | 7 days                                  | 1 to 30 days                                                    |
  | Research tool address (IHM-44)                                               | none                                    | empty, or an https address of at most 2,000 characters          |
  | Maximum description length (DSN-20)                                          | 200 characters                          | 80 to 500                                                       |
  | Quota limits per service (TRV-03)                                            | none                                    | empty until entered, then an integer of at least 1              |
  | Quota warning share (TRV-05)                                                 | 80 %                                    | 1 to 99 %                                                       |
  | Database volume warning share (TRV-07)                                       | 80 %                                    | 1 to 99 %                                                       |
  | Statistics update start, statistics update cut-off (TRV-25, CL-TRV-23)       | 15:00, 20:00                            | any times of day, the cut-off at least one hour after the start |
  | Probe interval while waiting for the source (CL-TRV-23)                      | 60 minutes                              | 15 to 120 minutes                                               |
  | Late days before the incident (CL-TRV-23)                                    | 2                                       | 1 to 7                                                          |
  | Purge time (TRV-25)                                                          | 04:00                                   | any time of day                                                 |
  | Backup day and time (TRV-50)                                                 | Monday 05:00                            | a weekday or "every day", and a time of day                     |
  | Backups kept (TRV-50)                                                        | 8                                       | 1 to 52                                                         |
  | Margin before "task not run" (TRV-31)                                        | 2 hours                                 | 0.25 to 24 hours, step 0.25                                     |
  | Journal retention (TRV-48)                                                   | 90 days                                 | 7 to 365 days                                                   |
  | Export reminder delay (TRV-54)                                               | 30 days                                 | 1 to 365 days                                                   |
  | Minimum password length (TRV-60)                                             | 12                                      | 12 to 128                                                       |
  | Login failures, observation period, lockout duration (TRV-61)                | 5, 15 minutes, 15 minutes               | 3 to 20; 1 to 1,440 minutes; 1 to 1,440 minutes                 |
  | Idle session duration (TRV-62)                                               | 30 days                                 | 1 to 365 days                                                   |
  | Coverage threshold, on a type sheet (CL-TAX-14)                              | 3 outlets in 2 days (media-storm draft) | 2 to 10 outlets; 1 to 7 days                                    |

- **Why:** bounds stop values that would empty a rule of meaning (a verdict on zero cases, a "probable" threshold below "possible") without choosing for the owner; the password floor keeps the security default from being weakened.
- **Owner review:** yes — values outside these ranges are refused, and the minimum password length cannot go below 12.

## CL-TRV-17 — Which parameters affect calculations

- **Affects:** TRV-35, TRV-36, IHM-51, SEN-37, SUI-25; record 0016
- **Problem:** the date of the last change of a parameter that affects calculations is shown, but the set of such parameters is only hinted at ("documents 07, 08 and 10").
- **Ruling:** the date moves when any parameter owned by 07, 08 or 10 changes, and when a type's doubtful-criterion switch changes (CL-TAX-17). It does not move for the detection threshold (not retroactive, TRV-36), for the import parameters of 06 or for the description length of 13. The register (TRV-38) marks each parameter concerned, the switch included; the settings screen shows the mark, and every change of a marked parameter asks the confirmation of IHM-37 (CL-IHM-12).
- **Why:** TRV-35 names the three files; record 0016 adds the switch.
- **Owner review:** no

## CL-TRV-18 — Local times that do not exist or occur twice

- **Affects:** TRV-27
- **Problem:** "a single execution" does not say when it happens.
- **Ruling:** a configured time that does not exist on a spring clock-change day runs at the first instant after the gap; a time that occurs twice on an autumn clock-change day runs at its first occurrence only. The default times (04:00, 05:00, 15:00, 16:30, 23:00 Paris time) are never affected.
- **Why:** one testable instant for each case.
- **Owner review:** no

## CL-TRV-19 — No structure change without a backup first

- **Affects:** TRV-55, TRV-76, TRV-77, CA-TRV-25
- **Problem:** nothing says what happens when the backup that must precede a structure change fails.
- **Ruling:** the step that changes the database structure during an update (TRV-76) first makes a backup of kind "before an update" and checks that it is stored. If that backup fails, no structure change is applied, the update stops with its cause shown, the previous version keeps running on unchanged data, and the "backup failed" incident opens. Only the first installation, on an empty database, has nothing to back up.
- **Why:** the rollback of CA-TRV-25 is only possible if the backup exists.
- **Owner review:** no

## CL-TRV-20 — The deployment checklist

- **Affects:** TRV-74, TRV-75, TRV-77, TRV-79, CA-TRV-24; records 0002, 0008, 0014, 0017, 0018
- **Problem:** the guide is now written for a developer; some of the sixteen steps assume options the decisions removed.
- **Ruling:** as decided, the guide is a developer's checklist; each of the sixteen steps of TRV-75 has an action and a check, with the exact command where one is needed, and:
  - step 3 always creates the backup space, and the trigger account if the trigger needs one;
  - step 5 lists every value of the single list of record 0008, the fingerprint secret, the backup key and the backup token included;
  - step 7 programs one external wake-up call — its address, cadence and secret — instead of one schedule per task, since the application keeps its own schedule (record 0002);
  - step 12 checks, on the status screen, each task's next run as the application computes it;
  - step 13 always runs a manual backup and checks it in the space, decrypting it with the key.

  CA-TRV-24 is read for a developer who has the repository and the owner's accounts (register).

- **Why:** record 0014; the other records remove the "if one exists" options.
- **Owner review:** no

## CL-TRV-21 — The robot's "neutral answer"

- **Affects:** TRV-67, CA-TRV-34, TEL-31
- **Problem:** TRV-67 allows "at most the neutral answer" of 11, which 11 never defines and which TEL-31 replaces with no answer.
- **Ruling:** as ruled for Telegram (CL-TEL-06): the neutral answer is no answer at all. The robot sends nothing to any conversation other than the linked one, a refused linking code and a group included; the link confirmation goes to the conversation that the code has just linked. Each attempt is written to the journal with its instant and the kind of conversation (private, group, channel), never the text or the sender's identity.
- **Why:** "at most" allows none; silence gives a stranger nothing.
- **Owner review:** no

## CL-TRV-22 — When the export reminder starts

- **Affects:** TRV-54, CA-TRV-18, TEL-15
- **Problem:** the delay "since the last export" has no start when no export was ever made.
- **Ruling:** the delay counts from the last full export downloaded or, when none was, from the first start. The reminder stays on the status screen until a full export is downloaded; in Lot 2 it sends one message per reminder (TEL-15). Partial exports do not reset it.
- **Why:** only a full export can rebuild the application (TRV-53).
- **Owner review:** no

## CL-TRV-23 — Daily statistics update: default hour and waiting for the source

- **Affects:** TRV-25, TRV-28, TRV-31, TRV-38, TRV-45, H-TRV-07, STA-32, STA-36, STA-37, SUI-12; statistics service sheet; record 0025
- **Problem:** the default hour of the daily statistics task is 12:00 Paris time, but the chosen source published the previous night between about 11:30 and 13:30 UTC on 22 days out of 23, and at 16:31 UTC on the other: a noon run would never see the previous night's games.
- **Ruling:**
  - The daily statistics update is one run per competition day. It starts by default at 15:00 in the owner's time zone, an editable parameter that replaces the 12:00 of H-TRV-07. From then on the source's refresh instant (the publication probe of the service sheet) is probed about every probe interval, 60 minutes by default. A probe needs no database and is not recorded on its own: the run keeps only the number of probes made and the last refresh instant seen, for the status line.
  - The run ends "succeeded" when a probe sees a refresh made after the last scheduled tip-off of the past competition day plus the STA-32 delay and the data is ingested, or "source late" when the cut-off, 20:00 by default, editable, at least one hour after the start, comes first and the run fetches what is published. After a competition day without games it does not wait. While it waits, the run is running: TRV-28 applies to it as to any run, and the stale delay of CL-TRV-07 does not, since it does no work between probes. A manual run (TRV-33) never waits for the source, and one that ingests a refresh made after the last game satisfies the day's occurrence.
  - For missed runs (TRV-31, CL-TRV-08) the occurrence is due at the start time: it is missed when the day's run has not started by the start time plus the margin, or has no result by the cut-off plus the margin. A late source is never "task not run".
  - A scheduled statistics update that ends `failed` has a result in the sense of this ruling, so its day is not "task not run" and no catch-up run starts; what it could not fetch stays pending for the retries of the statistics fetches (STA-36), and repeated failures open "Stats source unavailable" (STA-37). As built by `isMissed` (`src/lib/scheduler/missed.ts`), which `runCheck` (`src/lib/scheduler/run-check.ts`) applies: for the task with a ready guard, the occurrence is missed when `inTime.length === 0 || (!hasResult && check.at >= resultDeadline)`, where `hasResult` is any day's run started in time that ended, whatever its result, by the cut-off plus the margin (`isEndedBy(span, resultDeadline)`); and `catchUpMissOf` (`src/lib/scheduler/catch-up.ts`) takes a scheduled run that started at or after the occurrence and ended with a result other than interrupted for the catch-up run (`task.readyGuard !== undefined && isAtOrAfter(facts.lastScheduledEndStartedAt, miss.dueAt)`).
  - A day without any game neither counts in the series of late competition days nor breaks it: with `scheduler.statsLateDaysBeforeIncident` at 2, Monday late, Tuesday without games, Wednesday late opens the incident. The series of late days counts the scheduled run of each day alone, and any refresh that lands ends it.
  - As built (SS-games-daily-update, #891), in `src/lib/games/`:
    - `publicationProbe` (`daily-timing.ts`) is the probe without a database: one conditional read of the source's publication, counted through `bumpCounter`, which finds work when the refresh is later than the threshold (`isPast`: `refreshedAt > threshold`), the last tip-off of the competition day plus the STA-32 delay, postponed and canceled games left out;
    - `refreshReadiness` (`daily-timing.ts`) is the check of a database pass while the run waits: ready at once after a day without games (`threshold === null`) or once the stored publication is past the threshold; otherwise it reads the publication when nothing was ever read or the last read is one probe interval old, stores what it read, and in the same pass is ready when that publication is past the threshold, or else gives the next probe;
    - `planDailyUpdate` (`daily-update.ts`) is the database pass of the run: it reads the publication unless the stored one is already past the threshold (after a day without games, that of the latest day with games), queues the fetches, settles the series of late days and gives what it found, `refresh`, `no_refresh` or `no_competition_day`; it never waits;
    - `settleLateDays` (`daily-late-days.ts`) closes the incident on any refresh that landed, a manual run's included (`hasLanded`), and otherwise opens it for a scheduled run alone, once `lateDays` counts `scheduler.statsLateDaysBeforeIncident` days: walking back, a day without games is skipped, and a day with games breaks the series when one of its runs succeeded or none of its scheduled runs ended `source_late`;
    - `dailyUpdateState` (`daily-status.ts`) gives the values of the status line; after `source_late`, the next attempt is the first start time after the run started, so the same day's for a manual run started before it.
  - Not in the code on `main`: SS-task-statistics-update (issue #233) builds the handler and the ready guard, which call `planDailyUpdate`, `publicationProbe` and `refreshReadiness`.
  - A task's handler never writes `task_runs`, which the scheduler owns (module map §1.2, rule 7): the scheduler writes the competition day and the last refresh seen of a running `statistics-update` run through `recordUpdateDay(db, runId, facts)` of `src/lib/scheduler/runs.ts`, and the flush of the counters adds its probe count.
    - Not in the code on `main`: SS-task-statistics-update (issue #233) adds `recordUpdateDay`.
    - As built for the probe count (F-followups-update-probe-count, #922): `countProbeCalls` of `src/lib/scheduler/probe-count.ts`, which `flushCounters` of `flush.ts` calls in the transaction that records the calls' quota usage, adds each `statsSource` call to `probe_count` of the scheduled run it belongs to: of the scheduled `statistics-update` runs, the one that started last at or before the call, when it has not ended or ended at or after it (`callsByRun`: `latest.finishedAt === null || latest.finishedAt >= instant`). A call that no such run holds is left out, a run that never probed keeps null, and the count stays at 32,767 (`MAX_PROBE_COUNT`).
  - While the run waits, the status screen shows "Statistics: waiting for the source's daily refresh (last refresh \<instant>, \<n> probes); next probe about \<time>; cut-off at \<time>". A day that ends "source late" writes a warning to the journal and shows on the status screen "Last night's games not yet published by the source (last refresh \<instant>); next attempt tomorrow at \<start>"; the cases waiting for those games keep the reason "statistics pending" (STA-36); no Telegram message is sent for one late day. After a number of consecutive competition days whose runs ended "source late", 2 by default, editable, the incident "Stats source unavailable" (STA-37) opens with the cause "not refreshed since \<instant>", is notified like any incident (TEL-15), and closes when a refresh lands. Failed probes (no answer, errors) follow STA-36 and STA-37 as written.
  - Nothing downstream needs statistics at noon: detection at 16:30 and 23:00 reads the next game from the schedule; game tracking stays chained to the update (SUI-12) and the validation table follows it; result messages (TEL-13) go out in the afternoon, outside the default quiet hours; frozen forecasts are taken at tip-off, after the update. When the update lands before 16:30, that run's alert sheets include the previous night's cases; when it lands later, they use the profiles as they stand, and the 23:00 run's sheets include them.
  - The three new settings — cut-off, probe interval, late days before the incident — are parameters of 14 and join the registry (TRV-38, TRV-40; bounds in CL-TRV-16).
- **Why:** at 15:00 the refresh has landed, or lands within the next hour, on 22 days out of 23 measured; the cut-off bounds the wait and keeps the day's results ahead of the evening run. A probe that finds nothing opens no database connection (record 0025), so it cannot record a run of its own.
- **Owner review:** yes — the default hour moves from 12:00 to 15:00, tracked results arrive in the afternoon, a late source is shown as a warning and then an incident, and three settings are added.

## CL-TRV-24 — No Lot 1 operation is blocked by a Lot 2 row

- **Affects:** VUE-06, DSN-27, IMP-29, IMP-33, SEN-05, SEN-33, SUI-17, ALE-27, TEL-17; record 0001; CL-DSN-16, CL-SUI-16, CL-ALE-12, CL-SUI-09 (file 13, 10 and 09 rulings)
- **Problem:** Lot 2 rows refer to Lot 1 rows, events and cases above all, and a Lot 1 operation runs a Lot 2 step only where one is planned. A case can hold a detected event and an imported one; once the detected event has left it, Lot 2 rows could stay on the case and block the later deletion (IMP-33) or replacement at import (IMP-29) of the imported event.
- **Ruling:** no Lot 1 operation is ever blocked by a Lot 2 row. For every Lot 2 reference to a Lot 1 row, one of these holds:
  - a Lot 2 step always runs before the Lot 1 row is deleted, as in a withdrawal (CL-DSN-16);
  - the reference follows the event instead of the case;
  - the reference is deleted or emptied with its target, when nothing a requirement keeps is lost.

  The data model lists every reference with its mechanism. Consequences: an alert sheet's outcome follows its sheet event and reads its case live (CL-ALE-12); a tracked-game result waiting for Telegram goes with its case (CL-SUI-09); a decision about a deleted event stays on its tracked case without naming the event (SUI-17, CL-SUI-10).

- **Why:** record 0001 and VUE-06 make Lot 1 work alone and never depend on Lot 2; a Lot 1 deletion that a Lot 2 row could refuse would make it depend on Lot 2.
- **Owner review:** no

## CL-TRV-25 — Refusals recorded without the database

- **Affects:** TRV-41, TRV-65, TRV-67, TEL-31, CA-TRV-21, CA-TRV-34; CL-TRV-21, CL-TEL-06 (file 11 ruling); records 0002 and 0025
- **Problem:** a refused tick (TRV-65) and a stranger's Telegram update (TEL-31, CL-TRV-21) must be journaled, but neither may open the database, so that a stream of refused calls never wakes it (record 0025); each server instance therefore keeps them in memory and hands them to the next database pass through the Runtime Cache. A serverless instance can be recycled at any moment, a flood of calls would outgrow any buffer, and the journal's categories have none for a refused trigger.
- **Ruling:**
  - An instance records each refused tick and each ignored Telegram update in memory, with its instant and its kind (for an update, the kind of conversation, CL-TRV-21). The request that records an attempt writes the instance's buffer to the Runtime Cache after its response when the instance's last write is a minute old or more, so an isolated attempt is written at once; otherwise the buffer waits for the next such request. The instance keeps its buffer, under the cap below, until a write to the Runtime Cache succeeds.
  - The next database pass journals each attempt as its own entry with its instant and kind — a refused tick in the category `trigger_refused`, an ignored update in `telegram_message` — and empties what it journaled.
  - Beyond 1,000 attempts pending in one instance, the instance keeps only their count by kind, with the first and the last instant, and the pass journals one entry with that count.
  - Accepted limits: an instance recycled before writing loses the attempts it recorded since its last write, at most a minute of them; attempts are also lost when the cache evicts their entry before the next pass, and while the cache is paused for the month over its allowance; beyond 1,000 pending attempts the journal holds a count, not one entry per attempt. No refused call runs a task or opens the database, which is what TRV-65 protects.
  - Without `CRON_SECRET`, or on an invalid configuration, `/api/tick` refuses every call with 401, by the same path as a wrong secret: the refusal is counted, nothing is compared, and no tick is recorded or run; on such a server (`next dev`, the hermetic servers) the run check at the opening of the app starts the passes.
  - As built: `tick` of `src/app/api/tick/route.ts` refuses a call when `isAuthorized` (`src/app/api/tick/bearer.ts`) is false, which it is without `CRON_SECRET` or on an invalid configuration (`readServerEnv()` not ok), before any comparison (`secret !== undefined`), and for any other `Authorization` than `Bearer <CRON_SECRET>`, compared with `timingSafeEqual`; it answers 401 with `WWW-Authenticate: Bearer` and counts the refusal in `after()` through `bumpCounter({ attempt: 'refused_trigger' }, at)` of `@/lib/wake-plan`, without the database. `writePending` of `src/lib/wake-plan/counters.ts` writes the instance's buffer to the Runtime Cache when it holds something and its last write is a minute old or more, puts it back when the write fails, and keeps `MAX_ATTEMPTS` (1,000) attempts one by one, the rest as a count by kind with the first and the last instant; the pass empties the cache with `drainCounters` (`flushCounters` of `src/lib/scheduler/flush.ts`) and journals the attempts with `recordCountedAttempts` of `src/lib/journal/attempts.ts`.
  - As built for a stranger's Telegram update (AT-notify-inbound, #842): `handleInbound` of `src/lib/notifications/inbound.ts` counts an update that the inbound filter does not let through with `bumpCounter({ attempt: conversationOf(chat.type) }, at)` of `@/lib/wake-plan`, without the database (CL-TEL-34).
- **Why:** record 0025 forbids a database connection on these paths; one cache write a minute per busy instance keeps a flood from exhausting the cache's allowance, the cap bounds the cache entry and the journal, and keeping the buffer until a write succeeds loses nothing to a single failed write; an isolated refusal, the usual case, written at once, is lost only when the cache evicts its entry or is paused for the month.
- **Owner review:** yes — a flood of refused calls is journaled as a count beyond 1,000 per instance, the last minute of a burst can be lost when the host recycles the instance, attempts can also be lost when the cache evicts their entry or pauses for the month, and refused triggers get a journal category of their own.

## CL-TRV-26 — A rate paces the calls and never warns

- **Affects:** TRV-03, TRV-04, TRV-05, TRV-06, CA-TRV-02; CL-TRV-12; register row TRV-05; the Telegram and detection-model service sheets
- **Problem:** two limits of the parameter registry are rates, as their units say: `quotas.telegram.messagesPerSecond` ("a rate, no reset") and `quotas.workersAi.requestsPerMinute` ("a rate"). Read literally, TRV-05 gives a warning at 80 % of them and an incident when they are reached; at the Telegram sheet's value of 1 a second every message fills its own second, so the warning and "quota reached" would stay open while the application works normally. Neither sheet says where a rate's period starts.
- **Ruling:**
  - A rate paces the calls: the call that would exceed it is deferred until the rate allows it (TRV-04), and by its own count it never gives the warning of TRV-05 nor opens "quota reached". TRV-05 is read as applying to the quotas with a period, and CA-TRV-02, a daily limit, is unchanged.
  - A service's refusal for a rate still applies TRV-06: it opens "quota reached" with the cause `refused_before_limit`.
  - Workers AI's rate is counted over a rolling minute, since its sheet gives no boundary (CL-TRV-12). Telegram's second is a fixed second, its own 429 answer's `retry_after` covering the boundary.
- **Why:** a rate bounds how fast the application calls, not how much it consumes in a period; a warning or an incident that stays open in normal work would tell the owner nothing, and the deferral alone keeps TRV-04.
- **Owner review:** no

## CL-TRV-27 — A refusal's retry-after and the windows a provider reports

- **Affects:** TRV-03, TRV-06, CA-TRV-03; CL-TRV-12
- **Problem:** some providers report a limit's window and its reset in the headers of their answers, and a refusal for quota (TRV-06) can also carry a retry-after; nothing says which of the two sets the instant until which a limit stays reached when both exist.
- **Ruling:** a refusal's retry-after marks reached, until the instant it gives, only the limits of the service that no header reports; a limit whose window a header reports keeps its header's reset (CL-TRV-12). A refusal without a retry-after marks every limit of the call reached as CL-TRV-12 says, a reported window until its header's reset.
- **Why:** a header names the window it reports, while a retry-after names none, so it can stand only for the limits that nothing else reports.
- **Owner review:** no

## CL-TRV-28 — How quota consumption is counted

- **Affects:** TRV-03, TRV-04, TRV-05, TRV-06, TRV-07, TRV-46, STA-39; CL-TRV-12, CL-IHM-04; CL-DET-04, CL-DET-05 (file 04 rulings); the service sheets; register row TRV-04
- **Problem:** the service sheets give each limit in the provider's own units and terms, and the specs do not say how the application counts them, which incident a deferral opens for each kind of service, nor which calls count.
- **Ruling:**
  - A megabyte is 1,000,000 bytes, for every limit and capacity given in megabytes.
  - An active minute of the database counts as compute for six minutes: the minute itself and the five minutes before the database suspends.
  - A call deferred because a limit is reached by count opens `quota_reached` with the cause `limit_reached` for every service other than the language models, whose stop the classification incident of CL-DET-04 reports: the stats source (STA-39), and the backup storage for a file above its size limit. Such a file is deferred with `availableAt` null, since no instant lets it through.
  - `quota_warning` also opens for the language-model role: CL-DET-04 and CL-DET-05 replace only its `quota_reached`.
  - The link check is not a guarded service: it has no quota parameter. Telegram's probe calls count no message.
  - The press feeds are a guarded service with no quota parameter: every read goes through the guard, which never defers it and, with no declared limit, stores no count, gives no warning and never opens `quota_reached`.
  - `quotas.backupStorage.requestsPerHour` is a reference value, counted in the window the provider reports and never deferring a call by its count; a refusal holds the storage until the reported reset (CL-TRV-27).
  - The usage sentences of the status screen follow the glossary's (§7.4) without "Paris time": the screen states the zone once (CL-IHM-04).
- **Why:** one unit per measure and one rule per kind of service make the counts testable and keep the status screen consistent; the provider's own counting decides where it reports it.
- **Owner review:** no

## CL-TRV-29 — A wrong current password at a password change is a refused attempt

- **Affects:** TRV-41, TRV-60, TRV-61, IHM-07, IHM-09, CA-TRV-20, CA-TRV-31; CL-TRV-15; register rows IHM-09, TRV-60 and TRV-61
- **Problem:** a password change asks for the current password (IHM-09), but TRV-61 limits only the failures of a login. Read literally, a change checks the current password as often as it is asked, with no limit and no journal entry, so whoever holds an open session can guess the password, change it and close the owner's other sessions (TRV-60).
- **Ruling:**
  - A wrong current password at a password change counts as a refused attempt under the limits of TRV-61, with the same failure table (`login_failures`), the same counters and the same lockout as a refused login, the two kinds of failure adding up.
  - A change is refused while logins are locked, without examining either password, as a login is (IHM-07).
  - Each refusal is journaled under the category of a refused login, with two entries of its own, since the login messages would be false of a change: `password_change_refused`, "A password change was refused: the current password was wrong.", and, while logins are locked, `password_change_refused_while_locked`, "A password change was refused while logins are locked, until {lockedUntilAt}.". The failure that reaches the threshold also writes `login_locked` and opens the incident `logins_refused`, as a login failure does.
  - A successful change neither closes that incident nor erases failures: TRV-61 closes it at the first successful login, and a change is not one.
  - `choosePassword`, the forced first choice (TRV-57, TRV-63), has no current password to check and is not concerned.
  - The form shows the refusal of a wrong password, or the lockout and its end, as the login screen does (IHM-07).
- **Why:** a limit on logins alone leaves the password change as an unlimited way to test guesses for whoever finds a session open; one count of failures keeps one limit on guesses, whatever form they come through.
- **Owner review:** no

## CL-TRV-30 — The run check as built

- **Affects:** TRV-26, TRV-27, TRV-28, TRV-30, TRV-31, TRV-33; CL-TRV-07, CL-TRV-08, CL-TRV-23
- **Problem:** CL-TRV-07, CL-TRV-08 and CL-TRV-23 say when an occurrence is missed and what a catch-up run stands for, but leave open how an interrupted, failed or manual run counts, which times judge past occurrences, which occurrences a run that waits holds back, and what a chained catch-up run is chained to; the scheduler (`src/lib/scheduler/`) had to choose.
- **Ruling:** as built:
  1. A run of the statistics update that ends interrupted counts as one with a result for the missed-run check, as one that ends failed does (CL-TRV-23): `isMissed` (`missed.ts`) takes any end by the cut-off plus the margin as a result, `isEndedBy(span, resultDeadline)`, that is `span.end !== null && span.end <= deadline`, whatever the run's result. A day's run that started in time and is cut again and again until the cut-off is therefore never "task not run".
  2. A manual update that started at or after the start time and still runs at the start time plus the margin is not the day's run until it succeeds: `isMissed` (`missed.ts`) reads only the runs with `span.start >= occurrence`, of which `isDaysRun` keeps `span.trigger === 'scheduled' || span.result === 'succeeded'`, so the day is judged missed at the margin when its scheduled run has not started, as it waits behind the manual one (TRV-28); the manual run's success then closes "task not run" (`finishRun`, `runs.ts`, closes it on any success) and stands for the catch-up run (point 4). A manual update that started before the start time is never the day's run, since `isMissed` does not read it: its success closes "task not run" all the same, but does not stand for the catch-up run, since `catchUpMissOf` (`catch-up.ts`) counts a success only when `isAtOrAfter(facts.lastSuccessStartedAt, miss.dueAt)`, and the day's scheduled or catch-up run starts after it (TRV-28).
  3. The scheduler takes a manual run's `succeeded` as "ingests a refresh made after the last game" (CL-TRV-23), since it sees only results (`isDaysRun`), so the update's handler must not end a manual run `succeeded` without such a refresh: a manual run without a refresh ends `source_late`, never `succeeded`. As built for the database pass (SS-games-daily-update, #891): `planDailyUpdate` of `src/lib/games/daily-update.ts` never waits and says in `found` whether the run has such a refresh (`refresh`), none (`no_refresh`) or a day without games (`no_competition_day`). Not in the code on `main`: SS-task-statistics-update (issue #233) builds the handler, which turns that answer into the run's result.
  4. A success of any run that started at or after the last missed occurrence stands for the catch-up run, which then never starts, on-demand runs included (TRV-33 keeps them out of the schedule's counting otherwise): `catchUpMissOf` (`catch-up.ts`) returns null when `isAtOrAfter(facts.lastSuccessStartedAt, miss.dueAt)`, `lastSuccessStartedAt` counting the runs of every trigger (`factsOf`, `missed.ts`), and `runCheck` (`run-check.ts`) closes the incident at once when `spans.some((span) => span.result === 'succeeded' && span.start >= last)`.
  5. The check judges past occurrences with the times and the zone in force when it runs: `checkOf` (`run-check.ts`) reads the parameters and `display.timeZone` at the check, and `occurrencesOf` (`missed.ts`) computes the occurrences since each task's start of check from `localTimesOf(schedule, check.params)` in `check.timeZone`. An occurrence of the old times that no run covered is never journaled, and one of the new times before the change can be; the next run counts from the last scheduled run's occurrence in the zone in force (`timedDue`, `due.ts`).
  6. An occurrence that comes after a run went stale but before a pass finds it is journaled as postponed: `nextRun` (`turn.ts`) resumes the run that the pass closed as interrupted (`closeStaleRuns`, `execute.ts`) through `holdingBack` (`postponement.ts`), which journals the occurrence after the task's last scheduled one once it has come, `postpone` returning early only when `dueAt > context.at || doesStandFor(holder, dueAt)`, with no comparison to the instant the run went stale (CL-TRV-07).
  7. A catch-up run that waits for another run of its task: while it waits, a pass journals only the occurrence after the task's last scheduled run, as for any run that goes first (`holdingBack`); when it starts, `postponeScheduled` (`postponement.ts`) journals its missed occurrence as postponed when `miss !== null && !hasEndedBy(holder, miss.missedAt)`, the task's last run having ended after the miss, unless that run stands for it (`doesStandFor`: `run.trigger === 'scheduled' && dueAt <= epochOf(run.dueAt)`), so after an on-demand run, or a scheduled run due before it. An occurrence journaled as missed can therefore also be journaled as postponed.
  8. A chained catch-up run, or the resumption of its cut run that stands for it, is due at the latest of its missed occurrence and its parent's later successes (`catchUpDueAt`, `catch-up.ts`: `Math.max(last, timed, ...ends)`), but keeps the parent link and the pass that it had: `scheduledDue` (`due.ts`) gives a fresh catch-up run `due(catchUp)`, with no parent, so `startScheduled` (`turn.ts`) records `parentRunId: null` in the current pass (`due.parent?.passId ?? pass.id`), and `resumptionOf` keeps `parentRunId: run.parentRunId` and `passId: run.passId ?? pass.id`. A parent's success that comes before the catch-up run starts gets no run of its own, the catch-up run standing for it (TRV-26).
  - A timed task that never ran is due at its latest occurrence: `timedDue` (`due.ts`) takes `latestOccurrenceAtOrBefore(at, local, timeZone)` when `since.lastScheduledDueAt === null`; the check never judges an occurrence before the task's first run started (`floorsOf`, `run-check.ts`: `greatest(…, min(started_at))`), which that run stands for.
  - A run due now stands for the earlier occurrences of every schedule of its task: `nextOccurrence` (`due.ts`) takes `Math.max(...come)` of the occurrences that have come, whatever their schedules, so a task with a chained and a computed schedule whose two occurrences have both come runs once.
  - A computed schedule whose code throws gives no occurrence until it answers again: `computedDueAt` (`due.ts`) logs the error and returns null in its `catch`, and the pass goes on with the other tasks.
- **Why:** each reading keeps one run per occurrence and one journal entry per missed or postponed occurrence, as CL-TRV-07 and CL-TRV-08 ask, with what the scheduler can see: the runs and their results.
- **Owner review:** no

## CL-TRV-31 — Who journals a failed call to an outside service

- **Affects:** TRV-41, TRV-42, TRV-44, TRV-45; CL-DSN-11
- **Problem:** TRV-41 journals the failures of the outside services, but a call can be retried inside an adapter, deferred, refused for quota or interrupted, and nothing says which of these is a failure, who writes its entry, nor what the entry holds.
- **Ruling:**
  - One entry `service_call_failed` per failed call made by work that the application keeps and tries again, written where the failure is settled; an adapter's own retries inside one call make one call.
  - No entry for a deferral, a refusal for quota (the quota incident is its trace), an interrupted call, an answer that is data or a state (`not_found`, `not_published`, a changed layout), or a missing configuration.
  - When a failure opens an incident, both are written, the failure first.
  - The entry holds the service role and its details (`{ service, operation }` for the statistics source, `{ service, errorCode }` otherwise), never an address, a body or a secret, and no tie to the run or the incident.
  - A call that only answers the owner at once (the installation check, the bot's name on the linking screen, a trial read of a press source) writes none.
  - Accepted limit: when several due units fail on the same outage, each writes its own entry at each round of retries, one identical line per due unit, about three a round in ordinary use, about thirty during the first backfill: `settleOutage` settles one unit at a time and calls `journalFailedCall` of `src/lib/games/outage-journal.ts` for each.
  - As built for the Lot 1 services (F-followups-service-failures, #839):
    - the statistics source: `settleOutage` of `src/lib/games/outage.ts` settles an outage of a due unit in one transaction, calls `journalFailedCall(tx, resource)` of `src/lib/games/outage-journal.ts`, which writes `service_call_failed` with `{ service: 'stats_source', operation }`, then `openIfFailingLongEnough`, so the failure comes before the incident it opens;
    - the backup storage: `callStorage` of `src/lib/backups/storage-calls.ts` writes `service_call_failed` with `{ service: 'backup_storage', errorCode }` in a transaction of its own, after the quota guard recorded the call, only when `recording === undefined && isFailedCall(outcome.error)`, a failed call being `unavailable` or `unauthorized` with the cause `token_rejected`; the installation check passes `recording: 'counted_only'` (`src/lib/backups/storage-check.ts`), which writes none.
  - As built for the Telegram bot (F-followups-service-failures-lot2, #929): `callBot` of `src/lib/notifications/queries.ts` writes `service_call_failed` with `{ service: 'notifications', errorCode }` in a transaction of its own, after the quota guard recorded the call, for a failed call alone (`isFailedCall`: `unreachable`, `timeout`, `unauthorized` or `bot_deactivated`), and returns the failure unchanged; `callBotForOwner` of the same file counts the call and writes none, for the calls that answer the owner at once: the bot's name (`botUsername`), the webhook (`registerWebhook`, `webhookStatus`) and "I tapped Start" (`checkLinkNow`).
  - Not in the code on `main`: CD-collection-run (issue #279) builds it for the press feeds and CD-detection-classify (issue #244) for the language model. The Telegram port still answers `timeout` for an interrupted call too, one never sent or stopped by its caller, so `callBot` journals it as a failed one; F-followups-telegram-interrupted (issue #944) tells the two apart.
- **Why:** the journal tells the owner what failed and when, once per call he could see fail, and the screen that made a call he is watching already answers it.
- **Owner review:** yes — should each failed call of kept work write its own entry, even when a source outage repeats one line per due unit at each retry round? The other choice writes one entry per pass, which needs state in the fetch queue.

## CL-TRV-32 — The purge's journal entry

- **Affects:** TRV-25, TRV-41, TRV-48
- **Problem:** the daily purge deletes several kinds of data past their retention (TRV-48), and nothing says how many entries it writes, nor whether it writes one when it deleted nothing.
- **Ruling:**
  - The daily purge writes one `data_purged` entry per pass, with the sum of what it deleted, and none when it deleted nothing.
  - The run's own entry says that the purge ran.
  - As built: `purge` of `src/lib/tasks/purge.ts` carries the rows deleted from step to step in its cursor (`{ step, deleted }`) and, after the last of its `STEPS`, records one `data_purged` entry with the run's `taskRunId` and `params: { count: deleted }`, only when `deleted > 0`.
- **Why:** one line a day says what the purge did, and the run's entry already says that it ran.
- **Owner review:** yes — should the purge write one summed entry per pass, and none when it deleted nothing? The other choice writes one entry per kind of data, or one even when nothing was deleted.

## CL-TRV-33 — The status page in Lot 1

- **Affects:** TRV-46, IHM-70
- **Problem:** TRV-46 shows the state of each service on the status screen, and the language model, the press feeds and the notifications are Lot 2 services that a Lot 1 installation does not use.
- **Ruling:**
  - The services section shows only the services that the active lot uses: the language model, the press feeds and the notifications appear with Lot 2.
  - Not in the code on `main`: SX-status-page (issue #236) builds it.
- **Why:** a service the installation does not use has no state to show, and a line about it would say "not configured" every day.
- **Owner review:** yes — should the status page leave out the services that the active lot does not use?

## CL-TRV-34 — A task not wired yet, a failing cache and the run check

- **Affects:** TRV-25, TRV-26, TRV-31, TRV-65; CL-TRV-25, CL-TRV-30; record 0025
- **Problem:** the registry lists twelve tasks while their handlers arrive one task at a time, the tick depends on the Runtime Cache, and the run check at the opening of the app runs inside the screens' layout; nothing says what a task without its handler does, what a tick does when the cache fails, nor how the run check keeps out of the screen.
- **Ruling:** as built:
  1. A task whose production handler is still the shared placeholder is not active: it has no run, no journal entry and no "task not run", `requestRun` of `src/lib/scheduler/request.ts` answers `inactive_task` for it, and a chain passes over it. `taskOf` of `src/lib/tasks/registry.ts` leaves out a task whose `run` is `notYetImplemented` (`src/lib/tasks/not-yet-implemented.ts`) or that needs a due instant (`hasDueInstant`) and has no `nextDueAt` (`schedulesOf` answers `null`); the placeholder itself ends a run `failed`, never as a success that did nothing; `registry(lot?, handlers?)` takes the handler table (`HandlerTable`), `PRODUCTION_HANDLERS` by default.
  2. A cache failure never drops a tick: when the tick's records cannot be read (`recordTick` not ok), the tick goes on as not a duplicate with a `warn` log line (`continueTick` of `src/app/api/tick/tick.ts`), and the decision's own fallback limits a failing cache to one database pass an hour per instance (`decide` of `src/lib/scheduler/decide.ts`: idle when `isCacheFailing` and `isWithinHour(instance.lastPassAt, at)`).
  3. The run check at the opening of the app is a component of its own (`RunCheckAtOpening` of `src/app/(app)/run-check-at-opening.tsx`) under `<Suspense>` with no fallback in the `(app)` layout, rendering nothing; it checks the session first (`requireSession`), starts `runCheckAtOpening` only for an open session, after the answer, and a failure is a log line that never breaks the screen.
- **Why:** a task that cannot run yet must not raise "task not run" every day nor pass for a success; a cache outage must not stop the passes, nor open the database at every tick; and a check that the owner never sees must never cost him a screen.
- **Owner review:** no

## CL-TRV-35 — The work an action records starts after the commit

- **Affects:** TRV-28, TRV-30, TRV-33; CL-SEN-16
- **Problem:** an operation records work for a scheduled task, such as a recalculation job, in the transaction of its change, and an on-demand run can start that work at once, but nothing says who requests the run, nor when.
- **Ruling:**
  - An action requests the recorded work of its operation once the operation's transaction has committed: after a successful operation, and before its `redirect()`, it awaits `requestRun(db, registry(), '<task key>')` and ignores the answer. No operation of `src/lib` requests a run itself.
  - As built (F-followups-run-after-commit, #895): `deleteHistoricalEvent` of `src/app/(app)/events/[eventId]/historical-block-actions.ts` writes the line, with the key `recalculation`, after the transaction of `deleteHistorical` and only when it succeeded (`result.ok`); `save` of `edit/historical-edit-block-save.ts` beside it does the same after `correctHistorical`, when the correction changed something (`result.value.changed.length > 0`).
  - `withdrawEvent` of `@/lib/withdrawal` is an operation and calls no `requestRun`.
  - The Telegram webhook route requests no run, its work running inside `after()` (CL-TEL-34).
  - Not in the code on `main`: SX-withdraw-screen (issue #237) builds the action that writes the line after `withdrawEvent`, and SX-status-page (issue #236) the status screen's "Run now", which calls `requestRun` itself.
- **Why:** work requested before the commit could start on rows that the transaction never wrote.
- **Owner review:** no

## Ruled elsewhere

- **The start of a game's day and the waiting rule in 07's terms** — owned by 07 (STA-31, STA-32, STA-36, STA-37): ruled by CL-STA-14 (a game whose time is to be determined is deemed to start at 00:00 US Eastern time on its date, the start of its day under CL-TRV-03) and CL-STA-10 (the wait, the cut-off ending "source late" and the late-source incident of CL-TRV-23, applied as written).
- **Two combined stats sources** — owned by 07 (STA-03; record 0012): ruled by CL-STA-23 (one source per season, chosen in the service sheet), with CL-JOU-21 (one mapping per source); the replacement itself is CL-TRV-14's.
- **Already settled consistently by the rulings on Lot 2:** zone naming and the US-date recall (CL-IHM-04, CL-IHM-07, CL-TEL-03), hiding incidents (CL-IHM-20), the register mark of calculation parameters (CL-IHM-12), server-held drafts kept out of backups (CL-IHM-10), no reply to strangers (CL-TEL-06), and the scheduled origin of a catch-up run (CL-COL-07).

## Passed to the glossary

- Task names (TRV-26), incident names — "task not run", "backup failed", "Stats source unavailable" with its cause "not refreshed since …" — and the journal levels.
- The English form of the TRV-42 example.
- Date and time patterns, zone labels ("Paris time"), the phrasing of the US-date recall.
- Run results "succeeded", "failed", "interrupted", "source late"; "on demand"; "an event was withdrawn"; "an item that no longer exists"; "a deleted player".
- The status-screen lines of CL-TRV-23 and the restore summary's warnings (CL-TRV-06).
- The two journal entries of a refused password change (CL-TRV-29).
