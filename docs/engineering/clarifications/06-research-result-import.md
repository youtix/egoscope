# Clarifications — 06 Research result import

Rulings on the unclear points of the French spec `docs/06-import-des-resultats-de-recherche.md`.
The decision records (`docs/adr/`, `docs/engineering/spec-deviations.md`) and these rulings override the spec text where they say so; the French spec is authoritative everywhere else.

## CL-IMP-01 — Acceptance-criterion IDs

- **Affects:** the 29 acceptance criteria of 06
- **Problem:** the criteria are numbered 1 to 29 with requirement IDs, but carry no `CA-` ID.
- **Ruling:** As decided (the planning ruling that CL-VUE-01 records): `CA-IMP-01` to `CA-IMP-29` in document order; `CA-IMP-nn` is the criterion numbered nn, cited `06 AC-nn` in the deviations register. Each test names its `CA-IMP` ID and the requirement IDs printed in the criterion.
- **Why:** one citation scheme for every spec file.
- **Owner review:** no

## CL-IMP-02 — Error messages: English, location, problem, fix

- **Affects:** IMP-20, IMP-04 to IMP-17, IMP-31, IHM-29, DSN-18, CA-IMP-06, CA-IMP-07, CA-IMP-08
- **Problem:** IMP-20 requires plain French and a location by position, type and date, while one of its own examples (« 7e événement : … ») omits the type and the date.
- **Ruling:**
  - Every import message is plain English (ADR 0010), in three parts: location, what is wrong, how to fix it.
  - Location is "the whole result", or the event by its position, its type as read and its date as read. The position is its 1-based place in the events list as pasted, every element counted, refused and ignored ones included. A missing or unreadable type or date is shown with the glossary's placeholder. A source adds its own 1-based position in the event's sources; a lead or a limitation is located by its position in its list.
  - A warning that concerns one source carries that source's 1-based position, whatever its kind: `source_dropped` and `source_outlet_or_title_missing` always, `possible_citation_marker` when it is raised on a source's outlet or title, and `non_standard_date` and `time_ignored` when they are raised on a source's date; the same kinds raised on a field of the event itself carry none. One warning is kept per kind and field of the event, and per kind, field and source. `event_import_warnings.related_position` stores the position. The reader follows this ruling (#484). Only the row check `event_import_warnings_source_position_check` (`src/lib/db/schema/events-children.ts`) keeps its older form, which refuses a position on any kind but `source_dropped` and `source_outlet_or_title_missing`, until the import save task (BI-imports-save), which stores the warnings, changes it with its migration.
  - Messages quote dates, identifiers and links as read, never a description or another free text; a length problem gives the length and the maximum instead.
  - The import trace keeps an ignored or refused event's type as read and date as read, and the slugs of a declared type not requested, only when the trimmed value has the slug shape of an event type's identifier (at most 50 characters) or a date shape of the format, tolerated variants included (CL-IMP-08); otherwise it stores none, which is shown with the glossary's placeholder, as an unreadable type or date is, since DSN-18 forbids a private person's data in any field.
  - The requirement wins over the example: the « 7e événement » message also gives the type and the date. The glossary renders the French examples in this structure.
- **Why:** IMP-20 asks for the position (« rang »), type and date; not quoting free texts keeps messages short and sensitive wording out of them.
- **Owner review:** no

## CL-IMP-03 — Statistics and score heuristic in English

