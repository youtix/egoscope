# Clarifications — 12 Interface and access

Rulings on the unclear points of the French spec `docs/12-interface-et-acces.md`, numbered `CL-IHM-nn`.
The decision records (`docs/adr/`, listed in `docs/engineering/spec-deviations.md`) and these rulings override the spec text where they say so; the French spec is authoritative everywhere else, and `docs/engineering/glossary.md` fixes every English term used here.

## CL-IHM-01 — Language of the interface

- **Affects:** IHM-12, IHM-15, IHM-50, CA-IHM-08; ADR 0010
- **Problem:** IHM-12 requires everything in French, labels, messages, errors and help.
- **Ruling:** As written in ADR 0010 and the register row IHM-12: everything is in English, with American spelling; article titles and proper names stay as published; the prompt is shown as file 05 produces it, now in English. CA-IHM-08 expects the error "described in English".
- **Why:** the owner's decision overrides H-11.
- **Owner review:** no

## CL-IHM-02 — Identifiers of the acceptance criteria

- **Affects:** acceptance criteria 1 to 24 of file 12
- **Problem:** the criteria are numbered without IDs.
- **Ruling:** As written in the coordinator's planning ruling on acceptance-criterion IDs: they are `CA-IHM-01` to `CA-IHM-24`, in document order; the register's `12 AC-n` cites the same criteria.
- **Why:** one citation scheme for every file.
- **Owner review:** no

## CL-IHM-03 — Number formats

- **Affects:** IHM-13, IHM-47, IHM-62; ADR 0010 and the register's reading "decimal point, comma for thousands"
- **Problem:** IHM-13 sets French formats; ADR 0010 sets English ones, and neither says how a value that rounds to zero, counts or machine formats are written.
- **Ruling:** the register's reading is confirmed and completed:
  - decimal point, and a comma between thousands in every number of 1,000 or more shown to the owner (0.751; 1,000; 12,345);
  - a signed value — gap, mean gap, range bound — always carries "+" or the true minus sign "−" (U+2212); the sign is that of the displayed, rounded value, and a value that rounds to zero carries none ("0.00"); counts carry no sign;
  - the number of decimals is set by the file that owns the value (STA-12, SEN-09), and CL-STA-09 lists them for every number of a calculation;
  - screen readers say "plus" or "minus" with the figure (IHM-62);
  - machine formats — the JSON of prompts and imports, exports and their spreadsheet files (TRV-52) — use a plain decimal point, no thousands separator and the ASCII hyphen-minus.
- **Why:** ADR 0010 fixes the display; zero has no direction (IHM-47), and a spreadsheet must read the exported numbers.
- **Owner review:** no

## CL-IHM-04 — Date formats and where the time zone is named

- **Affects:** IHM-13, IHM-14, TRV-24, TRV-71; ADR 0010
- **Problem:** ADR 0010 gives a full form ("Wednesday 18 November 2026, 01:30 Paris time") and a short one ("Wed 18 Nov 2026, 01:30") and says the zone is always named, but the short form names none.
- **Ruling:**
  - The full form is used where one instant is the subject of a block: an alert sheet's expected game and production, a request's deadline, an event's reference date, a case's game.
  - The short form is used in lists, tables and summaries, on screens that state once, at the top, the zone in use ("Times in Paris time").
  - The zone's name is the one the time module's `formatZoneName` gives the owner's zone: "\<city> time" (Paris time, New York time) or, for a zone without a city, a name such as "UTC-05:00 time"; the glossary gives the exact names.
  - A date without a time shows neither time nor zone ("Wed 18 Nov 2026"); durations and relative times ("in 3 h 20", "12 min ago") show no zone.
  - Telegram messages, which have no screen statement, name the zone after every clock time (CL-TEL-03).
  - A date field is the browser's own, written in the device's format (`DateInput` of `@/lib/ui`), and the browser's own validation is off: the forms around it, `Form` and `FilterForm`, render with `noValidate`, and the server checks the date in the app's words.
- **Why:** this names the zone everywhere, as ADR 0010 and TRV-24 require, while keeping the one-column phone layout of IHM-01 readable.
- **Owner review:** no

## CL-IHM-05 — The time-zone setting