- **Affects:** IMP-13, register row IMP-13
- **Problem:** the heuristic looks for numbers followed by « points », « rebonds » or « passes », French words that English descriptions do not use.
- **Ruling:** A description, or an unverified note (`unverified_note`, the spec's `non_verifie`, stored like it), gets the warning "may contain statistics or a score" when, ignoring case, it contains:
  1. a number written in digits (decimals allowed), followed after an optional space or hyphen by one of: point, points, pt, pts, rebound, rebounds, reb, rebs, assist, assists, ast, steal, steals, stl, block, blocks, blk, turnover, turnovers, tov, minute, minutes, min, field goal, field goals, free throw, free throws, three-pointer, three-pointers, pointer, pointers, threes;
  2. the word double-double or triple-double;
  3. a score: two numbers of two or three digits joined by a hyphen or a dash, such as 102-98 or 99–101 (a season such as 2023-24 does not match). The month and day of a numeric date are not a score: a pair is not one when a number of exactly four digits and a hyphen or dash come just before it (2021-12-03), or a hyphen or dash and a number of exactly four digits just after it (12-03-2021). A season written with two-digit years (the 23-24 season) is still flagged, since nothing tells it from a score. A time of day is not a score either: a pair is not one when a digit and a colon come just before its first number, or a colon and a digit just after its second (`2021-12-03T20:00-05:00`, `19:30-21:30`); as built, such a text still gets the warning, and the code follows in the second exchange follow-up.
  - The warning never refuses (IMP-13); the event becomes "added with warning". The word list lives in one constant, covered by tests.
- **Why:** ADR 0010 makes heuristics follow the language of the text; the list renders the spec's examples and the score half of its rule.
- **Owner review:** no

## CL-IMP-04 — Template of the correction message for the research AI

- **Affects:** IMP-21, IMP-35, IHM-43, CA-IMP-24, register row IMP-21
- **Problem:** IMP-21 lists the message's contents but gives no template, and the message must now be English.
- **Ruling:** The message is composed only when the result is refused, cut, or holds refused events, from this fixed structure (the reference wording below may be adjusted by the glossary, never its content or order):
  1. Title: "Correction request for an Egoscope backtest result".
  2. "Request reference: {reference}. Format version: 1.0."
  3. "The result you returned cannot be imported as it is. Correct the problems listed below and send back the complete corrected result: one JSON object in one piece, with no text before or after it, no code fence and no citation marker. Keep the other events unchanged. Invent nothing: a fact you cannot support with a dated public press article published before the next NBA game the player played goes in the unverified leads, never in the events."
  4. For a cut result: "Your answer stopped before the end of the JSON object{, during event {position}}. Send the whole result again. If it does not fit in one answer, process the period in chronological order, stop at the end of a complete season and set the end of the covered period to the last day you actually covered; the rest will be requested separately."
  5. "Problems to correct:", then one numbered line per problem: whole-result problems first, then refused events by position, then, within an event, by field in the order of the format. Each line gives the location of CL-IMP-02, the field (its format 1.0 key), what is wrong and the expected correction, from a fixed table with one expected-correction text per refusal reason (IMP-11 to IMP-14).
  - The message lists only the reader's blocking errors and the event refusals. Warnings and ignored events are never listed: they are not defects the AI is asked to fix; nor are the import's own refusals (another request, player not found, text too large), which the AI cannot correct in its answer. The message quotes no description or other free text (CL-IMP-02). It is English, carries the English keys of format 1.0 and is never stored (« Ce qui n'est pas conservé »).
- **Why:** gives every content item of IMP-21 a fixed place, so that the message is testable and identical across builds.
- **Owner review:** no

## CL-IMP-05 — Quotation marks and apostrophes

- **Affects:** IMP-13, IMP-15, DSN-10, DSN-21, DSN-24, CA-IMP-24; CL-DSN-03 (file 13 ruling)
- **Problem:** IMP-13 refuses a description containing "straight or typographic quotation marks", but English and French text is full of apostrophes, and the typographic apostrophe is the same character as the right single quotation mark.
- **Ruling:**
  - The check is the one file 13 defines (CL-DSN-03), applied as it is: a text fails when it contains one of the quotation-mark characters CL-DSN-03 lists, and only then; an apostrophe, straight or typographic, always passes ("player's", "players' union", "l'équipe"), and no single-quoted span is looked for.
  - A description that fails is refused (IMP-13), and the message names the character found.
  - An unverified note or a limitation that fails is ignored with a warning, like a too-long one (IMP-15), because both are stored and DSN-10 subjects them to the same wording rules. Context details and leads are not checked, since they are never stored; titles never are (DSN-08).
- **Why:** one check for every stored text, whoever writes it; file 13 owns the wording rules.
- **Owner review:** no

## CL-IMP-06 — Research-AI output quirks: what the import strips, refuses and flags

- **Affects:** IMP-04, IMP-05, IMP-06, IMP-09, IMP-12, IMP-15, IMP-16, IMP-19, BKT-25, BKT-26, register rows IMP-04 and IMP-05, ADR 0013
- **Problem:** the owner decided that the import is tested against the usual output quirks of research AIs (ADR 0013), but the spec says only that the import ignores surrounding text, code fences and invisible characters and corrects nothing else.
- **Ruling:** The import handles each quirk as below and nothing else; each row has a fixture in the import's tests (ADR 0013).

  | Quirk                                                                                                            | What the import does                                                                                                                                                                                                                                                                                                                                                |
  | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Introduction, report, conclusion or source list around the JSON                                                  | Stripped (IMP-04).                                                                                                                                                                                                                                                                                                                                                  |
  | Code-fence lines (three or more backticks or tildes, with or without a language tag)                             | The fence and its language tag, which runs up to the first white space or opening brace (`json-ld`, `c++`), are stripped; the rest of the line is kept.                                                                                                                                                                                                             |
  | Invisible characters U+FEFF, U+200B, U+200C, U+200D, U+2060, anywhere in the text                                | Stripped.                                                                                                                                                                                                                                                                                                                                                           |
  | No-break spaces and other Unicode spaces between JSON tokens                                                     | Read as whitespace.                                                                                                                                                                                                                                                                                                                                                 |
  | The same JSON object twice (in a report and again at the end)                                                    | Copies equal value for value count as one.                                                                                                                                                                                                                                                                                                                          |
  | Several different objects with format `egoscope-backtest`                                                        | Refused: paste only one (IMP-04).                                                                                                                                                                                                                                                                                                                                   |
  | A citation marker between JSON tokens, such as `"…" [3],`                                                        | Not stripped: syntax error with its approximate location, whole result refused, correction message (ADR 0013).                                                                                                                                                                                                                                                      |
  | Curly quotes as string delimiters, trailing commas, comments                                                     | Not repaired: syntax error, as above.                                                                                                                                                                                                                                                                                                                               |
  | A citation marker inside a text value                                                                            | Not stripped; flagged (CL-IMP-07).                                                                                                                                                                                                                                                                                                                                  |
  | Answer cut in the middle of an event or of a string                                                              | Recovered under IMP-05 when it allows (CL-IMP-18); otherwise refused with the cut message and the correction message.                                                                                                                                                                                                                                               |
  | `null` or an empty string for an optional field                                                                  | Treated as absent, without a warning.                                                                                                                                                                                                                                                                                                                               |
  | `null` or an empty string for a required field                                                                   | Treated as missing, as is a value that is not a text in a text field: that field's own rule applies (refusal, or default value with a warning).                                                                                                                                                                                                                     |
  | Enumerated values or identifiers in another case, with accents or surrounding spaces                             | Accepted (CL-IMP-22).                                                                                                                                                                                                                                                                                                                                               |
  | `format_version` written `1`, or as the number 1 or 1.0                                                          | Read as version 1.0, with a warning; a number other than 1 is an unknown version (IMP-06).                                                                                                                                                                                                                                                                          |
  | `format` or `format_version` missing, structure recognized                                                       | Warning, version 1.0 assumed (IMP-06). The structure is recognized when the object has the keys of the covered types, the covered period and the events, whatever their values. A result that names `egoscope-backtest` with no version reads as 1.0 with the warning, its structure recognized or not; a `format` present but not a text counts as another format. |
  | Date written with `Z`, seconds, a compact offset or a space instead of `T`; date-time without offset; time 00:00 | CL-IMP-08.                                                                                                                                                                                                                                                                                                                                                          |
  | Keys renamed by the AI (camel case, French keys)                                                                 | Unknown fields, ignored and never saved (IMP-16); the rules of the missing required fields apply.                                                                                                                                                                                                                                                                   |

  Beside the table:

  - The error of the JSON isolation names the formats of Egoscope that the objects of the text name, whether they can be read or not, and the exploration import reads them from that error; an object whose JSON breaks at or before its `format` member names no format, an accepted limit. A text whose objects name the exploration format and not the research result's, cut, broken or pasted twice, is refused as not a backtest result (`not_a_backtest_result`) before any recovery (CL-IMP-18).
  - A covered-type element that is not a text is left out. One warning, `lists_missing`, covers a missing list of unverified leads, a missing list of limitations, or both.

- **Why:** each row either applies a rule the spec already states or settles an unambiguous form; nothing that would change meaning is repaired.
- **Owner review:** no

## CL-IMP-07 — Citation markers inside text values

- **Affects:** IMP-04, IMP-19, IMP-14, register row IMP-04, ADR 0013 open point
- **Problem:** a marker left inside a description, a title or another text value passes every check of the spec and would be stored.
- **Ruling:**
  - A text value contains a citation marker when it matches one of: a bracketed number list (`[1]`, `[2, 5]`, `[3–4]`); a footnote call `[^…]`; a bracketed token starting with `cite` (`[cite_start]`, `[cite: 1]`); any text between `【` and `】`; a superscript digit (U+00B9, U+00B2, U+00B3, U+2070, U+2074 to U+2079); a dagger `†` or `‡`; a private-use character (U+E000 to U+F8FF); a Markdown link `[text](http…)`. In every bracketed form — footnote call, cite token, lenticular span, Markdown link text — the text between the brackets holds no opening bracket of the same kind: the innermost pair is the marker, so `[^a[^b]` is flagged through `[^b]` and `[^a[b]` holds no footnote call. The patterns live in one constant, each with a fixture.
  - In a description, an unverified note, an outlet name or an article title: the value is stored as written, never rewritten, and the event gets the warning "possible citation marker in {field}", so its outcome is "added with warning" if nothing else refuses it (IMP-19). The owner can correct it (IMP-32).
  - In a limitation: kept as written, with a whole-result warning.
  - In a link: the link fails the complete-address check (IMP-14, CL-IMP-15) because of the space or brackets, and the source is dropped with a warning.
  - Context details and leads are not checked, since they are never stored.
- **Why:** ADR 0013's recommended handling: a visible warning, never a silent rewrite.
- **Owner review:** no

## CL-IMP-08 — Date values: accepted variants and cautious readings

- **Affects:** IMP-09 (`periode_couverte`), IMP-12, IMP-14, IMP-18, « Données manipulées » of 05 (dates), CL-BKT-16
- **Problem:** the format admits only `YYYY-MM-DD` and `YYYY-MM-DDTHH:MM±HH:MM` and IMP-12 refuses everything else, while research AIs often write `Z`, seconds, or a time without offset, or turn a date into a midnight time.
- **Ruling:**
  - Accepted as written: `YYYY-MM-DD`; `YYYY-MM-DDTHH:MM±HH:MM`.
  - Accepted with a warning "date written in a non-standard form", meaning unchanged: the offset `Z` (+00:00); an offset without colon (`±HHMM`) or with hours only (`±HH`); seconds and fractional seconds, kept in the instant; a space instead of `T`; lowercase `t` or `z`.
  - Read as a date only, its date part as written, with a warning "time ignored": a date-time without any offset; a date-time whose time is exactly 00:00 (seconds zero), whatever its offset.
  - Anything else — other field orders, month names, missing parts, impossible dates such as 2021-02-30 — keeps the spec's outcome: the event is refused for a public date (IMP-12), the source is dropped for a publication date (IMP-14), the whole result is refused for the covered period (IMP-09).
  - A covered-period bound written with a time keeps its date part as written, with a whole-result warning.
- **Why:** `Z`, seconds and compact offsets are unambiguous, so accepting them keeps measurements exact and spares a correction round. A time without offset, or a midnight that stands for "no time", would make a fact look earlier than it was; reading them as dates applies the cautious date rules (SEN-01, IMP-18, TRV-73).
- **Owner review:** yes — the import accepts date forms the spec refuses, and treats any midnight time from the AI as "time unknown", which can move a case to a later game.

## CL-IMP-09 — Calendar date of a value; periods tested per type

- **Affects:** IMP-05, IMP-10, IMP-12, IMP-19, IMP-29, IMP-32
- **Problem:** the import tests dates against periods without saying which calendar date a date-time has, and IMP-12's "requested period" does not say whether it is the request's overall period or the event type's own period.
- **Ruling:**
  - The calendar date of an imported value is its date part as written; for a date-time, that is its local date in its own offset. Public dates and source dates are stored as that calendar date plus, when timed, the absolute instant and the original offset (TRV-68, as ruled in planning: an instant is stored absolute, with its original offset).
  - Every "inside a period" test of the import (requested, declared, retained coverage, replacement, career up to today) compares calendar dates, bounds included.
  - IMP-12's requested period is that of the event's own type: an event of type A dated outside A's requested period is ignored, even inside another requested type's period.
  - "Before the player's first NBA game" means a calendar date earlier than the US date of that game (STA-47); an event dated on that day is kept. That bound does not depend on the type: an event whose type is missing or unknown, with a public date before the first NBA game, or before the declared start when that game's date is unknown (IMP-12), is ignored as `before_first_nba_game`, not refused, since correcting its type would not bring it into the request (IMP-19); the requested period, which depends on the type, is not compared for it.
- **Why:** the AI dates facts by calendar day. The type blocks of the prompt give each type its own period and rule 2.10 tells the AI to ignore facts outside it; a fact found outside its type's systematic search would favor the striking stories D-32 warns about, and it would not match the coverage.
- **Owner review:** yes — an event of a requested type found outside that type's requested period is ignored, even when it lies inside the request's overall period.

## CL-IMP-10 — "Published after the import day"

- **Affects:** IMP-14, IMP-32, TRV-72
- **Problem:** IMP-14 drops a source published "after the import day" without saying in which time zone the day is taken.
- **Ruling:** A source date is in the future, and the source is dropped with a warning, when it is a date-time later than the import's instant, or a date later than the date of the import's instant in the zone UTC+14, the latest calendar date anywhere at that instant. For a manual correction (IMP-32), the correction's instant replaces the import's.
- **Why:** drops only dates that cannot have happened yet in any zone.
- **Owner review:** no

## CL-IMP-11 — A source more than one day before the public date

- **Affects:** IMP-14, H-IMP-02, CA-IMP-08
- **Problem:** the one-day tolerance has no rule for values with and without a time.
- **Ruling:** The import takes the smallest lead the two values allow. When both have a time, it is the difference between instants. Otherwise it is counted in calendar days, a timed value standing for every calendar date it has in a zone from UTC−12 to UTC+14, as in CL-IMP-12. The event is refused when that smallest lead exceeds the parameter: more than 24 hours between two instants, more than 1 calendar day otherwise. `CA-IMP-08` (five days) and the « 9e événement » example (three days) are refusals; a date-only source dated the day before a date-only public date is accepted.
- **Why:** "for absorbing time-zone offsets" (H-IMP-02) is honored by taking the smallest possible lead.
- **Owner review:** no

## CL-IMP-12 — Distance between public dates for a correspondence

- **Affects:** IMP-25, IMP-26, DET-58, TRV-73, CA-IMP-13, CA-IMP-26
- **Problem:** "the smallest distance the possible time zones allow" does not define the possible zones, nor how two dates without time compare.
- **Ruling:**
  - Both values with a time: the distance is the difference between instants; the two are within the window when it is at most 2 days (48 hours, the IMP-25 parameter).
  - Otherwise the comparison is in calendar days. A date-only value is its date. A timed value — a historical date-time, or a detected event's reference date, which is always an instant (DET-30) — stands for every calendar date it has in some zone from UTC−12 to UTC+14: two or three consecutive dates. The distance is 0 when the sets share a date, else the number of days between their nearest dates; within the window when at most 2.
  - Hence two date-only public dates are within the window when at most 2 calendar days apart (`CA-IMP-13`: 14 and 15 January), and `CA-IMP-26` holds (a reference date on 1 March and a public date of 2 March).
  - The 2 days are the correspondence window of CL-IMP-34.
  - When an event has several correspondences, the one with the lowest identifier is taken.
  - As built (pull request #773): `findDuplicates` of `src/lib/imports/duplicates.ts` compares each result event with the saved ones through `classify` of `@/lib/stats-engine` (`src/lib/stats-engine/correspondence/match.ts`), whose `isWithinWindow` takes two instants as within the window when `Math.abs(date.at - other.at) <= windowDays * MS_PER_DAY`, and otherwise compares the nearest of the days that each date stands for (`daySpan`: the date itself, or the dates of the instant from UTC−12 to UTC+14); a correspondence names the first saved event in ascending identifier for which `classify` gives `duplicate` (`savedDuplicatesOf`, over `eventsOfPlayer`).
- **Why:** where a time is missing, every zone is allowed for the timed side, so no correspondence is missed. Spreading a date-only day over 50 hours of absolute time on both sides would stretch the 2-day window to 4 calendar days and, since a duplicate is not added by default (IMP-26), silently drop distinct facts (H-01).
- **Owner review:** yes — this fixes how wide "2 days apart" is in practice; a wider reading would merge more distinct facts by default.

## CL-IMP-13 — A shared link between events of different types

- **Affects:** IMP-17, IMP-25, IMP-26, TAX-06
- **Problem:** IMP-25 makes two events correspond when they cite a same link, whatever their types, so one article reporting two facts (allowed by TAX-06) would lose one of them by default.
- **Ruling:** A correspondence, handled as a duplicate (IMP-26, IMP-27), needs the same type: same type with public dates within the window, or same type with a common link. Two events of different types that share a link or have public dates within the window are a possible duplicate when one of them is already saved (the owner decides, saving waits), and are both added, with IMP-17's same-link warning, when both come from the result being imported.

  Inside one result (IMP-26), each event is compared with the events kept before it, a kept event by its own links and by those of the events already found to be its duplicates, whose sources join it: duplicates chain through the links of duplicates, never through date windows, so an event close in date to a duplicate alone, with no common link, is kept. The date window compares instants with instants; otherwise a timed value stands for its calendar dates from UTC−12 to UTC+14 (CL-IMP-12).

- **Why:** TAX-06 lets one article report two distinct facts; the owner still sees every close pair.
- **Owner review:** yes — two events of different types citing the same article are no longer merged automatically; the owner is asked instead.

## CL-IMP-14 — Comparing links; the cleaning of COL-28 is built in lot 1

- **Affects:** IMP-25, COL-28
- **Problem:** IMP-25 (lot 1) compares links after the tracking-element cleaning of COL-28, a lot-2 requirement.
- **Ruling:** The link cleaning of COL-28 is built in lot 1, in one shared module that lot 2's collection reuses; the list of tracking elements belongs to file 03. Two links are equal when they are identical after that cleaning, with scheme and host in lowercase, the default port of the link's own scheme (80 for http, 443 for https) and the fragment removed, so `https://host:80/` keeps its port; the cleaning also drops the empty parameters and a `?` left with no parameter, a bare `?` included (CL-COL-23); the path and the remaining query are compared exactly, as CL-COL-18 compares feed addresses. Nothing else is normalized: `http` and `https` differ, a `www.` prefix makes a different host, a trailing slash makes a different path.
- **Why:** lot 1 needs the comparison; one module and one normalization avoid two cleaning rules.
- **Owner review:** no

## CL-IMP-15 — What a "home page" is

- **Affects:** IMP-14, CA-IMP-07
- **Problem:** IMP-14 drops a link that designates a home page, without an operational definition.
- **Ruling:** After the CL-IMP-14 cleaning, a link is a home page when its path is empty, `/`, `/index.html`, `/index.htm` or `/index.php` (any case) and it has no query. Any other path, or any query (such as `/?p=1234`), passes. Search pages and section pages are not detected. The rest of IMP-14's address check is unchanged: it starts with `https://` or `http://`, has a domain name and no space.
- **Why:** a definition that never drops a real article address.
- **Owner review:** no

## CL-IMP-16 — Order of sources, and which ones are "the oldest"

- **Affects:** IMP-14, IMP-26, format `sources` of 05
- **Problem:** "keep the oldest" sources has no rule for sources with and without a time on the same day.
- **Ruling:** Sources are ordered by calendar date (CL-IMP-09); on the same date, a source with a time comes before one without, and timed sources come by instant; full ties keep the list order. Keeping the oldest — beyond the maximum number of sources (IMP-14), or when sources are added to an existing event (IMP-26) — keeps the first ones in that order.
- **Why:** a timed source on a game day carries more information for precedence (IMP-18) than an undated one.
- **Owner review:** no

## CL-IMP-17 — Precedence over the game with mixed precision

- **Affects:** IMP-18, IMP-26, IMP-32, SEN-44, CA-IMP-09, CA-IMP-10, CA-IMP-29
- **Problem:** IMP-18 compares "the oldest source" with the game, while a source dated the game day without a time cannot be ordered against a timed one, and the day of a date-only source has no time zone.
- **Ruling:**
  - Inputs: the event's sources, and the measured game G of SEN-01 to SEN-03 before any shift (CL-SEN-05), with its scheduled start K and its US date U (TRV-72).
  - A source precedes G when it has a time and its instant is before K, or when it is date-only and its date is before U. It is "same-day undated" when it is date-only and its date is U.
  - Classification uses every source, in this order: « établie » if at least one source precedes G; otherwise « incertaine » if at least one is same-day undated; otherwise « non établie ».
  - The result is computable as soon as a source precedes the first official game of the player's teams after the reference instant (it then precedes G, whatever G turns out to be), or once G is known. Until then the event is « à vérifier ».
  - It is recomputed whenever the sources, the public date, the schedule or the player's participation in a game changes.
  - The first official game of the player's teams after an instant, which keeps a game he did not play, is the first entry of `gameLog`; it is not the expected game shown (CL-DET-30), and gets no export of its own.
  - As built: `gameLog` of `games` (`src/lib/games/queries.ts`) gives that game as its first entry, which the event page reads for a calendar-derived event's game (`derivedGame`, `src/app/(app)/events/[eventId]/queries.ts`). In the attachment walk, `withPrecedence` (`src/lib/stats-engine/measured-game/attachment.ts`) passes its first candidate, the same game, to `classifyPrecedence` only while the walk reaches no game he played (`measuredGame === undefined`); when it reaches one, it classifies with `precedenceOver` against that measured game, and an uncertain result shifts the reference instant to the end of that game's US date in Pacific time and walks again from there, never classifying again.
  - The precedence of an event of the evaluation, read with CL-SEN-05, is:
    - `null` when its attachment has none (calendar-derived and detected events);
    - `to_verify` when a rule before the walk decides its case (CL-SEN-05 steps 2 to 5: season not covered, mapping not established, season not read), since the case did not use the attachment and its game dates are not known;
    - otherwise the attachment's precedence, the class its case was decided with (`uncertain` after its one shift included, `to_verify` while the walk reaches no game and no source precedes the first game).
  - Not in the code on `main`: SS-sensitivity-event-precedence (issue #905) writes it at a recalculation. Today a recalculation never rewrites a stored precedence, an import's `to_verify` included: `playerUnit` of `src/lib/sensitivity/job-units.ts` passes the empty map `NO_PRECEDENCES`, and `recordCaseLinks` of `src/lib/events/links.ts` writes `precedence` only when a link gives one (`precedence !== undefined`).
- **Why:** follows IMP-18's three rules with one test per source; comparing a date-only source with the game's US date is how IMP-18's "game day" reads under TRV-72, and the shortcut only spares the owner a « à vérifier » that can only end « établie ».
- **Owner review:** yes — should an event whose case a rule before the walk decides show "to verify" rather than the class of an attachment its case did not use?

## CL-IMP-18 — Recovering a cut result

- **Affects:** IMP-05, IMP-12, IMP-21, IMP-22, BKT-06, CA-IMP-04; CL-IMP-04
- **Problem:** IMP-05 does not say what "complete" means for a cut text nor how the owner accepts the recovery it offers, and the last recovered event falls outside the covered period that the recovery itself shortens.
- **Ruling:**
  - A result is cut when the isolated text ends inside the JSON object (an unclosed string, array or object).
  - A cut inside the events list: recovery is offered when the text holds complete values of the request reference, the player, the covered types and the covered period, at least one complete event, and the complete events are sorted (CL-IMP-19). A complete event is an element of the events list closed before the cut; the event being written at the cut is dropped whole. Recovered events go through every check.
  - A cut after the closed events list loses no event: the recovery keeps every member written in full, wherever it is written, and leaves the covered period as written. It is offered as soon as those four header values are complete, with no event, unsorted events (which get the warning of CL-IMP-19) or undated events alike. `lostLists` names the lists not written in full, and `eventsListComplete` tells this case from a cut inside the events list; the reader gives no missing-list warning for a list in `lostLists`.
  - Complete header values that are invalid, an invalid covered period included, pass through as written for the reader to refuse: a declared covered period whose end is missing, is no date the reader reads, or is before a start that it reads stays as written, its retained coverage not marked empty. A number that ends the text is dropped, since it may be cut short.
  - The recovery needs no separate choice. The preview of a recoverable cut result opens with a recovery notice at its top — the number of events recovered, the covered period as shortened or as written, the lists lost — and offers the correction message for a cut answer (CL-IMP-04, item 4) as the other way forward. The save button's label names the recovery, so that saving is the acceptance.
  - After a cut inside the events list, the covered period ends on the day before the calendar date of the last recovered event that has a readable `YYYY-MM-DD` date part, unless the declared end is no later than that day: it then stays as written, so the recovery never moves the end later. An event without a readable date part takes no part in the order test, and with no dated event there is no recovery. If that end is before the period's start, the retained coverage is empty, the recovered events can still be saved, and the gaps cover the whole requested period.
  - Leads and limitations not written in full are lost (IMP-05): after a cut inside the events list, every one but those written in full before the events list.
  - Recovered events dated on the last recovered date fall outside the shortened period and carry IMP-12's "outside the declared period" warning, as written: that day is searched again by the supplement, which recognizes them as duplicates.
  - The import trace records the recovery and the number of events recovered.
- **Why:** the shortened period must end where the cut list is still complete; that day's other events may have been lost. A cut after the closed events list has lost no event, so nothing calls for a shorter period.
- **Owner review:** yes — a result cut after its closed events list is recovered with every member written in full and its covered period as written, even with no event or with unsorted or undated events, only the lists not written in full being lost.

## CL-IMP-19 — Sortedness check

- **Affects:** IMP-05, « Cas limites » (events not sorted)
- **Problem:** the import needs a sort test for dates mixing dates and date-times.
- **Ruling:** The events are sorted when their calendar dates never decrease along the list (CL-BKT-15); an event without a readable `YYYY-MM-DD` date part takes no part in the test. Unsorted events are accepted with a whole-result warning that gives the position of the first event out of order; recovery of a result cut inside the events list is then not offered (CL-IMP-18).
- **Why:** the order matters only for cut recovery (« Cas limites »).
- **Owner review:** no

## CL-IMP-20 — Scope of a replacement

- **Affects:** IMP-29, BKT-09, CA-IMP-16
- **Problem:** IMP-29 deletes events "whose public date falls within its period" — each type's retained period or the result's declared period — and does not say what happens to the coverage of the replaced imports.
- **Ruling:**
  - For each type T of the new import's retained coverage, with its retained period P, replacement deletes the player's historical events of type T brought by any earlier import, whatever its request, whose calendar date lies in P. Events of other types, events outside P and detected events are untouched. Coverage periods brought by earlier imports are kept, since coverage is a union; the new import's periods are added. The preview counts the deletions and, among them, the manually corrected events (IMP-29).
  - In a replacement, the saved events of the replaced scope are not candidates for a correspondence.
  - As built (pull request #773): `replacementScope(db, playerId, retainedPeriods)` of `src/lib/imports/duplicates.ts` gives, for each type of the retained coverage, the player's events of `origin = 'historical'` whose `reference_date_on` lies between the start and the end of that type's period, both included, with how many were corrected by hand (a row of `event_corrections` exists) and the two totals of the preview; `findDuplicates` leaves them out of its candidates (`candidates`: `event.origin !== 'historical' || deleted.has(event.playerEventId)`).
- **Why:** coverage is per type, so the deletion follows each type's retained period.
- **Owner review:** no

## CL-IMP-21 — Sheet version of an event attached after a merge or a split

- **Affects:** IMP-11, IMP-30, TAX-25, TAX-27, TAX-28, TAX-30, CA-IMP-23
- **Problem:** IMP-30 says the version of the request's prompt applies "except attachment after a merge or a split", without saying which version then applies.
- **Ruling:** An event of a type absorbed by a merge (TAX-28) is attached to the surviving type with the version the merge created when the owner declared that the merged sheet covers the union (TAX-27 "yes"); otherwise with the absorbed type's version that the request's prompt used, and it joins the events to requalify (TAX-25). An event of a split type takes the chosen resulting type's version in force at import (TAX-30). In both cases the type counts as covered only if it was in the request (IMP-11, as written).

  An event typed with a type that a merge absorbed is first attached to the surviving type, then judged as an event of the request. When the request held the absorbed type: as above. When it held the surviving type and not the absorbed one: the event is kept with IMP-11's warning, under the period that the request gives the surviving type, which counts as covered as for any of its events. Its version depends on how the merge was declared (TAX-25, TAX-27): when the merge was declared to cover the union (TAX-27 "yes"), the event takes the merge's version; otherwise it takes the version that the request gives the surviving type, and the event joins the events to requalify. When it held neither: the event is ignored as `type_not_requested`, since the request gives no period and no version to judge it by.

- **Why:** follows what TAX-27 does with the events already saved at the merge.
- **Owner review:** no

## CL-IMP-22 — Normalizing identifiers and enumerated values

- **Affects:** IMP-07, IMP-11, IMP-15, CL-BKT-11
- **Problem:** type identifiers ignore case and extra spaces, enumerated values ignore case and accents, and nothing is said for the reference, the player identifier or the format name.
- **Ruling:** Type identifiers, enumerated values, the format name, the format version, the request reference and the player identifier are all compared after trimming leading and trailing whitespace, ignoring case and ignoring diacritics (Unicode NFD, combining marks removed). Inner whitespace and punctuation are kept: a hyphen differs from an underscore. The stored value is always the canonical one — the request's, the taxonomy's or the glossary's — never the AI's spelling.
- **Why:** one comparison rule for every closed value.
- **Owner review:** no

## CL-IMP-23 — Repeated covered types, and the count of leads per type

- **Affects:** IMP-09, IMP-10, IMP-15, H-IMP-10, format of 05 (`types_couverts`, leads)
- **Problem:** the format forbids repeated covered types without an import rule, and leads may carry no type or an unrequested one.
- **Ruling:** A covered type listed more than once (after CL-IMP-22) counts once, with a whole-result warning. A lead counts under its type when that type is a requested type, otherwise under "no type"; an incomplete or too-long lead is ignored (IMP-15) and not counted. Only the counts are kept (H-IMP-10).
- **Why:** the repetition is harmless; every kept lead is counted somewhere.
- **Owner review:** no

## CL-IMP-24 — Remaining refusals

- **Affects:** IMP-24, H-IMP-12, SEN-46, CA-IMP-12
- **Problem:** remaining refusals are "those of the last import", so a later import could hide earlier refusals that were never corrected.
- **Ruling:** As written, per request: a request's remaining refusals are those of its last confirmed import (H-IMP-12), so re-importing the corrected result into the same request (addition mode) replaces them, and an import into another request never touches them. The player page lists the remaining refusals of each of the player's requests (IMP-24), and the profiles show their sum (CL-SEN-22).
- **Why:** H-IMP-12 is per request; summing over requests keeps every uncorrected refusal visible.
- **Owner review:** no

## CL-IMP-25 — The link check: when a source is "not found"

- **Affects:** IMP-17, H-IMP-08
- **Problem:** fetching every article link meets paywalls, bot blocking and rate limits, which would mark many real articles « introuvable »; no retry or timeout is given.
- **Ruling:** After saving, a background job (chunked, TRV-30) fetches each new or corrected link once: `GET`, a generic user agent carrying no personal data, up to 5 redirects followed, a 10-second timeout (parameter), one request at a time. The source is marked « introuvable » only when the final status is 404 or 410 or the host name does not resolve; any other outcome (401, 403, 429, 5xx, timeout, certificate error) marks nothing and is not stored. No retry. The mark is removed only when the link is corrected, which checks it again. The IMP-17 parameter turns the job off.
  - As built: `runLinkCheck` of `src/lib/tasks/link-check.ts` runs the check as the task `link-check`, keeps the run's counts of checked and not-found sources, and journals one `links_checked` entry when the check has nothing left, with those summed counts, and none for a run that checked no source: the counts go from chunk to chunk in the run's cursor (`{ checked, notFound }`) while `processLinkChecks` answers `more`, and the entry is written only when `counts.checked > 0`.
- **Why:** only those answers mean the page does not exist; everything else is noise the owner cannot act on.
- **Owner review:** no

## CL-IMP-26 — "Too long" texts

- **Affects:** IMP-13, IMP-15, DSN-20
- **Problem:** IMP-15 ignores a too-long context detail, unverified note, limitation or lead without restating the limit.
- **Ruling:** As written through 05's general rule: too long means longer than the maximum description length of DSN-20 (200 by default). Lengths are counted in Unicode code points after trimming, for descriptions and for every other free text alike. The warning of a lead ignored for a text too long gives the length, in code points, of its longest text and the maximum (IMP-15).
- **Why:** one limit and one way of counting.
- **Owner review:** no

## CL-IMP-27 — Size limit of the pasted text

- **Affects:** IMP-02, H-IMP-02
- **Problem:** the limit is « 2 Mo » while the screen counts characters, and MB versus MiB is not stated.
- **Ruling:** The limit applies to the UTF-8 encoded size of the pasted text or of the chosen file: 2 MB means 2,000,000 bytes (the parameter is in MB, 1 MB = 1,000,000 bytes). The screen keeps showing the character count (IMP-02); the refusal message gives the size received and the limit, in MB.
- **Why:** the limit protects the server, which handles bytes.
- **Owner review:** no

## CL-IMP-28 — Withdrawal fingerprints in the import preview

- **Affects:** IMP-25, IMP-37, DSN-29, ADR 0017 and its open point 1, register rows IMP-37 and IHM-68, CA-IMP-28; CL-DSN-04, CL-DSN-06 (file 13 rulings)
- **Problem:** an exact-date fingerprint misses a withdrawn fact reported again one day apart, and the preview's handling of a match is not described.
- **Ruling:**
  - Every accepted event of the result is checked against the live fingerprints as CL-DSN-06 rules: its player, its type after any merge or split attachment, and its day d — the date as recorded for a date without time, the calendar date of the instant in the owner's time zone (TRV-72) otherwise. It matches when a fingerprint equals the hash for one of the days from d − g to d + g, g being the window of CL-IMP-34 (2 days by default).
  - A matching event is a flagged event: it shows, beside it, the flag "matches an event you withdrew", with no other detail, and the choice "don't record — sensitive data". Nothing is preselected and nothing is declined automatically (ADR 0017). Declining increases the withdrawn-events counter (IMP-37, CL-DSN-04).
  - The save confirmation says how many flagged events will be recorded. Recording a flagged event erases the fingerprints it matches (CL-DSN-06).
  - The withdrawal fingerprints are checked only for the events that the save would record and that have their type.
  - As built (pull request #773): `findDuplicates` of `src/lib/imports/duplicates.ts` gives the flag alone, `flagged`, true when `matchesWithdrawalFingerprint` of `@/lib/events` answers other than `none` (`fingerprints[at] !== 'none'`); it asks for the events that the save would record, added or kept as distinct (`kept`), under their type after any merge or split attachment, and declines nothing.
  - Not in the code on `main`: BI-imports-check (issue #223) gives the flag to the preview; BI-imports-save (issue #242) asks for the confirmation, counts a declined event, and erases the fingerprints that a recorded one matches.
- **Why:** follows ADR 0017 and file 13's ruling; the confirmation keeps a withdrawn sensitive fact from coming back unseen without asking a separate answer per event.
- **Owner review:** yes — the save confirmation counts the recorded events that match a withdrawal, and recording one of them takes that withdrawal back.

## CL-IMP-29 — Calendar-derived types in an import; no correspondence with calendar-derived events

- **Affects:** IMP-10, IMP-11, IMP-19, IMP-21, IMP-25, IMP-27, DET-58, ADR 0015, register row IMP-25 and the reading applied on duplicate matching
- **Problem:** birthday and former-team events now come from the calendar (ADR 0015); the import must say what happens when a result holds such an event, and whether calendar-derived events take part in correspondences.
- **Ruling:**
  - An event of a calendar-derived type in a result is ignored with the reason "type derived from the calendar" (glossary), whatever its request. It is not a refusal: it does not enter the remaining refusals or the correction message.
  - A calendar-derived type listed among the covered types is ignored with IMP-10's warning and never enters coverage. A lead of such a type counts under "no type" (CL-IMP-23).
  - Confirmed: calendar-derived events never take part in correspondences or possible duplicates, in either direction — a research or detected event never corresponds to one, and the derivation never looks for correspondences. Fingerprints are never checked against them at import, since they are never imported. Co-occurrence (SEN-06) still applies when such an event and another event attach to the same game.
- **Why:** these types are never requested (ADR 0015); a calendar fact is never the same fact as a press report, and including them in correspondences would make every press fact near a birthday game a possible duplicate.
- **Owner review:** no

## CL-IMP-30 — A result event that duplicates a detected event and has older sources (lot 2)

- **Affects:** IMP-26, IMP-27, DET-31, DET-48
- **Problem:** the import never modifies a detected event, so a backtest source older than the detected event's reference date is dropped, although it could move its measured game earlier.
- **Ruling:** As written, the import never modifies a detected event (IMP-27). When a result event corresponds to a detected event and one of its sources is older than the detected event's reference date, the preview says so next to the duplicate and points to advancing the reference date with that source (DET-48). The result's sources are not stored.
- **Why:** the owner can correct a possibly wrong measured game; the import changes nothing by itself.
- **Owner review:** no

## CL-IMP-31 — Corrections: reference period and dates typed by hand

- **Affects:** IMP-32, IMP-12, IMP-14, CA-IMP-19
- **Problem:** a correction checks the event against the career rather than the request period (intended), and nothing says how a time typed by the owner is read.
- **Ruling:** As written for the period: a correction runs IMP-11 to IMP-14 against the player's NBA career up to the correction day (from the first NBA game, or with no lower bound when it is unknown). A date typed by the owner is a date, an optional time and, with a time, a time zone that defaults to the owner's (IHM-14); it is stored like an imported value (CL-IMP-09). A 00:00 time typed by the owner is a real time: the midnight reading of CL-IMP-08 applies only to the AI's output.
- **Why:** the owner states times deliberately; the AI's midnights are usually placeholders.
- **Owner review:** no

## CL-IMP-32 — Missing or unknown reference: finding the player

- **Affects:** IMP-07, IMP-09, CA-IMP-03
- **Problem:** IMP-07 searches the player "by identifier, then by name" without saying how names compare or what happens with several matches.
- **Ruling:** The reference is compared per CL-IMP-22. When it is missing or matches no request, the result's player identifier is compared with the current request's player, then with the other followed players; if no identifier matches, the name is compared (case and diacritics ignored) with each followed player's name and spelling variants (JOU-08). A match on the current request's player offers to attach the result to the current request or to another of that player's requests, listed with their state and creation date. A match on exactly one other player says so and offers to open his requests. No match, or a name matching several players, refuses the result.
- **Why:** the import screen is always tied to a request (IHM-28), so its player is checked first.
- **Owner review:** no

## CL-IMP-33 — Journal entry of an attempt refused in full

- **Affects:** IMP-31, IMP-03, DSN-11
- **Problem:** a fully refused attempt is logged in the app journal, without saying what the entry holds.
- **Ruling:** The entry holds the date, the request reference, the category of the refusal and the size of the pasted text, never any of its content (DSN-11, IMP-03).
- **Why:** the journal must hold no pasted text.
- **Owner review:** no

## CL-IMP-34 — One window for duplicates, possible duplicates and fingerprints

- **Affects:** IMP-25, IMP-26, IMP-37, DET-58, H-IMP-02; CL-DET-10, CL-DET-21 (file 04 rulings), CL-DSN-06 (file 13 ruling), CL-IMP-12, CL-IMP-28
- **Problem:** IMP-25's window ("2 days at most", configurable) is reused by detection's possible-duplicate mark and by the withdrawal-fingerprint checks, and nothing says whether they share it.
- **Ruling:** One parameter of file 06 — the correspondence window, H-IMP-02's « écart maximal entre dates publiques de deux événements correspondants », 2 days by default — sets them all: correspondences and possible duplicates at import (IMP-25, measured as CL-IMP-12); detection's search for a corresponding historical event and its « doublon possible d'un événement historique » mark (DET-58, CL-DET-10); and the fingerprint checks at import (CL-IMP-28) and at detection (CL-DET-21), which test every day within that many days of the event's day (CL-DSN-06). Changing it changes them all at once. The window `imports.duplicateMaxDateGapDays` is one key, read by each module that applies it; as built, the withdrawal ledger reads it itself: `matchesWithdrawalFingerprint` (`src/lib/events/ledger.ts`) reads the parameters at each call (`getParams`), and `candidatesOf` takes every day from d − g to d + g, g being `params.get('imports.duplicateMaxDateGapDays')`.
- **Why:** each asks whether two records can be the same fact; one parameter keeps the answers consistent, as the file-04 rulings recommend.
- **Owner review:** no

## CL-IMP-35 — The warning of a declared period wider than the request's

- **Affects:** IMP-10, BKT-10; 05 « Données manipulées » (période couverte)
- **Problem:** IMP-10 warns when a declared covered period « déborde la période demandée », then retains for each type the part common to « sa période demandée » and the declared period. The types of one request can have different periods, as in a supplement, while the result declares one covered period for all of them, so "the requested period" of the warning can be read as each type's own period or as the request's.
- **Ruling:** the warning compares the declared period with the request's overall period, from the earliest start of its requested types to their latest end, the period that the prompt gives the research AI: it is given when the declared period starts before that period or ends after it. Each type is then clamped to its own requested period silently, as IMP-10's retained coverage says, and the requested days that the declaration leaves out are gaps.
- **Why:** 05 « Données manipulées » defines the covered period as « comprise dans la période demandée », and one covered period for every type can only lie within the request's overall period; a warning per type would warn on every supplement whose types start on different days, even when the research AI declared exactly the period it was given.
- **Owner review:** no

## CL-IMP-36 — Events whose season is not known yet in the preview

- **Affects:** IMP-22, CA-IMP-11, STA-48, H-STA-17, H-01; CL-STA-28 (file 07 ruling)
- **Problem:** the preview breaks the events to add down by type and by season, in file 07's sense (IMP-22), but a date's season is known only from the stored season spans (CL-STA-28), and an import often comes before the seasons it covers are read; between the last stored game of a season and the first game of the next, a date can belong to either.
- **Ruling:** an event whose date no stored span files by season (CL-STA-28) is counted in the breakdown under a row "season to confirm" that names its two candidate seasons, the season that ends in the date's year and the season that starts in it, never under a guessed season; one such row per pair of candidates, shown only when it holds an event. The import saves the event as any other, and its season is told once the spans are stored (IMP-34).
- **Why:** a guessed season would mislead the owner's judgment of exhaustiveness (H-01), while naming the two candidates keeps the count readable and true.
- **Owner review:** no

## CL-IMP-37 — Which problems refuse the correction of a historical event

- **Affects:** IMP-32, IMP-11 to IMP-14; CL-IMP-31
- **Problem:** IMP-32 refuses « une modification qui ferait refuser ou ignorer l'événement », with the same message. Judged on the whole corrected event, an event whose type was withdrawn since, or one of whose stored sources a later change of the disallowed domains would drop, takes no correction at all, not even of its research confidence: the owner can only delete it, and since one source at least must stay, he may be stuck with a source he cannot replace.
- **Ruling:**
  - The checks of IMP-11 to IMP-14 run on the stored event and on the corrected event, against the player's career (CL-IMP-31). The correction is refused for a refusal or ignore reason of the corrected event that the stored event does not already have, by the same check on the same subject (the same field, the same source), with the import's message.
  - A value that the correction changes is checked like a new value: every problem of a changed type, which must be a validated type (IMP-32), of a changed public date, its time included, of a changed description, or of a source added or changed, is new.
  - A relational or count check judges what the correction changed. A lead's refusal belongs to its source's position: a source published before the public date (`source_before_public_date`) is not new on a source left as it is when the stored event already has that problem for that source. `no_valid_source` and `too_many_sources` concern the sources as a whole: `no_valid_source` is not new when the stored event already has it and the correction leaves one source at least, and too many sources (`too_many_sources`) is not new when the correction holds no more sources than the stored event, so a swap at the same count passes.
  - A correction that leaves no source is refused with `no_valid_source` whatever the stored event has (IMP-32).
  - A stored source is recognized by its link, outlet, title and date, not by its position, and each stored source matches once, a copy being an added source.
  - Examples: a correction of the research confidence alone on an event of a withdrawn type passes; one that keeps a stored source of a domain disallowed since and changes the description passes; one that adds a source of a disallowed domain is refused with the import's message; one that changes the type to a withdrawn one is refused; one that changes the public date to another day still before the player's first NBA game is refused.
  - The code is `checkEventParts` (`src/lib/ai-exchange/research-result/check-event-parts.ts`), which gives the problems of each part of an event, and `correctionCauses` (`src/lib/imports/correction-causes.ts`), which keeps those that the correction brings.
- **Why:** IMP-32 judges the modification, not the event, and says that the date checks apply when the owner changes the public date; judged on the whole event, a correction of one field would be refused for a problem it did not make, and the owner could only delete the event.
- **Owner review:** no

## CL-IMP-38 — Duplicates in a research result, as built

- **Affects:** IMP-25, IMP-26, IMP-29; CL-IMP-13, CL-IMP-20, CL-IMP-28, CL-IMP-34
- **Problem:** IMP-25 and IMP-26 compare the events of a result with the saved ones and with one another; nothing says which of the two comparisons comes first, which saved event is named when several correspond, how an event kept as distinct is compared, nor by which date and links a chain of duplicates is compared.
- **Ruling:** as built by BI-imports-duplicates (pull request #773), in `findDuplicates` and `replacementScope` of `src/lib/imports/duplicates.ts`:
  1. The events that a replacement replaces are not candidates for a correspondence (IMP-25, IMP-29, CL-IMP-20): `candidates` leaves out those of `search.replacement`. Among several saved events that correspond, the one of lowest identifier is named (IMP-26): `savedDuplicatesOf` takes the first (`saved.find`) of the events that `eventsOfPlayer` gives in ascending identifier.
  2. An event typed `keep_as_distinct` is compared as an added one: `kept` holds it (`!savedOriginals.has(index) || search.keptAsDistinct.has(index)`), so it gets its possible duplicates and its flag, and `keptDistinctFrom` names the saved event it corresponds to. CL-IMP-28 flags an event when its fingerprint is recorded (an answer other than `none`), does not compare an event that awaits its split choice (`awaiting_type`, `eventTypeId === null` in `typedResults`), and does not count a later `same_fact`: an event answered so afterwards is not recorded, so it is not one of the flagged events to record.
  3. The rule inside the result comes first, over every typed event, the duplicates of a saved event included (`duplicatesInResult` of `@/lib/stats-engine`, whose answer `findDuplicates` reads before `savedOriginals`), so that the same result pasted again in complement mode adds nothing. Events chain by their links only; the first event of a chain is compared with the saved events by its own date and by the links of the whole chain (`chained`), and a later event without a common link joins a chain only when its date is close to that of the chain's first event: one close in date to a duplicate alone is kept (CL-IMP-13). "Distinct events" overrides only against saved events: the first of two corresponding events of the result is always the one kept.
  4. Example (the bridge): R0 dated 2021-01-13 with link A, R2 dated 2021-06-01 with link C and R3 dated 2021-01-14 with link C, of one type, give `[added, added, resultDuplicate(0)]`: R3 is the duplicate of the first event it corresponds to, and its link joins R0 alone.
  5. Only the kept events' subjects go to the ledger (`matchesWithdrawalFingerprint(db, kept.map((event) => event.subject))`, one batch), never those of a duplicate left out; the window of CL-IMP-34 is read twice in one call, by `findDuplicates` for the comparisons and by the ledger for the fingerprints, from the same key `imports.duplicateMaxDateGapDays`.
- **Why:** a chain that does not depend on what is saved gives the same preview for the same result, and the owner's "distinct events" answers a question about a saved event only.
- **Owner review:** no

## Passed to the glossary

- Every message of IMP-20 and the « Cas limites », in the structure of CL-IMP-02: the five French examples, « ce texte n'est pas un résultat de backtest », « cette demande a été annulée le … : importer quand même ? », « N événements refusés manqueront au backtest tant qu'ils n'auront pas été corrigés et réimportés », « Aucun résultat reconnaissable : vérifiez que vous avez copié toute la réponse de l'IA. », « aucun événement nouveau », « vers le 12e événement », and the placeholders for a missing type or date.
- Ignore reasons: « type non validé à ce jour », "not part of the request", "type derived from the calendar".
- Warnings named here: "date written in a non-standard form", "time ignored", "may contain statistics or a score", "possible citation marker in {field}", "matches an event you withdrew".
- The reference wording of the correction message (CL-IMP-04) and its table of expected corrections per refusal reason.
- Screen labels: « Coller le résultat », « Coller », « Vérifier », « Effacer », « Abandonner le brouillon », « Enregistrer », « Abandonner », « Copier le message de correction », « Backtest en cours »; the modes « premier import », « complément » (an import mode, distinct from the request kind), « remplacement »; « même fait », « faits distincts », « événements distincts »; « ne pas enregistrer — donnée sensible »; « conforme », « non conforme », « inaccessible »; « introuvable »; outcomes « ajouté », « ajouté avec avertissement », « doublon, non ajouté », « ignoré », « refusé », « non enregistré pour donnée sensible »; precedence « établie », « incertaine », « non établie », « à vérifier »; the deletion reasons of IMP-33.
- The recovery notice and the save label of a recovered cut result (CL-IMP-18).
- The preview's row "season to confirm", which names its two candidate seasons (CL-IMP-36).

## Ruled elsewhere

- The list of tracking elements removed from links (COL-28, file 03), which CL-COL-18 and CL-IMP-14 rely on: ruled by CL-COL-23 (the `utm_*` parameters and the usual click identifiers `fbclid`, `gclid`, `mc_cid`, `mc_eid`, in one constant of the shared link module).
- The day hashed in a withdrawal fingerprint (DSN-27, file 13): ruled by CL-DSN-06, which CL-IMP-28 follows.
- The quotation-mark check of DSN-21 and DSN-24 (file 13): ruled by CL-DSN-03, which CL-IMP-05 applies.
- The sheet version of events distributed after a split (TAX-29, file 02): ruled by CL-TAX-22 (the version of the chosen type in force at distribution, as CL-IMP-21 does at import and CL-TAX-07 does for a reassignment).