- **Affects:** IHM-14, H-IHM-02, TRV-27; ADR 0010
- **Problem:** H-IHM-02 justified the Paris default by the French interface, which no longer exists, and IHM-14's offer to adopt the phone's zone has no rule for declines or repeats.
- **Ruling:**
  - The register's reading is confirmed: Paris time (`Europe/Paris`) is the default and the setting of IHM-14 stays. When the device's zone differs from the setting, the app offers once, in a banner, to adopt the device's zone; accepting goes through TRV-27's announcement (task hours move with the zone) before saving; declining hides the offer on that device until the device's zone changes to yet another value, which only that device's storage remembers.
  - As built for the display settings (UI-display-settings, #812), in `src/app/(app)/settings/display/`:
    - the notice of a setting changed elsewhere writes the setting as the registry writes it, "none" included for an empty research tool address (`state.current.written` in `zone-form.tsx` and `address-form.tsx`, the `written` of `listRegistry`);
    - the announcement of TRV-27 names the tasks by their labels of glossary section 9.1 (`announcement` of `announcement.ts`);
    - the schedules of Lot 2 are announced only while Lot 2 is active: `displaySettings(db, activeLot())` of `queries.ts` reads them from `listRegistry(db, lot)`, and without `collection.times` the announcement has no line on the news collection or the detection;
    - quiet hours are not announced: `SCHEDULE_KEYS` of `announcement.ts` does not hold them.
- **Why:** ADR 0010 keeps the setting; an offer repeated at every opening would nag an owner who travels.
- **Owner review:** no

## CL-IHM-06 — Start screen: Home or the last screen

- **Affects:** IHM-02, IHM-04, IHM-11, IHM-41, nominal scenario step 5, CA-IHM-01
- **Problem:** IHM-02 starts the installed app on Home, while IHM-41 reopens the last displayed screen at the same position, even after the phone closed the app in the background.
- **Ruling:** opening the app from its icon or its address shows the last screen displayed on that device, at its scroll position, whenever the device holds one (IHM-41); otherwise Home. A device holds none after installation and after logout (IHM-08); when the last screen's object no longer exists, Home opens. A link, from Telegram or elsewhere, opens its target instead, after login if needed (IHM-11). Home always shows the last known data first, then refreshes (IHM-04). CA-IHM-01, the first opening after installation, shows Home.
  - As built: a restored last screen whose object is gone opens Home through `LastScreenGone` (`src/lib/offline/last-screen.ts`), which the page of a missing object renders (`src/app/(app)/not-found.tsx`) and which replaces the address with Home when `restored.path` is the current path, the screen that the app restored as it opened; reached by a link, that screen shows itself (CL-IHM-19).
  - As built: a link whose target is Home (`/`), from Telegram or elsewhere, opens the app as its icon does and restores the last screen (`isOpeningTheApp` of `src/lib/offline/last-screen.ts`: the current path is Home, and the navigation entry is a `navigate` of `location.href`); a reload, a move back and the move to Home after a login restore nothing.
- **Why:** IHM-41 covers exactly the round trip to the research AI, and IHM-02 then gives the default.
- **Owner review:** yes — should a link to Home restore the last screen, as opening the app does, rather than show Home?

## CL-IHM-07 — The US-date reminder

- **Affects:** IHM-14, ALE-15, TEL-04, TRV-71, TRV-72, CA-IHM-15, CA-TRV-36
- **Problem:** IHM-14 recalls a game's US date when it differs from the local date, without saying which US zone defines it or how "evening" is chosen, while TRV-71 also asks for the venue's local time.
- **Ruling:**
  - A game's US date is the calendar date of its scheduled start in US Eastern time (`America/New_York`), for every game, abroad included: the day of a game that CL-TRV-03 rules.
  - Wherever a game is shown, its US date follows when it differs from the date of its start in the owner's zone, with the part of day of its Eastern start: morning before 12:00, afternoon from 12:00 to 16:59, evening from 17:00. Example: "Wed 18 Nov 2026, 01:30 — Tuesday evening in the US", the zone being named as CL-IHM-04 says.
  - The venue's local time is not shown (CL-TRV-02).
  - CA-IHM-15 checks "Wednesday 18 November 2026, 01:30 Paris time — Tuesday evening in the US" in the full form, or the short form under the screen's zone statement.
- **Why:** the league dates its games in Eastern time; IHM-14, ALE-15 and TEL-04 recall the US date only when it differs, and a third time on one phone line adds little.
- **Owner review:** no

## CL-IHM-08 — Accessibility level

- **Affects:** IHM-60, IHM-61, IHM-62, IHM-63, CA-IHM-16
- **Problem:** IHM-61 requires level AA of WCAG without a version; touch-target size reaches level AA only in WCAG 2.2.
- **Ruling:** every screen meets WCAG 2.2 level AA, touch targets included: at least 24 by 24 CSS pixels, or the spacing exception of success criterion 2.5.8. The automated checks of the key journeys run the WCAG 2.2 AA rule set (axe tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`). No information rests on color alone (IHM-61).
- **Why:** 2.2 is the current W3C recommendation and the only one with a target-size criterion at AA.
- **Owner review:** no

## CL-IHM-09 — One Help screen

- **Affects:** IHM-16, IHM-37, IHM-53, TRV-79, H-TRV-13
- **Problem:** Help is both an entry of the "More" menu (IHM-16) and a section of the settings (IHM-37), and TRV-79 makes the documentation accessible from the app without saying how.
- **Ruling:** there is one Help screen — installing the app, glossary, reopening the getting-started guide, a link to the documentation (TRV-79), version — reached from "More" and from the settings, which link to it. The documentation is the one kept with the code in the public repository: the link opens it outside the app, and offline the screen says that the link needs a connection.
- **Why:** two copies would drift apart, the Help screen and the settings as much as the app and the repository.
- **Owner review:** no

## CL-IHM-10 — The import draft kept by the application

- **Affects:** IHM-08, IHM-42, H-IHM-08, DSN-32, IMP-03, TRV-51, TRV-52
- **Problem:** the pasted text is kept by the application to be found from another device, yet excluded from saved data, the import trace, the journal and backups, and called "the only copy" though it sits on the device and on the server; logout erases only the device's data.
- **Ruling:**
  - The device copy and the server copy are two copies of one draft; "the only copy" means that no other record holds the pasted text.
  - The server copy lives in a store left out of backups and exports (TRV-51, TRV-52) and out of every journal; the journal may record that a draft was saved or discarded, never its text.
  - Logging out of a device erases that device's copy only; the server copy stays retrievable from its request until the import is saved, the draft discarded or expired (CL-IHM-11). Before logout the app warns when the device holds a draft not yet sent to the server, which would be lost, and says that a draft already on the server stays retrievable.
  - Logging out of all devices erases every device copy and keeps the server copy the same way.
  - As built: the device erases its data for a session that ended with `logged_out`, `password_changed`, `reset` or `restored`, never `expired`, which keeps the drafts for after the login (IHM-11): `OWNER_ENDINGS` of `src/lib/offline/server-contact.ts` holds those four, and `useRefreshOnReturn` (`refresh-on-return.ts`) calls `clearDeviceData` when `contact.endedByOwner`. The login page's erase step, `src/app/(auth)/log-in/erase/route.ts`, sends Clear-Site-Data and sets the marker cookie `ERASE_DEVICE_DATA_COOKIE` when `ended !== null && ended !== 'expired'`; a browser that ignores Clear-Site-Data is erased by the login page, which finds that cookie (`sent.has(ERASE_DEVICE_DATA_COOKIE)` in `log-in-screen.tsx`) and renders `EraseDeviceData`.
  - The logout action ends the session, sets the cookie `ERASE_DEVICE_DATA_COOKIE` of `@/lib/offline` for 300 seconds and redirects to `/log-in?next=%2F`, whose login page finds the cookie and renders `EraseDeviceData`, which erases the device's data; no `reloadAt` is involved. As built (UI-settings-account, #870): `logOutOf(scope)` of `src/app/(app)/settings/account/actions.ts`, for this device's session or every session. The action first checks the session (`requireOwner`): one already gone at that check sends the device back to `/settings/account`, with no logout and no cookie set, and the screen's guard sends it to the login page, whose erase step erases as the point above says, so nothing for an `expired` session. One that ends between that check and `logOut` (`no-session`) goes the same way as a logout done, and a logout that fails for any other reason (`ended.error.kind !== 'no-session'`) sets no cookie and says that it was not done.
- **Why:** the draft exists so that another device can resume it (H-IHM-08), and DSN-32 limits where it may live, not that it lives on the server.
- **Owner review:** no

## CL-IHM-11 — When a draft expires

- **Affects:** IHM-42, H-IHM-03, DSN-32, TRV-25
- **Problem:** the draft disappears "after a duration (7 days)" without saying from when; H-IHM-03 says "7 days at most".
- **Ruling:** a draft expires 7 days (parameter) after its last modification, the only date it keeps. An expired draft is never shown again; the server copy is deleted by the first daily purge run after its expiry (TRV-25), and a device copy by the same rule on that device.
- **Why:** the last modification is the date the draft records, and an import still in progress is not cut short.
- **Owner review:** no

## CL-IHM-12 — Which parameter changes are dated and confirmed

- **Affects:** IHM-35, IHM-37, IHM-51, TRV-35, SUI-25, CA-IHM-17; ADR 0016
- **Problem:** IHM-51 dates the last change of "a parameter that influences verdicts", IHM-35 of "a calculation parameter", and IHM-37 confirms "a change that changes verdicts": three wordings for one set.
- **Ruling:** the set is TRV-35's parameters that influence calculations — those of files 07, 08 and 10, and the per-type criterion switch of ADR 0016 — each marked so in file 14's register. The date shown on profile detail (IHM-51) and on the validation table (IHM-35) is the date of the last change of any of them, linked to its journal entry. Every change of one of them asks IHM-37's confirmation, which states its consequence: all profiles recalculated for files 07 and 08, the validation table recalculated for file 10.
- **Why:** TRV-35 already defines the set and its date; one flag in the register serves all three screens.
- **Owner review:** no

## CL-IHM-13 — The "request in progress" banner

- **Affects:** IHM-19, IHM-39, IHM-40, CA-IHM-05
- **Problem:** "the most recent" request is not defined, nor how long « Plus tard » hides the banner.
- **Ruling:** the banner shows the request whose prompt was copied most recently, with the number of the other requests in progress. « Plus tard » hides it on every device, the setting being kept by the application, until the next prompt copy of any request, which shows it again.
- **Why:** the banner exists for the copy-and-paste round trip, which the most recent copy starts.
- **Owner review:** no

## CL-IHM-14 — Offline input and the draft's upload

- **Affects:** IHM-39, IHM-42, IHM-57, IHM-58, H-IHM-07, BKT-20
- **Problem:** IHM-58 and H-IHM-07 forbid sending an action later without the owner's knowledge, while IHM-42 sends the draft to the server as soon as the network returns; nothing says whether a prompt copied offline records its copy time.
- **Ruling:** sending a draft to the server saves input and is no action: it happens automatically when the network returns and changes no data (no import is saved, no state changes). A prompt copied offline goes to the clipboard, but its copy time is not recorded, which the confirmation says; the request is not "in progress" until its prompt is copied again online. No other offline input is ever sent later.
- **Why:** H-IHM-07 targets actions with effects; a copy time sent later would be exactly such a deferred action.
- **Owner review:** no

## CL-IHM-15 — Offline copies are replaced, not merged

- **Affects:** IHM-57, IHM-59, DSN-33
- **Problem:** IHM-57 refreshes the kept screens at each connection, and IHM-59 wants a withdrawn event to disappear at the next refresh, which a merge of old and new data would not guarantee.
- **Ruling:** at every connection — opening the app online, the network's return — the app reloads every kept screen and replaces each copy whole; a copy whose object no longer exists, or that has left IHM-57's list, is deleted. Nothing is merged.
  - As built:
    - One copy per screen, at its own address; an address with a query is a view that only the network answers, and offline shows the page that says the screen is not kept: `isKeptScreen` (`src/app/sw-copies.ts`) keeps a screen only when `search === ''`, and `navigate` (`src/app/sw.ts`) answers any other screen without a network with the page of `crossCutting.offlinePageNotKept`.
    - Only the opening of a kept screen uses its copy: the worker answers from it only when `request.mode === 'navigate' && request.method === 'GET' && isKeptScreen(request.url)`, so a form that a screen submits goes to the network untouched.
    - Copies are reloaded three at a time at each connection: `inTurns` (`sw-copies.ts`), `COPY_RELOADS_AT_ONCE = 3`.
- **Why:** replacing whole copies is the only way a withdrawal surely reaches every device at its next connection.
- **Owner review:** no

## CL-IHM-16 — Order of requests in the Lot 1 to-do list

- **Affects:** IHM-20, BKT-17, BKT-18, CA-IHM-04
- **Problem:** IHM-20 details only the Lot 2 order, urgent requests first.
- **Ruling:** As written in BKT-17: « La liste des demandes à faire présente les demandes de la plus ancienne à la plus récente » (H-BKT-04); in Lot 1 no request is urgent, so that order applies alone.
- **Why:** IHM-20 delegates the order to file 05.
- **Owner review:** no

## CL-IHM-17 — Clock changes in conversions

- **Affects:** IHM-14, TRV-70, CA-IHM-15
- **Problem:** the weeks when only Europe or only the United States has changed clock make the Paris–New York offset five hours instead of six.
- **Ruling:** As written in TRV-70: « Aucun décalage fixe n'est supposé ». Every conversion goes through a time-zone database; tests cover the weeks when only one side has changed clock.
- **Why:** TRV-70 settles it.
- **Owner review:** no

## CL-IHM-18 — An object changed elsewhere while the owner edits it

- **Affects:** edge case « Objet modifié ailleurs »
- **Problem:** the app must notice a change made by another device or a scheduled task before saving, but no mechanism is given.
- **Ruling:** every editable object carries a version that changes at each save; a screen that changes an object sends the version it showed. When the stored version differs, the change is refused, the screen shows the current version with a message saying it was changed elsewhere (another device or a scheduled task), and keeps the owner's input visible so that it can be applied again. This covers every owner action that changes data: edits, dismissals, corrections, exclusions, settings. CL-IHM-34 gives the order in which a save is judged, the stale version before any remark on the typed values.
- **Why:** this is the edge case's behavior made checkable, without locking anything.
- **Owner review:** no

## CL-IHM-19 — A link to an object that no longer exists

- **Affects:** IHM-17, IHM-68, TEL-07, edge case « Lien vers un objet disparu », DSN-29; ADR 0017
- **Problem:** the edge case says a link to a vanished object (a withdrawn event, a canceled request) explains what became of it, while after a withdrawal no screen may mention the event and the counter is its only trace (DSN-29).
- **Ruling:**
  - An object that still exists in another state — dismissed event, canceled request, closed or canceled sheet, archived profile, withdrawn player or type — opens normally and shows its state and reason: that is "what became of it".
  - An identifier that matches no object shows one generic screen, the same for every kind of object and every cause (withdrawal, deletion of a historical event or of a player's data, merge, or an identifier that never existed): "This item no longer exists", with a link to the home screen. The app keeps no record of erased identifiers and never consults the withdrawal fingerprints for this (ADR 0017).
  - Identifiers are never reused (ALE-30 for sheet numbers; database identifiers likewise).
- **Why:** a withdrawn event cannot be explained without a trace of it; one message for every missing object reveals nothing.
- **Owner review:** yes

## CL-IHM-20 — Hiding an incident, not closing it

- **Affects:** IHM-20, TRV-45, TEL-15, TEL-24
- **Problem:** TRV-45 lets an incident be closed "automatically ... or by the user", while IHM-20 only lets the owner hide one, which stays open while its cause lasts.
- **Ruling:** the owner's only action on an incident is to hide it (IHM-20): it leaves the to-do list, stays open while its cause lasts, stays in the activity journal and on the status screen, and counts among the « incidents masqués » until it closes; its Telegram messages are unaffected, the category settings governing them (TEL-24). Incidents close only automatically, when their cause disappears (TRV-45, CL-TRV-11, CL-COL-05, CL-DET-04). An incident opened after a closure shows again even if the previous one was hidden.
- **Why:** a closure by the owner while the cause persists would contradict TRV-45's « reste ouvert tant que la cause subsiste », and every incident of the specs has an automatic end.
- **Owner review:** no

## CL-IHM-21 — The page of a calendar-derived event

- **Affects:** IHM-24, IHM-25, IHM-32, IHM-67, IHM-68; ADR 0015
- **Problem:** the event page lists press sources, confidences and marks, and actions that do not fit an event derived from the calendar (birthday game, first game against a former team).
- **Ruling:**
  - The page shows player, type and the sheet version it was qualified under, "derived from the calendar" with the derived game (date, time, opponent, home or away) and the basis of the derivation (CL-VUE-15), the reference date (that game's day, before tip-off), the description written by the app, context indications with their origin, the case's state and the correction history.
  - It shows no source, no research or detection confidence, no precedence and no mark.
  - Its actions are correcting the context indications (H-09) and withdrawing the event (IHM-68); there is no dismissal, no deletion and no correction of type, player or date, which are derived (ADR 0015).
  - Such events never appear in the detected-events list (IHM-32); in case lists they show their case origin like any other (IHM-46).
- **Why:** these are the event data ADR 0015 defines and the only corrections it leaves open.
- **Owner review:** no

## CL-IHM-22 — Open sheets whose expected game is unknown

- **Affects:** IHM-19, IHM-33
- **Problem:** open alert sheets are listed nearest tip-off first, without saying where sheets with no known expected game go.
- **Ruling:** open sheets are sorted by their expected game's scheduled start, earliest first, ties by sheet number, the lowest first; those with no known expected game follow, the most recently produced first, ties by sheet number, the highest first, as CL-IHM-27 orders the closed and the canceled sheets. As built: `byTipOff` and `newestFirst` (`src/lib/alerts/queries.ts`), which `list` and `openSheets` apply.
- **Why:** the owner sees first what comes first, and nothing open is hidden.
- **Owner review:** no

## CL-IHM-23 — Parameters edited in another section, and Lot 2 parameters

- **Affects:** IHM-14, IHM-37, IHM-44, TRV-34, TRV-38, TRV-40
- **Problem:** IHM-37 edits the time zone and the research tool's address under Display, while its Parameters section presents every parameter of the register (TRV-38), those two included; and nothing says what the settings show of Lot 2 before Lot 2 is in service.
- **Ruling:** the Parameters section lists every parameter of the register with the information of TRV-34. A parameter edited in another section — the time zone (IHM-14) and the research tool's address (IHM-44), under Display — appears there read only, with a link to the section where it is edited, so that each value is edited in one place. While the application runs Lot 1 only, Lot 2 parameters are not shown, like the Lot 2 screens.
- **Why:** two places to edit one value would disagree, and a Lot 1 owner has no use for what only Lot 2 reads.
- **Owner review:** no

## CL-IHM-24 — Case origins on Lot 1 screens

- **Affects:** IHM-46, CA-IHM-09, SEN-21; CL-VUE-13 (file 00 ruling), CL-IHM-21
- **Problem:** IHM-46 ends « Au lot 1, tous les cas sont historiques, et les écrans le disent », which stopped being true with CL-VUE-13: a calendar-derived event recorded before its game gives a tracked case in Lot 1 as well.
- **Ruling:** IHM-46 applies in Lot 1 as written for display: each case reads "Historical" or "Tracked" in full, the summaries give the split (CA-IHM-09) and the case lists filter by origin. Only its last sentence falls. When every valid case of a profile is historical, the split still says so ("7 valid cases: 7 historical"). What stays in Lot 2 is SEN-21: the profile and the trend computed on historical cases only or on tracked cases only.
- **Why:** once a Lot 1 case can be tracked, a screen saying that every case is historical would be false, while the origin IHM-46 writes on each case stays true.
- **Owner review:** yes — it follows from CL-VUE-13, itself for owner review: if every calendar-derived case stays historical, IHM-46's last sentence holds again.

## CL-IHM-25 — The profile list and its place in the More menu

- **Affects:** IHM-16, IHM-17, IHM-49, CA-IHM-12, SEN-37, SEN-41
- **Problem:** SEN-37 and SEN-41 speak of "the list of profiles", with the date of the last parameter change, the evaluated pairs and the verdicts chance alone would produce, and CA-IHM-12 filters it by verdict, but no screen of file 12 holds it and IHM-16's « Plus » menu does not list it.
- **Ruling:** the profile list is a screen of its own, Profiles (`/profiles`): every player–type profile with its verdict, profile confidence and case count; filters by verdict, player and type, with the active filter and the total (IHM-49, CA-IHM-12); the evaluated pairs and the verdicts chance alone would produce (SEN-41); the date of the last parameter change (SEN-37). It is reached from the More menu, as its second entry after Backtest requests, in Lot 1 as in Lot 2; the rest of IHM-16's menu stays as written.
- **Why:** SEN-37, SEN-41 and CA-IHM-12 need a place where all profiles are listed, and a menu entry is the only way to reach a list that no object mentions (IHM-17); the menu keeps its other entries and order.
- **Owner review:** yes — the More menu gains an entry, Profiles, which IHM-16 does not list.

## CL-IHM-26 — Which words open a one-tap definition

- **Affects:** IHM-15, IHM-37, VUE-08
- **Problem:** IHM-15 gives every glossary term shown on screen a one-tap definition, but nothing says which occurrence of a term can be tapped when a screen shows it several times, or inside a sentence.
- **Ruling:** on every screen, the first label of each term of glossary section 7.7 that the screen shows — a heading, a field, column or filter label, a figure's label, the name of a state set — is a `GlossaryTerm` (module map, `ui`) that opens its section 7.7 sentence. Its other occurrences on the screen, and terms inside sentences, values, notices and Telegram texts, stay plain. The components of the figures (`ui/figures`) wrap their own labels, so the screens that use them inherit it. Help lists every sentence. A label that holds a glossary term inside a longer phrase, such as the figure label "Supplementary requests proposed", is a phrase, not the term's label: it stays plain, as a term inside a sentence does. The first label that is the term, in any written form, such as the plural of a heading, opens the definition. The `label` prop of `GlossaryTerm` writes such a form. A block of a sheet that loads on its own counts its own first labels: a term opens its definition at its first label in each such block, as `profiles-block.tsx` of `src/app/(app)/players/[playerId]/` does.
- **Why:** the first label is where the owner meets a term on a screen, so one tap there gives its definition, as IHM-15 asks, while a tap target on every occurrence, inside sentences and values too, would clutter the screens; Help keeps every definition at hand.
- **Owner review:** yes — on each screen, only the first label of each glossary term opens its definition; its other occurrences and the terms inside sentences, values, notices and Telegram texts stay plain, and Help lists every definition.

## CL-IHM-27 — The closed and canceled alert sheets

- **Affects:** IHM-33; CL-IHM-22
- **Problem:** IHM-33 lists the closed sheets « la plus récente d'abord » without saying by which instant or how ties go, and gives the canceled sheets no order.
- **Ruling:**
  - Both list the most recently produced sheet first (`produced_at`); ties go by sheet number, the highest first.
  - As built: `newestFirst` (`src/lib/alerts/queries.ts`), which `list` applies in memory to the sheets that its filters keep.
- **Why:** the owner looks back from the latest sheet, as CL-IHM-22 orders the open sheets without a known game.
- **Owner review:** no

## CL-IHM-28 — The guide's step on event types

- **Affects:** IHM-53; CL-BKT-03
- **Problem:** the step "Validate at least one event type" of the start guide (IHM-53) does not say which validated types check it, nor does IHM-53 say which stored facts check the steps that follow it.
- **Ruling:**
  - The step is checked by a validated research type only, as CL-BKT-03 reads "validated type" for the request; a validated calendar-derived type does not check it.
  - As built (UI-home-guide, #811): `hasResearchType` of `src/app/(app)/first-launch-steps.ts` checks the step when one type has `eventTypes.status` `validated` and a null `calendarDerivation`.
  - As built for the other steps, by `guideSteps` of the same file:
    - the step of the prompt is checked by a request to do whose prompt was copied (`last_copied_at` not null) or by an imported request, a canceled request counting for nothing (`requestsOfGuide`: `copied?.id ?? imported?.id`);
    - the step of the paste is checked by an imported request (`imported !== undefined`);
    - the step of the first profile is checked by `firstProfileViewedAt` of the interface state (`firstViewed.value !== null`);
    - the install step leads to `paths.help()` and carries no answer (`done: null`), since only the device can tell.
- **Why:** the guide leads to the first backtest, which only a research type opens.
- **Owner review:** no

## CL-IHM-29 — Logging out offline

- **Affects:** IHM-08, IHM-58
- **Problem:** IHM-08 offers logging out on this device and on every device, without saying what the button does offline.
- **Ruling:**
  - Logging out, on this device and on every device, is disabled offline and says why, like every action that needs the server (IHM-58).
  - As built (UI-settings-account, #870): offline, each logout button is disabled with `disabledReason`, the sentence `interface.unavailableOffline`. `LogOutForm` of `src/app/(app)/settings/account/log-out-forms.tsx` gives it to the trigger of its `ConfirmDialog` when `useOnlineStatus() === 'offline'`, while the device holds an unsent draft or cannot tell, and otherwise renders `OnlineOnlySubmit` of `@/lib/offline`, which gives it itself.
- **Why:** ending a session is the server's act, and clearing the device alone would leave the session open behind a screen that says otherwise.
- **Owner review:** no

## CL-IHM-30 — The players list as built

- **Affects:** IHM-21, JOU-28; CL-JOU-14, CL-STA-20
- **Problem:** the specs do not say which part of the backtest status, the current team and the next game the players list shows when the player page shows them in full.
- **Ruling:**
  - In the list, a backtest status "to do" shows without its deadline, since the next game has its own column, and "imported" shows the owner's day (`display.timeZone`) of the player's latest import, without the covered types; both are shown in full on the player page (CL-JOU-14).
  - A current team that the latest stored season no longer lists shows "Without team".
  - While the day's schedule is not read (`schedule_not_read`), a row shows "No game scheduled" with no reason.
- **Why:** the list keeps one line per fact and leaves the detail to the player page; a team that the latest stored season no longer lists plays no more, and a schedule not read yet gives no reason to state.
- **Owner review:** no

## CL-IHM-31 — A proposed supplement that waits

- **Affects:** IHM-20, BKT-07; CL-BKT-26
- **Problem:** IHM-20 lists what awaits an action of the owner, and a proposed supplement can wait until the player's request to do is imported or canceled (CL-BKT-26).
- **Ruling:**
  - Such a proposal is neither an item of the to-do list nor counted in the Home badge: the only action it awaits is that of the request's own item; the player page shows it with its mention.
  - As built: `supplementItems` of `src/lib/todo/supplements.ts` makes no item of a proposal whose `offer.action` is `wait` (`offerItemOf` answers `null`), and `todoCount` of `src/lib/todo/todo-list.ts`, the count of the Home badge, is the `count` of that list.
  - As built for the player page (BI-screen-backtest-block, #827): `SupplementsSection` of `src/app/(app)/players/[playerId]/backtest-block-sections.tsx`, in the backtest block, lists every proposal of the player, and `ProposalAction` shows one whose `offer.action` is `wait` with the link to the request to do and the mention "Available once the current request is imported or canceled." (`backtests.supplementWaits`), without a button.
- **Why:** an item the owner cannot act on would stand in the list for nothing.
- **Owner review:** yes — a reading that narrows a list of IHM-20: a proposed supplement that waits for the player's request stays out of the to-do list and the Home badge.

## CL-IHM-32 — The profile summary

- **Affects:** IHM-24, IHM-68; CL-IHM-19
- **Problem:** IHM-24 shows « le seuil de cas en vigueur » without saying whether it is the parameter's current value or the threshold behind the verdict, and nothing says what the summary of an existing player and type with no profile row, or of an archived profile, shows.
- **Ruling:**
  - "The threshold in force" that IHM-24 shows is the threshold that the calculation applied, `values.validCaseThreshold`, under the label "Case threshold".
  - An existing player and type with no profile row answer the generic page "This item no longer exists" (`notFound()`, CL-IHM-19); an archived profile opens with its notice.
  - As built (SS-screen-profile-summary, #738), in `src/app/(app)/players/[playerId]/profiles/[typeId]/`:
    - `profile-summary.tsx` shows `formatCount(values.validCaseThreshold)` under the label `sensitivity.caseThreshold`, "Case threshold";
    - `ProfileSummary` calls `notFound()` when `profileScreen` of `queries.ts` answers null, which it does for an unknown player or type and for a pair whose `getProfile` answers null;
    - `profile-warnings.tsx` shows the notice "Archived" (`sensitivity.archived`) when the profile's `notices` include `archived`.
- **Why:** the threshold shown is the one behind the verdict.
- **Owner review:** no

## CL-IHM-33 — The cases of a profile

- **Affects:** IHM-24, IHM-48, IHM-56, SEN-37, SEN-40, VUE-05
- **Problem:** IHM-24 lists a profile's cases in groups, SEN-37 keeps a verdict history and SEN-40 asks for links to the sources, without saying what the history shows of each change, where the links are, or what an empty group or an empty filtered list shows.
- **Ruling:**
  - The verdict history shows, as text, the fields that SEN-37 stores at each change, and no count of valid cases, since none is stored then: this is no breach of VUE-05, whose verdict is the one the summary shows.
  - The links to the sources that SEN-40 names are reached through each case's sheet, IHM-24 fixing what a row shows.
  - The four groups of cases are always shown with their count, an empty group says so (IHM-48), and an empty filtered list offers the link that clears the filter (IHM-56).
  - As built (SS-screen-profile-cases, #896): `ProfileCases` of `profile-cases.tsx`, in `src/app/(app)/players/[playerId]/profiles/[typeId]/`, renders `caseListProps` and `verdictHistoryProps` of `@/lib/screen-parts`. `caseListProps` gives the four groups of `GROUPS` whatever they hold, each with its count and the sentence it shows when empty, each case with the link to its sheet, and, when the filter by origin leaves no case (`origin !== null && shown === 0`), a notice above the groups with the link that clears it. `verdictHistoryProps` gives each change its instant, the verdict and the profile confidence before and after, and its cause.
- **Why:** the screen shows what is stored, and the case sheet already holds each case's sources.
- **Owner review:** yes — possible change: storing the count of valid cases at each verdict change, which needs a column and a change of the writer of `@/lib/sensitivity`, so that the history can show it.

## CL-IHM-34 — The order in which a save is judged

- **Affects:** edge case « Objet modifié ailleurs »; CL-IHM-18
- **Problem:** a save can be stale and wrong at once, and CL-IHM-18 does not say which refusal the owner reads first: a remark on values typed against a version that changed elsewhere would answer a question about a sheet the screen did not show.
- **Ruling:**
  - An operation that takes an expected version judges, against the stored state, in this order: the object is gone, then its status, then its version, then the content, a save of the same value included. The first problem found is the one answered, so the "changed elsewhere" notice (CL-IHM-18) comes before any remark on the typed values.
  - The state asked for is the operation, so a state already held is judged with the status, before the version.
  - What the reader of a form refuses without reading the database (a form it cannot read, a value outside the fixed bounds of its key) is refused before the operation is called: that is no stale check.
  - No screen writes a stale check of its own.
  - As built: `validate` (`src/lib/taxonomy/validate.ts`) refuses a type that is gone (`before === undefined`), then one that is not proposed (`before.status !== 'proposed'`), and reads the content (`refusalOf`) only when `before.rowVersion === validation.expectedVersion`, leaving a stale version to `updateVersioned`, which refuses it as `changed_elsewhere` with the type as it now stands.
  - As built for the operations that F-followups-stale-first (#784), F-followups-taxonomy-2 (#786) and F-followups-stale-first-lot2 (#869) aligned:
    - `setParam` (`src/lib/params/overrides.ts`) refuses a read-only key, then `current.version !== expectedVersion` right after `lockedStateOf`, before `checkedValue` and the comparison with the value in force;
    - `updateIdentity` (`src/lib/players/identity.ts`) refuses a player gone or stale (`before?.rowVersion !== change.expectedVersion`) before `fieldErrors`;
    - `pause`, `withdraw`, `reactivate` and `declinePauseSuggestion` (`src/lib/players/status.ts`) read the player through `lockedPlayer`, his row selected `for('update')` first (null for an identifier that is no uuid, `!isUuid(playerId)`), and go through `judged`: the player gone (`player === null`), then the transition (`!target.allows(player.status)`), then the version (`player.rowVersion === target.expectedVersion`); a write that then misses the locked row throws as a bug (`saveLocked`);
    - `deleteRows` (`src/lib/players/delete.ts`) answers `no_longer_exists` for an identifier that is no uuid, deletes in one statement on the identifier, the version and `status = 'withdrawn'`, and a refusal then reports the player gone, then `not_withdrawn`, then stale;
    - `excludeCase` and `reinstateCase` (`src/lib/sensitivity/manual-decisions.ts`) judge the case's state in `decidableGame` (`status_not_allowed`) before `row.rowVersion === expectedVersion`, and the reason and the comment after it;
    - `deleteHistorical` of `src/lib/events/delete.ts` refuses the event gone, then `not_historical`, then the version (`stateRefusal`), before `checkedReason`;
    - `correctHistorical` (`src/lib/imports/historical-edit.ts`) refuses the event gone, then a detected event, then hands a stale version (`event.rowVersion !== correction.expectedVersion`) to `applyCorrection` before it reads any change, so a calendar-derived event's `not_correctable` comes after the version;
    - `editProposal` (`src/lib/taxonomy/proposals.ts`) and `modify` (`src/lib/taxonomy/modify.ts`) refuse the type gone, then its status (`before.status !== 'proposed'`, `before.status !== 'validated'`), and judge the fields only when `isStale` (`before.rowVersion !== edit.expectedVersion`, `before.rowVersion !== modification.expectedVersion`) is false, leaving a stale version to `updateVersioned`;
    - `split` (`src/lib/taxonomy/split.ts`) refuses the type gone, then `not_validated` (`before.status !== 'validated'`), then a calendar-derived type, and calls `checkedSheets`, whose first check is `sheets.length < MIN_SHEETS` (`too_few_sheets`), only when `before.rowVersion === request.expectedVersion`, leaving a stale version to `updateVersioned`, so a stale split of one sheet answers `changed_elsewhere`;
    - `setDetectedStatus` (`src/lib/events/status.ts`) reads the event `for('update')`, then refuses it gone, then `not_detected` (`event.origin !== 'detected'`), then a change to the status it already holds (`unchangedStatus`), then the version (`event.rowVersion !== change.expectedVersion`), before the dismissal's comment and the mark;
    - `editSource` (`src/lib/collection/sources.ts`) reads the source through `lockedSource` (`for('update')`: gone, then `withdrawn`), then refuses `locked.value.rowVersion !== edit.expectedVersion` before `editedColumns`, the settings, the trial and the new address;
    - `setSourceActivation` (`src/lib/collection/source-activation.ts`) goes through `lockedSource`, then answers the state already held without a write, then refuses a deactivation while a period is open (`deactivation_open`), then the version (`source.rowVersion !== change.expectedVersion`); `withdrawSource` of the same file goes through `lockedSource`, then leaves the version to `updateVersioned`.
  - A stale save binds none of the owner's input: its values were never judged, and the versioned save refuses it with the row as it stands. As built: `saveSheet` of `src/lib/taxonomy/modify.ts` hands `updateVersioned` an empty set when the version is stale, since `updateVersioned` binds the columns of its set before any row is matched, and a value that a column refuses would otherwise throw a database error instead of answering `changed_elsewhere`.
- **Why:** the owner first learns that the object he edited is no longer the one he saw; a remark drawn from a version he did not see would have him correct values against the wrong sheet.
- **Owner review:** yes — should a save judge the object's existence, status and version before the content, so that the "changed elsewhere" notice comes before any remark on the typed values? The other choice checks the typed values first.

## CL-IHM-35 — How numbers are typed in the settings

- **Affects:** IHM-13, TRV-38, TRV-40; CL-IHM-03, CL-TRV-16
- **Problem:** CL-IHM-03 writes numbers with a decimal point and a comma between thousands, but says nothing of how the owner types one in a setting, where "1,000" could be read as one thousand or as one.
- **Ruling:**
  - A number takes a dot; a decimal setting also takes a comma, read as a dot.
  - A whole number and a quota limit take the dot only, so "1,000" is refused and never read as 1.
  - As built: `valueFromForm` of `src/lib/params/form-values.ts` trims every text and reads a number as digits with an optional minus sign and an optional fraction after a dot, or, for a decimal alone, after a comma too; the key's own `parse` judges the value, so a malformed entry and a value outside the bounds get the refusal that `setParam` gives.
- **Why:** a comma is a decimal separator on many phones' keypads, while in a whole number it can only be a thousands separator, which a misread would turn into a value a thousand times smaller.
- **Owner review:** yes — should a whole number or a quota limit refuse a comma, so that "1,000" is refused rather than read? The other choice accepts a comma as a thousands separator.

## CL-IHM-36 — A proposed supplement on Home

- **Affects:** IHM-20, BKT-05, BKT-06; CL-IHM-31, CL-BKT-07, CL-BKT-26
- **Problem:** IHM-20 lists the proposed supplements among what awaits the owner, without saying what their item on Home shows.
- **Ruling:**
  - The item carries the player, the kind of proposal (a type his coverage lacks, or an incomplete import), its type or types, for an incomplete import the first uncovered day of each type, and what accepting does (create the supplement, or update the request to do). A proposal that waits for the player's request to do is no item (CL-IHM-31).
  - It shows neither the trigger of a type proposal (validated, reactivated or broadened) nor a period for it: the player's page shows the proposal where it is accepted.
  - The item reads what `proposedSupplements` of `@/lib/backtests` gives, a `SupplementProposal` whose `offer.action` is `create` or `update` and which carries no trigger; one whose `offer.action` is `wait` stays off Home.
  - As built: `supplementItems` of `src/lib/todo/supplements.ts` gives one `SupplementTodoItem` per proposal the owner can act on, with its `player`, its `proposal` (`type` with its `eventType`, or `incomplete_import` with its `importId` and its `types`, each `UncoveredType` with its `firstUncoveredOn`) and its `offer` (`create`, or `update` with the request to do); a proposal whose `offer.action` is `wait` gives none (`offerItemOf` answers `null`).
  - As built for Home (UI-home-todo, #871): `SupplementItem` of `src/app/(app)/todo-list-backtests.tsx` shows the player, whose name links to his page, then the type of a type proposal (`item.proposal === 'type'`) or, for an incomplete import, each type with its first uncovered day (the name alone when `firstUncoveredOn` is null), and what accepting does, by `item.offer.action`: `create`, or `update` with the reference of the request; no trigger and no period.
- **Why:** Home says what to do and where; the detail of a proposal belongs to the player's page, where it is accepted.
- **Owner review:** yes — should the item of a proposed supplement on Home leave out the trigger and the period of a type proposal? The other choice shows the trigger and the period on Home, which needs a small backtests task.

## CL-IHM-37 — A pass in the journal screen

- **Affects:** IHM-38, TRV-28, TRV-31; CL-TRV-07, CL-TRV-08
- **Problem:** IHM-38 lists the passes of the scheduled tasks, but a pass writes one entry per run, and nothing says whether the screen shows each entry or groups them.
- **Ruling:**
  - A pass is the four run entries that share a pass identifier (`task_run_succeeded`, `task_run_failed`, `task_run_interrupted`, `task_run_source_late`), the pass of their run (`task_runs.pass_id`).
  - A postponed run and a missed run stay lines of their own.
  - A pass cut by the end of a page shows again as a pass on the next page.
  - As built: `list` of `src/lib/journal/read.ts` gives `passId` (`JournalEntryView.passId`, joined from `task_runs.pass_id`) on the four run entries alone (`RUN_MESSAGE_KEYS`), never on `task_run_postponed` or `task_run_missed`, and the screen shows the runs of one pass together (`JournalPass` of `src/app/(app)/journal/journal-entry.tsx`).
- **Why:** one line per pass shows what the application did at each wake-up, while a postponement and a miss are facts about an occurrence, not about a pass.
- **Owner review:** yes — should the journal screen group the run entries of one pass into one line? The other choice shows each run entry as its own line.

## CL-IHM-38 — Exporting the journal

- **Affects:** IHM-38, TRV-49; CL-DSN-14
- **Problem:** IHM-38 filters the journal by period and allows its export, without saying whether a period may stay open, how the journal pages or where its lines lead.
- **Ruling:**
  - The journal's period may have an open bound; the export keeps both days, and its control is unavailable, with its reason, until both are set.
  - The journal pages by cursor, with a link to the newest entries and no page numbers.
  - A line about an incident or a run leads to the status screen; one about an article or a message (Lot 2) has no link yet.
  - As built: the period of `JournalQuery` takes an open bound (`JournalFilterPeriod`), while the export (`exportText`) keeps `JournalPeriod` with both; the screen pages by the cursor `after` (`JournalCursor`, an instant and an id), newest first, with a link back to the newest entries and the count shown; the route's keys are `category`, `from`, `to`, `details`, `after` and `entry` (`src/app/(app)/journal/schema.ts`); a line about an incident or a run leads to `paths.status()`.
  - A line about an article leads to its fate screen, `/collection/articles/[articleId]` (CD-screen-article-fate, #867): not in the code on `main`, a journal follow-up, a task to come, adds that link.
- **Why:** an export names the days it covers, so a helper reads a closed period; a cursor keeps pages stable while new entries arrive.
- **Owner review:** yes — should the export of the journal wait until both days of its period are set? The other choice exports an open period.

## CL-IHM-39 — Offline is also a server that does not answer

- **Affects:** IHM-04, IHM-08, IHM-57, IHM-58, TRV-57; CL-IHM-10, CL-IHM-15
- **Problem:** IHM-57 shows the kept screens offline, but a phone on a network without internet access, or facing a server that is down, counts as online for its browser, and nothing says what the device then does.
- **Ruling:** as built:
  - A contact with `/api/health` that finds no server marks the device offline for every piece that reads the online status, and any answer clears the mark: `contactServer` (`src/lib/offline/server-contact.ts`) calls `recordReach(true)` when the request throws and `recordReach(false)` on any response, and `deviceMode` (`online-status.ts`) is online only when `navigator.onLine && !isServerUnreachable()`.
  - While the mark is set, each move contacts the server again, and an answer refreshes the screen as a reconnection does (IHM-04, IHM-57): `useRefreshOnReturn` (`refresh-on-return.ts`) calls `refresh('reconnection')` at a change of path when `isServerUnreachable()`.
  - A session still on the initial password gets a 401 with `ended: null`, and the device erases nothing: the route `src/app/api/health/route.ts` answers `unauthorized(null)` for `choose-password`, which `OWNER_ENDINGS` does not hold (CL-IHM-10).
- **Why:** the owner sees the same offline screens whatever cut him off, and a session that nothing ended keeps the device's data.
- **Owner review:** no

## CL-IHM-40 — The alert history and its filters

- **Affects:** IHM-18, IHM-33, IHM-49, ALE-29
- **Problem:** IHM-33 gives the alert history three sections and five filters, and IHM-18 loads the long lists in slices; nothing says whether the history is sliced from its first version, on which instant its period filters, what a verdict filter does with a sheet whose profile is not computed yet, nor what the total of IHM-49 counts.
- **Ruling:**
  - The alert history shows every sheet at once at first, and is cut into slices of `display.listPageSize` by a later task.
  - The period filters on the production instant.
  - A sheet whose profile is being computed matches no verdict filter.
  - The total of IHM-49 counts sheets.
  - As built for the read: `list(db, filters)` of `src/lib/alerts/queries.ts` gives every sheet that the filters keep, with no slice; `filtersOf` compares `producedAt` with the period, its start included and its end excluded, and the verdict with that of the sheet's initial profile at issue (`eq(issuedProfile.verdictLevel, verdict)`), which a sheet whose profile is being computed does not have.
  - Not in the code on `main`: AT-alerts-screen (issue #185) builds the screen; F-followups-alert-history-slices, a task to come, cuts it into slices.
- **Why:** the history starts short, so it can be read whole at first; the production instant is the one that every sheet has; and a sheet without its profile has no verdict to compare.
- **Owner review:** yes — may the alert history show whole until its slices come?

## Passed to the glossary

- Navigation labels, screen titles, banners, empty states and the short notice « Mesure du passé, hypothèse non démontrée, aucune recommandation de pari ».
- The screen's zone statement ("Times in Paris time"), the zone names, the part-of-day words of CL-IHM-07 and the generic "This item no longer exists" text.
- « Rien à faire pour le moment », « Backtest en cours : … », « prompt copié », « brouillon gardé à … », « incidents masqués », « Hors connexion — données du … à … », « Plus tard ».
- « retiré »: one English verb, withdraw, for players, types, sources and events; a withdrawn player or type keeps its data, archived, while an event withdrawal erases the event, so the labels differ, as IHM-68 asks: "Withdraw and erase" and "event withdrawal" for an event, which never has a "Withdrawn" status, the bare "Withdraw" and the "Withdrawn" status for players, types and sources.
- The Help screen's documentation link and its offline sentence (CL-IHM-09); the read-only mention of a parameter edited in another section (CL-IHM-23).

## Ruled elsewhere

- File 14, TRV-24, TRV-71 and TRV-72: ruled by CL-TRV-02 and CL-TRV-03 — a game's US date is its Eastern date, recalled only when it differs (IHM-14), without the venue's local time, the zone being named by the full form or the screen's statement (CL-IHM-04, CL-IHM-07); CA-TRV-36's "plus the US date and local time" then reads "plus the US date when it differs".
- File 14, TRV-45: ruled by CL-TRV-11 — « ou par l'utilisateur » is the hiding of IHM-20 (CL-IHM-20).
- File 14, TRV-38: ruled by CL-TRV-17 — the register marks each parameter that influences calculations, ADR 0016's switch included (CL-IHM-12).
- File 14, TRV-51: ruled by CL-TRV-05 — the store of server-held drafts stays out of backups (CL-IHM-10).
