# Lawdie Time Capture

Cross-platform (macOS, Windows, Linux) desktop time tracker: Electron + TypeScript. Work
in this repo; do not modify `lawdie`, `lawdie-crm`, or `lawdie-time-capture` unless the
user explicitly expands scope. `kiwi` and `lawdie-crm` are the sync destinations; changes to
the wire contract land in all three repos together.

## Layout

- `src/shared/` — pure, no Electron: `model.ts` (workspace types, the capture state
  machine, review rules, sync payload, file validation, the v1 Swift-format migration),
  `kiwi.ts` (the client), `feed.ts` (Kiwi and browser time brought in: pages, receipts,
  overlap clipping, matter links), `export.ts` (kept entries as CSV: project, date, hours,
  description; the Time screen's Export CSV, for the range shown), `format.ts`, `state.ts`; billing (see
  Billing): `rules.ts`, `clientRules.ts`, `applyRules.ts`, `invoice.ts`, `invoiceHtml.ts`, `narrative.ts`,
  `drafter.ts`, `typed.ts`, `importMatch.ts`, `demo.ts`; `search.ts` (the search bar's finding), `appExclusions.ts` (the private apps as apps: names, the apps to pick from), `billingMode.ts` (tenths or quarter hours), `manual.ts` (time added or corrected by hand). Everything here is under
  `model.test.ts`, `feed.test.ts` and the billing tests beside their files.
- `src/main/` — the Electron main process: `workspace.ts` (atomic file, lock that names the boot it was taken in, daily copies in `backups/` (7),
  leftovers of a cut-short save removed at launch),
  `store.ts` (the only place the workspace changes; copy → validate → save → publish),
  `capture.ts` (get-windows + powerMonitor → `observe()`), `sync.ts` (token via
  `safeStorage`, the minute tick), `feed.ts` (the import pass, every three minutes),
  `index.ts` (window, tray, IPC), `apps.ts` (the apps installed, their icons, Choose an app file…), `rulesFeed.ts` (client rulebooks from the billing system), `docx.ts` and
  `xlsx.ts` (the time sheet as Word; a time-system export read).
- `src/preload/` — the whole surface the window may touch (`window.lawdie`).
- `src/renderer/` — React. `App.tsx` (the screens), with billing beside it: `Billing.tsx`, `ClientRules.tsx`,
  `Rules.tsx`, `Narrative.tsx`, `Imported.tsx`, `Menu.tsx`; `Search.tsx` (the top bar's search), `PrivateApps.tsx` (Settings → Capture's private apps and the Add apps… sheet), `Manual.tsx` (hours and times changed in place, Add time, Add sitting); brand in `styles.css` (see `docs/brand.md`).
- `resources/` fonts and brand assets; `build/` icons; `electron-builder.yml` installers.
- `legacy/swift/` — the first, macOS-only version. Reference only; not built.

## Rules that must survive any change

Capture is opt-in; titles are a separate opt-in; exclusions are checked before a title is
read; a segment is bounded by wall-clock observations and never spans an unobserved gap
(`GAP_SECONDS`); only the window in front counts, for as long as it is in front, input or
not (sleep and the lock screen end it; a locked screen and the login window in front, `isLockScreen()`, are
never work, so a wake does not count the password prompt), and the one exception is a call — a call app
recording from the microphone (`src/shared/calls.ts`) gets the time wherever the focus is, unless it is
excluded (by any of its ids, helpers included: then the window in front keeps the time); another person's session
(fast user switching) ends capture as a lock does;
idle stops only a running timer, at the last input; ten minutes without input
(`IDLE_FLAG_SECONDS`) is flagged on the segment (`idle`), never on a call, and is counted
unless the person leaves it out at keep (`leaveOutIdle`); raw activity is evidence until a person
keeps it; kept time never overlaps; rates freeze at save (one exception: a billable entry kept at $0 before its
matter had any rate takes the first rate set, unless it is on an invoice); the token never enters the
workspace; Kiwi never receives the in-progress
segment or a running timer; a suggestion never overwrites a person's matter; browsers are
not captured (`BROWSER_OWNER_IDS`, checked like an exclusion; the Lawdie browser extension
owns web time, so it is never counted twice; its segments come back through Kiwi, see
below, or straight from the extension on this computer over Chrome Native Messaging, see
Screenshots → Browser extension bridge, and a segment that arrives both ways is here once). Imported time is evidence like any other: this computer's own time wins an overlap,
one workspace owns a source until it is reviewed, and a receipt outlives the raw row so a
replay never brings reviewed time back. Never seed sample entries in a real workspace. A non-billable admin entry (`TimeEntry.admin`, below) is on no matter, never
billable, and never on the CSV export, a time sheet, an invoice or a sync.

## Commands

```sh
npm run dev | npm test | npm run typecheck | npm run package:mac|win|linux
```

Verification flags: `--workspace <path>`, `--route activity|matters|settings|today`, `--click <selector>`,
`--steps "btn:Keep time||type:input.inline-edit=Text||key:input.inline-edit=Enter"` (a flow, one step a
second; the kinds are listed in index.ts), `--screenshot <file.png>` (also echoes the renderer console to
stdout), `--visible` (with `--screenshot`: the window stays an ordinary, visible one, so a screen recording on a
machine nobody is using shows the flow; without it the window is see-through). A hand-written workspace fails validation easily (`matterBy` is `ai`/`person`); build one through
`emptyWorkspace()` + `validate()` in a throwaway vitest file instead. **Look at the
screenshot** after a renderer change: a blank cream window is a silent failure (a wrong
preload path or CSP did exactly that on 2026-09-26). Idleness (no input for longer than
`idleMinutes`) stops only a running timer; capture goes on while a window is in front.

npm 11 blocks install scripts by default; `package.json` `allowScripts` approves the ones
this app needs (electron, get-windows, esbuild). If Electron's binary is missing, run
`npm rebuild electron get-windows`.

## Office document details

`src/main/office.ts` asks Word/Excel/PowerPoint/Outlook what is open through OS
automation (osascript / PowerShell COM), opt-in, throttled, timeboxed; the three-line
NAME/PATH/TEXT protocol is parsed by `parseProbeOutput()`, which is what the tests
cover. Real Office is exercised by hand. Since 2026-11-22 TEXT is what is on screen, not the document's opening: Excel's
visible cells (at most `SHEET_ROWS`×`SHEET_COLUMNS`, formatted on the Mac, `Value2` on Windows), the Word text around
the cursor (200 before, 800 after), the PowerPoint slide on screen ("n/count" then each shape's text), Outlook as before;
`officeExcerpt()` makes it one line ("Sheet “Damages” · A2 Harmon · C2 42,000", "Slide 2 of 12 · …"). In AppleScript
`lines`, `cells` and `text` are reserved, and PowerPoint hangs on `slide of view of document window`; the scripts use
`slide range of selection of active window`. Mac scripts tried against real Office 16 on 2026-11-22; Windows by reading only.

## Screenshots

Opt-in (`captureScreenshots`, off by default; 2026-11-03, to see what time was when
reviewing it). `src/main/screenshots.ts` captures the one window in front through
`desktopCapturer` (macOS: the Screen Recording permission titles need; `missing` covers
it), a 1440×900 JPEG in `screenshots/` beside the workspace, served to the window as
`lawdie-shot://shot/<name>`. The rules are pure in `model.ts` and tested:
`screenshotDue()` (none for a segment under 20 s, then every 5 minutes, at most 48),
`addScreenshot()` (only to the segment in progress or a pending one), `keepStretch()`
copies those inside the kept time to the entry, dismissing drops them, and
`referencedScreenshots()` is what `collect()` keeps (hourly; anything else is deleted). A pending activity's
screenshots stay as long as it does (Retention, below: up to 90 days, no earlier cutoff of their own). An entry's screenshots go
`KEPT_SCREENSHOT_DAYS` (90) after its work (`prune`). None is taken without Screen Recording (macOS answers with the
wallpaper), a capture is abandoned after 10 s, and one is saved only if the same window was still in front. A
name is `<activity id>-<epoch ms>.jpg` and is validated, so it is never a path. Never of a
browser, a private app, this app or a call behind the window in front. Never synced:
`syncRequest()` lists its fields. The one way out (2026-11-12): with AI suggestions on, a sitting's screenshot nearest
its middle, shrunk to 960 px, goes to Kiwi's model to write that sitting's summary (Sitting summaries, below);
never of a browser, an excluded app, a call or imported time (`pictureAllowed()`). No separate switch, by the
user's decision: turning screenshots on is the consent, and the Screenshots setting says so.

Browser extension bridge (2026-12-09): the Lawdie Chrome extension hands its closed page sittings and its own page
screenshots to this app on this computer over Chrome Native Messaging. The host (`co.lawdie.timecapture.native`:
`native/native-host/main.swift`, `Program.cs` for Windows, `native-host.py` for Linux, built into `resources/bin` by
`scripts/build-screen-text.mjs`; one protocol, change all three) is started by the browser, speaks only length-framed
JSON on stdout, and only writes files into `extension-inbox/` under userData (`ping`, `shot`, `segment`, `purge`; ids
`[A-Za-z0-9_-]{4,64}`, JPEGs of 4 MB at most). `src/main/nativeHost.ts` registers it at launch for the Chromium
browsers found (manifest files; the registry on Windows), only for the extension ids listed (`DEFAULT_EXTENSION_IDS`: the unpacked install and, since 2026-12-16, the Chrome Web Store install, which has an id of its own;
`LAWDIE_EXTENSION_IDS`), and never from a harness, demo or `LAWDIE_USER_DATA` run. `src/main/extensionInbox.ts`
reads the inbox (watch + 5 s poll; not on a `--workspace` run over the real userData, nor into a demo):
`ingestBrowserSegment()` in model.ts (tested in `extension.test.ts`) makes the sitting pending activity with `ownerID`
`EXTENSION_BROWSER_OWNER_ID` (`extension:browser`, deliberately not a `BROWSER_OWNER_IDS` id) and `extSegmentID`, only
while capture is on, the title only with titles on, the address without query or fragment, once (`extSegmentID`, a
feed row or receipt of the same id; `importFeed` in turn records such a row as an "overlap" receipt instead of adding
it). Pictures are re-encoded (1440 px, JPEG 65) into `screenshots/` under the new activity's id only with
`captureScreenshots` on, and deleted again if the sitting is not taken; what was read leaves the inbox, and a picture
whose sitting never came goes after a day. Since 0.18.15 (a Codex review, 2026-12-09): the extension's pages are refused whole while `extension:browser` is a
private app (`isExcluded`, first thing in `ingestBrowserSegment`; no picture is even written); every sitting decided
leaves a receipt of its own (`Workspace.extReceipts`, segment id → its end, validated, never pruned), so a replay after
the row was reviewed and pruned adds nothing and `importFeed` records the same row from Kiwi as "overlap" (with no
activity id once the row is gone); a call this computer captured (`callApp`, finished or in progress, not imported)
keeps its time: the sitting is what `subtractIntervals` leaves (`sittings`; a remnant under a second is dropped, a
sitting wholly under a call is receipted and not taken) and only the pictures taken in what is left are kept, the
inbox deleting the others; and when `Store.change()` answers false the inbox files stay for the next pass (the
re-encoded pictures are deleted, "last received" is not moved). A save that keeps failing is therefore tried every
5 s. No `sourceRefs` are made for a bridge sitting: Kiwi's `desktop_reserve_entry_sources` refuses a source this
workspace never claimed. On Linux the manifests go under `$XDG_CONFIG_HOME` when set (`linuxConfigRoot()`), and
`native-host.py` finds the inbox the same way.
`pictureAllowed()` lets these be read for a summary (the extension never
pictures incognito or a site on its deny list); a browser seen from outside and imported time stay blocked. Status is
`AppState.extensionBridge`, shown in Settings → Capture → "Browser extension". The host is tested by spawning the built
binary (`src/main/nativeHost.test.ts`); `Program.cs` is written for csc 4.x (C# 5) and was not compiled on this Mac.

## On-screen text

`src/main/screenText.ts` reads some of the text the window in front shows, for apps other
than Office (asked directly, above) and browsers (never captured), through the OS
accessibility system: on macOS `native/screen-text/main.swift`, built universal into
`resources/bin/` by `scripts/build-screen-text.mjs` (run by `dev`/`build`, unpacked from
the asar) and needing the Accessibility permission; on Windows a UI Automation script in
PowerShell. No screenshots. Opt-in (`captureScreenText`), never password fields, menus or
buttons, once per window title a minute, at most `SCREEN_TEXT_MAX` characters kept per
segment (the latest read since 2026-11-22, as an Office excerpt; scrolling is still not a switch). `parseScreenText()` is what the tests
cover; the readers are exercised by hand. It is sent to Kiwi only as `screen_text` in a
matter request, never on sync.

## Retention

Unreviewed time waits until it is reviewed (2026-11-12, after pending time went unseen at 14 days). `prune()` in
`model.ts` (at every load through `recover()`, and hourly from capture.ts) never removes pending activity by
`retentionDays`: it goes `pendingDays()` after its end, which is `PENDING_MAX_DAYS` (90) or `retentionDays` when that
is longer, Personal included. `retentionDays` (Settings → "Reviewed activity", 7/14/30/90) is how long kept and
dismissed activity stays after it was reviewed: `Activity.reviewedAt` is stamped by `keepStretch` and
`dismissActivities`, cleared when the activity is reopened (`deleteEntry`, `mergeIntoEntry`), and an activity
without one (reviewed before this, or dismissed by `clipImported`) falls back to its end. It is still Kiwi's import
lookback (`src/main/feed.ts`, and the "expired" receipt in `importFeed`). `pendingExpiring()` is the warning,
`PENDING_WARN_DAYS` (7) before the first pending time goes (Personal left out): a callout on Activity with "Show the
oldest", a line in the sidebar's capture card (`Retention.tsx`), a tray item and tooltip, and a notification once a
run; never in a demo or under `--screenshot` (the notification). A calendar meeting past retention stays on
`meetings.list` while a pending row refers to it, so its transcript is there at keep. Schema stays 3 (`reviewedAt`
is optional). Tested in `retention.test.ts`.

## Matters

The app names the matter (2026-10-15, after the beta user's "five or six entries for one
matter" feedback). `src/shared/matters.ts` is pure and tested: `matterRequest()` builds
the request from closed, pending, unnamed activity with a title or document (never the
segment in progress, never kept or dismissed time), `applyMatters()` validates the
answer, `inboxOf()` groups the inbox one row per matter per day across apps.
`src/main/matters.ts` sends it to Kiwi (`POST /desktop-time/matters`, device token, every
30 minutes and on opening Activity if over 10 minutes since, opt-in `suggestMatters`, only while connected to Kiwi). Kiwi holds the prompt
and asks its server-side model (`kiwi/backend/src/lib/desktopMatters.ts`, Gemini via
Vertex), so no one enters a key and a device token buys only this question; it stores
nothing. A person's name (`matterBy: "person"`) is never overwritten and is fed back as
examples. The Matters screen (`MattersView` in `App.tsx`) lists them with time, billable
value and what waits for review, and edits name, client and rate (`updateProject`, a new
rate applies from then on), merges (`mergeProjects`) and archives; every Activity row
names its matter or says "No matter", and its "Matter ▾" menu (`MatterMenu`, 2026-11-06) moves the row,
or one document inside a matter ("Move…"), to a known matter or off any matter (`setMatter`, so it is the person's and
never suggested over); since 2026-11-22 the menu is a search over the matters (`MatterSearch`: every word, case and
accents ignored, Enter picks the first) with no New matter…, which the row's pencil covers; the matter moved into unfolds and
a toast (`notify`, `NoticeContext`) says what happened. A name that is already another matter's, from
the row's pencil, the Matters page or "New matter…", merges into it rather than clashing
(`existingMatter()`, `renameMatterNamed()` returns the matter merged into; kept entries follow through
`mergeProjects`) and the toast says so. Each item inside a matter's row says what it was and shows
some of its text (`describeItem()` in matters.ts, tested: the document's folder, email, a call, a
page's site, the Office excerpt or on-screen text when those are on, when, where the time went next,
idle). Keeping a
matter makes or reuses the local project of that name, so it reaches Kiwi/the CRM as the
entry's `project_name`; mapping that name to a real matter (or logging it under the name
when none matches) is the destinations' job and not built yet — Kiwi still matches from
title + document (`kiwi/backend/src/lib/matterMatch.ts`).

After naming, the same loop asks Kiwi for a billing description per review row
(`draftRequest()`/`applyDrafts()`, `POST /desktop-time/drafts`; a row is drafted when a
quarter of its time has no draft, the person's own descriptions are the style examples)
and for an insight per matter whose time changed and whose last insight is over an hour
old (`insightRequest()`/`applyInsights()`, `POST /desktop-time/insights`; the app sends
the totals, so the model quotes figures rather than computing them). Prompts live in
`kiwi/backend/src/lib/desktopDrafts.ts` and `desktopInsights.ts`. Drafts and insights
record their source; "sample" ones come only from demo data and are never replaced.
One switch, "AI suggestions" (`suggestMatters`), covers all of them.

Approve (2026-11-12): a review row reads as the entry it would become (`MatterRow`, `StretchRow`, `SampleRow` in App.tsx):
the narrative as its headline (the person's, else the draft marked ✦), the matter line under it (name, number, client,
"✦ suggested" while every sitting's matter is the AI's, the codes under a client's rules), captured time over billed
hours in tenths (`billedHours()`), a tick box, Edit… (the Keep sheet) and Approve. `src/shared/keep.ts` is the one place
that says what a row is kept as, pure and tested (`keep.test.ts`): `keepStart()`/`keepPreview()` are everything the Keep
sheet opens with and derives (bounds, the time kept, hours, the rules' findings, the `KeepInput`), and Approve keeps that
input with nothing changed, so the two cannot drift. `approveCheck()` is the verdict on a row, in order: the tutorial's
sample, time in progress or gone, already reviewed, Personal, no matter, an open kept-entry question and no description
(the person's or a draft; capture's own single-task narrative does not count) disable the button and say why; imported
time covered since it came in (`importedCovered()` in feed.ts, the non-mutating half of `clipImported`), more than one
Kiwi matter, a finding from the client's rules and an overlap with kept time or the running timer make Approve open the
sheet instead. Approving accepts a suggested matter: the sittings become the person's, as at any keep. The window sends
only activity ids (`approveRows` in the preload and index.ts, one row or the ticked ones from `ApproveBar`, at most
`APPROVE_MAX_ROWS`); the main process reads each row again from the live workspace (`inboxRowOf()`), oldest first, so a
later row sees the entries kept before it, keeps each on its own (a refused keep puts the workspace back whole) in one
store change, and answers an `ApproveReport` that the toast reads out (`approveSummary()`: what was kept, the first
three that were not and why). The helpers the rules need of a matter (`rulesContext`, `projectByName`, `sameDayOf`,
`draftOf`) live in keep.ts and Rules.tsx re-exports them.

Sitting summaries (2026-11-12): before naming, the same round asks `POST /desktop-time/summaries` for one line per
sitting (`src/shared/summaries.ts`, tested in `summaries.test.ts`; prompt in `kiwi/backend/src/lib/desktopSummaries.ts`).
A sitting is an activity: pending, not Personal, a minute or more (`SUMMARY_MIN_SECONDS`), with text to read or a
screenshot; newest first, 40 a request, 20 screenshots among them, each once (closed sittings never change). Sittings
from before the update are summarised too: the first round of a run takes up to 40 requests to clear the backlog, later
rounds 5. The main process reads
and shrinks the screenshot (`Screenshots.forSummary`). The line (`Activity.summary`, redacted here too, `screenshot`
when one was read) leads each item in a row (`SummaryLines` in App.tsx) and each sitting of a stretch, makes a sitting
readable for the matter and draft requests (`describe()` carries it; a titles-off sitting with only a screenshot can
now be named), and at keep is the first fact of its evidence and shown on its "Work done" row. Never synced. A Kiwi
without the route answers 404 and the round goes on without summaries, quietly, for the rest of the run.

## Billing

Merged from Meeth's `manatt-narratives` on 2026-11-04 (built for the Manatt demo, 2026-10-21 to
2026-11-04; README "Billing" has the person's view). Client rulebooks (`ClientRulebook`, one card
per rule with the client's words and its source) arrive by `--rules-feed <url|file>` (`rulesFeed.ts`,
read every 2 s) or a `--demo <seed.json>` workspace (`resources/demo/manatt.json`; `workspace.demo`
runs on the seeded day's clock and is never updated by a release). `applyRules()` is the one
function every figure comes from: the Time page, the Matters page, the time sheet (PDF and DOCX)
and the invoice all print its lines, so nothing recomputes a line on its own. Entries gain
`hours`, `taskCode`, `activityCode`, `raw`, `parts`/`sources` (the narrative and the evidence ids
it rests on, `workspace.evidence`), `status` (draft / suggested / flagged), `typed` (a note from
Add entry or an iTimeKeep/Excel import matched into the captured entry; it never adds hours) and
`tasks`. Narratives are drafted by the stored rules (the demo) or Kiwi's model
(`narrativeDrafter`); a part naming an unknown source is dropped. Schema version 3: every
addition is optional, a version 2 file reads as it is and is written back as 3 (so a build before
0.13 refuses it). Nothing here changes capture; billing details go on the entry at keep
(`KeepInput.hours`/codes/`hourlyRate`) only under a rulebook. A demo or verification run sets
`LAWDIE_USER_DATA` so it never locks the real workspace.

For a person, not a seed (2026-11-04, later the same day): Settings → Billing holds the firm's
side (`Workspace.billing`, `BillingSetup`: firm, address, timekeeper, terms, remittance, contact,
invoice prefix and counter, folder, logo; `setBilling()`/`setBillingFile()`), a matter holds its
own (`Project.matterNumber`, `billTo`, `codeSet`, edited on its page; `contextOf()` gives the
rules a context from them when a seed gave none), and `termsFor(w, project, through, number)`
joins the two into the `InvoiceTerms` a bill prints (a seed's `invoice` still stands in when
there is no setup). A bill is scoped (`BillScope`: a day for the Time page, or a matter over
a period for the Invoice sheet in Billing.tsx; `applyRules(w, day, mode, scope)`). An invoice
takes `nextInvoiceNumber()` and `invoiceIssued()` moves the counter once the PDF exists. The
logo comes from the firm's website (`src/shared/logo.ts` orders the page's apple-touch-icon,
og:image, sized icons and the well-known paths; `fetchLogo` in index.ts keeps the first that
decodes at 48 px or wider, as `billing-logo.png` beside the workspace) or from a chosen file.
Client rules are made in the app too (`src/shared/clientRulebooks.ts`, the same day): the
Client rules page (reached from the Time page's "Client rules…" when no client has rules,
else Apply client rules → Open … rules) makes a rulebook per client (`addRulebook`, key from the
client's name) and adds, changes or deletes rules of the ten kinds (`saveClientRule`: what each
kind needs is checked, ids run NBH-1, NBH-2 from the client's initials, `describeRule()` says
what a rule does when the person wrote nothing). `RuleEditor.tsx` holds the two sheets. A
rulebook made here also checks entries in the Keep sheet: `ruleSetOf()` maps the kinds an entry
can be checked for on its own (tenths, split, codePrefix, noCharge A105, the vague, clerical,
travel and research checks) to keep-time rules, and `rulebookFor()` falls back to it when the
client has no exported rule set. The Invoice sheet defaults to the matter's client's rulebook.
"Why this entry" comes from capture for a real entry (`capturedWhy()` in model.ts, called by
`keepStretch`, the same day): the stretches kept as `work`, each as a source with an evidence
record (a document with its path, an email's subject, a web page with its address, else the app
window; kinds `document`, `email`, `page`, `chat`, `window`), the reasons in words (where the
time went, idle left out, who drafted the narrative) and `matterReason`; `parts` is the
narrative citing every source, so "Draft again" can ask Kiwi's model to write parts that cite
them (`evidenceLine` knows the capture kinds). Deleting the entry removes its evidence. The
rules drafter only replays a seed's parts, so an entry kept from capture always goes to the
model when Kiwi is connected.
A rejection (`src/shared/rejection.ts`, the same day): every invoice made in the Invoice sheet
is remembered (`Workspace.invoices`, `IssuedInvoice`: number, matter, period, mode, total, entry
ids). Billing → Record a rejection… names one, takes the client's words, and
`rejectionProposals()` reads each sentence for a rule it states (one task per entry, tenths,
a rate cap with its figure, no charge for internal conferences, the vague, clerical and travel
checks, a cap on calls, research needing approval), each proposed quoting the sentence;
`recordRejection()` marks the invoice, sends its entries back as `flagged` with
`why` "Sent back by …: …" (so they leave the bill until Fix and confirm → Save, which
`editEntry` settles), and puts the approved rules on the client's rulebook (made if none)
under "Rejection of invoice N". The next invoice for the matter says it resubmits
(`resubmits()`). A model reading the note is the same open item as rules from a document.
Not built yet: rules proposed by a model from an uploaded guidelines document or a rejection
note (needs a Kiwi route), custom DOCX templates (layouts are in `invoiceHtml.ts`/`docx.ts`),
live Outlook/Teams sources (a seed's evidence; capture's own is above).

## Welcome and tutorial

For a new person (2026-11-07). `src/shared/onboarding.ts` is pure and tested: `needsWelcome()` shows the
welcome once, on a workspace nobody has used (no entries, activity, imports, sync or firm, not a demo, and
`preferences.onboardedAt` unset; someone who used the app before it existed is never interrupted);
`TOUR_STEPS` is the tutorial (route, `data-tour` target, title, body; the Keep steps `advanceOn` the
sheet opening and closing, `stepAfter()`; billing has its own: client rules, typed and imported
entries, the Billing menu (a disabled stand-in while no firm is set up) and the Billing tab); `tutorialStretch()` is the one sample stretch the tutorial
shows. `Onboarding.tsx` holds both: `Welcome` (a sheet, five steps, its switches live: capture, titles,
Office details, start at login; connect with a token or skip; the firm for the bill (`WelcomeBilling`:
name, timekeeper, address saved through `setBilling`, then the logo fetched from the firm's website
or chosen, the same calls as Settings → Billing) or skip; finishing or skipping writes
`onboardedAt` and can start the tutorial) and `Tour` (a spotlight hole over the step's control and a
card beside it, clicks pass through; measured every 150 ms since the control moves; a step whose
control is not on screen says so). A step opens what it describes: `TourStepContext` (Menu.tsx)
carries the step id, a `Menu` whose `tourStep` it is stays open (Entries, Billing) and is spotlit
with its button above the dim layer, Settings switches to the Billing tab, the sample row unfolds
its item, and the rules step routes to the Client rules page (the New rulebook sheet when no client
has rules yet; a rulebook made there is real). The sample row (`SampleRow` in App.tsx) is the window's only:
`isTutorialID` ids never enter the workspace, its Edit… opens the real `KeepSheet` with a `keep`
override that saves nothing and says so in a toast (its Approve is disabled), and `keepStretch` refuses its ids (tested). The
small blocks shared by both files live in `ui.tsx`. Entry points: the welcome itself, Settings → Display
& data → "Learn the app", and `--route welcome|tutorial|whatsnew` for the harness.

## Billing mode

Tenths of an hour or quarter hours (2026-11-12: "seeing 1 minute 32 seconds is useless for a lawyer"). `src/shared/billingMode.ts`
is pure and tested (`billingMode.test.ts`). Settings → Billing → "Billing mode" sets `preferences.billingMode` (absent =
tenths). Time is rounded up to the increment, never under one (`billedHours(seconds, increment)`); a client's own
`time_increment` rule wins for that client (`incrementFor`). The hours are fixed at keep: `keepPreview` puts `hours` in
every `KeepInput` (before this only under a rulebook), so changing the mode never changes a kept entry, and an entry
kept before this has no `hours` and stays in tenths wherever it is read (`entryHours`, the invoice's own fallback).
The screens show work in billed hours ("1.25 hr", `hr()`/`hoursText()`: one decimal, two when the hundredths count),
never minutes and seconds: review rows (one figure), the Kept list, brief touches, the Time page's entries, groups,
days and cards, the Matters page, the Keep sheet, the retention warning. A total is the sum of its entries' hours
(`sumHours`, `hoursWithin`), so a screen adds up to the bill. Left as time, by the user's decision or because it is not
billed: sittings and items inside a row, idle, "away" gaps, Personal, the work stretches under Why this entry, and the
live "Currently in …" clock. Invoices, time sheets and the DOCX print hours through `hoursText`. Sync is unchanged:
the destinations still get captured `seconds`, never the rounded hours.

## Time by hand

A person can correct time and add what capture missed (2026-11-12: "you should be able to modify the time directly, and
add sittings"). `src/shared/manual.ts` is pure and tested (`manual.test.ts`); the controls are in `Manual.tsx`. Capture's
rules say what capture records; this is the person's own statement, marked as theirs, and it still goes through review.
- Activity → "Add time" (`AddTimeSheet`) and a matter row's "+ Add sitting" (`AddSitting`, on the row's day) call
  `addManualTime()`: a closed, pending sitting with `ownerID` `MANUAL_OWNER_ID`, app "Added by you", `endedBy` "manual".
  A matter given is the person's. The note is the sitting's title, and the row's description only when the sitting is
  a row of its own, so it never speaks for captured work it joins. `like` names a sitting of the row to join (its
  project ids and `mergeKey` are copied). Refused: an end not after the start, the future, over a day, older than
  `pendingDays()`. Never sent for a sitting summary. Time that overlaps captured sittings in a row counts once
  (`mergeAdjacent` at keep), and overlap with kept time is the Keep sheet's question, as for any row. The Time page's
  Entries → Add entry (a typed note) is unchanged, by the user's decision.
- A sitting's times are a control (`TimeEdit`, in a matter's items, a stretch's sittings and a one-sitting stretch):
  `editActivityTime()` sets start and end on a pending sitting and marks it `timeEdited` ("time changed by you" on the
  item); idle is kept only inside the new times. Not imported or calendar time.
- A review row's hours are a control (`HoursEdit` in `RowTime`): `setRowHours()` puts `billHours` on the row's first
  sitting, `keepStart()` opens with it as `hoursSet`, so Approve and the Keep sheet keep those hours; emptied, the row
  goes back to its time rounded. A kept entry's hours are the same control on the Time page and the Kept list
  (`editEntry` `hours`).
- A kept entry's Edit sheet has Start and End (`EntryChange.startedAt`/`endedAt`): one sitting takes the bounds as
  given, several are trimmed to them (`stretchSpan`), `saveEntry` refuses an overlap with other kept time or the
  future, and the hours follow the new time unless the person typed hours. The sheet is a portal on `document.body`
  (a panel's `backdrop-filter` held it inside the panel).
Schema stays 3 (`timeEdited`, `billHours` are optional).

## Search

One search bar in the top bar (2026-11-12, "a search bar to search anywhere"; settings left out by the user's decision).
`src/shared/search.ts` is pure and tested (`search.test.ts`): `searchWorkspace(w, query)` returns groups in order (matters,
To review, kept time, client rules, invoices), five hits each and a count of the rest. Every word of the query must appear,
case and accents ignored (`fold`); a title that starts with the query ranks first, then a word of the title, then every
word in the title, then a match in the details, newest first on a tie. To review rows are `inboxOf()`'s matter groups
and stretches, matched on everything a sitting says about itself (matter, description, draft, summary, document, title,
app, meeting subject and invitees, address, Office excerpt, on-screen text); Personal time, the short hops, reviewed
sittings, dismissed entries and the tutorial's sample are never found. A hit matched in its details shows a snippet
around the match (`snippetOf`, `SNIPPET_CHARS`), never one that only repeats the line under its title. Local only:
nothing goes to Kiwi. Picking a hit (`SearchTarget`) opens its screen through the App's `focus`: a matter its page (an
invoice its matter's), a review row To review with the row unfolded, a kept entry the Time page on its day, a rule the
Client rules page on it; the screen clears the focus (`onFocused`) and `reveal()` scrolls to the `data-search-id`
element and marks it for a moment. ⌘K / Ctrl+K or `/` goes to the field. Harness: `--steps "key:.page=/||type:.search
input=whitfield||key:.search input=Enter"` (the harness window has no focus, so typing is what opens the list).

## What's new

After Kiwi's card (2026-11-09). `src/shared/releases.ts` is what the What's new card (`WhatsNew.tsx`) shows:
`RELEASES`, newest first, id = the version it ships in, a date, a title and one to five items (an icon from
`RELEASE_ICONS`, a title, one plain line, optionally a `route` to open). **When a change is something a person
would notice, add an entry at the top in the same change**, written for a lawyer (what they can now do, not what
moved in the code); a bug fix with nothing visible adds none. `needsWhatsNew()` (tested in `releases.test.ts`)
opens it once per release, on this computer (`preferences.seenRelease`, set by Got it, Escape, the backdrop or an
item's link): never over the welcome (finishing the welcome marks the release seen, so a new person never gets
both), the tutorial, or a demo. "See all updates" lists every release in the same sheet. Also from Settings →
Display & data → "See what's new", the tray's "What's new", and `--route whatsnew`.

## Newsletter

App updates by email (2026-11-13: "a slightly more descriptive version of the whats new modal but over email"), sent
through Resend, which owns the list (contacts in one segment), the sending (a broadcast) and the unsubscribe link and
page; nothing of it is in the app, and the app never holds an email address. The words live with the card's: a
release's `intro` and each item's `more` in `releases.ts` (never shown on the card; an item without `more` goes out
with its one line; a release's `picture` is the main screenshot and an item's `picture` goes under that item).
`src/shared/newsletter.ts` is pure and tested
(`newsletter.test.ts`): `newsletterFor(release)` gives subject, preheader, HTML and plain text, always with an
unsubscribe link (`UNSUBSCRIBE_PLACEHOLDER`, which Resend fills per recipient). The layout is the user's pick of three
directions (2026-11-13; a time-sheet layout was built and sent first, then this one preferred): an espresso top with
the 1L mark, "What's new" and the date, the title very large with its last word in italic over a brown-gold line, and
the intro; the release's picture across the line where espresso meets cream; the items as numbered sections; one
full-width download button. Tried and dropped by the user: a row of big figures under the picture, a figure per item,
and a box saying the update installs itself. Tables and inline styles, brand colours only, no gradients for effect
(one hard two-colour split behind the picture), no shadows; web fonts where the client loads them, Georgia and
Arial elsewhere. The pictures are files in `docs/newsletter/` (not `resources/`, which ships in the installers): the
1L mark (`lawdie-mark.png`; `kiwi.png` stays for emails already sent) and each release's screenshots (`<version>-<what>.jpg`, the main one about 1100 px wide, an item's 930),
always of the demo workspace (`--demo resources/demo/manatt.json`), never a real one. A mail client reads them from this public repo (`IMAGE_BASE`, raw
GitHub on main), so they must be pushed before a send. `scripts/newsletter.mjs`
(`npm run newsletter --`, the shared code bundled by esbuild in memory): `preview [version]` writes
`out/newsletter/<version>.html|txt` with the pictures read from the folder, and needs no key; `draft [version]` makes
a draft broadcast, refusing while a picture does not answer on GitHub (`RESEND_API_KEY`,
`RESEND_SEGMENT_ID`, `NEWSLETTER_FROM`; optional `NEWSLETTER_REPLY_TO`, `NEWSLETTER_ADDRESS` for a postal address in
the footer; all read from a git-ignored `.env` at the repo root); `send <broadcast id>` sends it after "send" is typed (`--at` schedules); `contacts <file>` adds a file's
addresses to the segment and never touches a contact Resend already has, so an unsubscribe is never undone. Resend's
API has no test send: the test goes from its dashboard, on the draft. Sent by hand, not by `release.yml`. The sender
is on `updates.lawdie.ai` (verified in Resend; its DNS records are in Route 53), since `lawdie.ai` itself is not
verified there. Not built
yet: filling the segment from Kiwi's and the CRM's paired devices (the addresses are theirs), and a switch in the app.
Still unchecked on the live account: that a re-added contact stays unsubscribed and that the broadcast carries the
one-click unsubscribe header. The first send (one subscriber) landed in Outlook's Junk; cause not found yet.

## Error reports

Errors go to Honeybadger (project "Time Capture Desktop", 2026-11-06), the way Kiwi's do. The rules are
pure and tested in `src/shared/errorReport.ts`: `scrubText` (secrets, emails, ids, long hex, numbers
of 3+ digits, and the home folder → `~`), frames only from a stack, causes three deep, an allow-list
of context keys (`CONTEXT_KEYS`: source, scope, version, platform, features, install, reason), the
SDK's parsed backtrace scrubbed too, ten notices a group an hour (`createGroupBudget`). A report
never carries what was on screen: no titles, documents, paths, excerpts, screen text, matter names,
descriptions, emails or tokens. `src/main/errors.ts` is the one client, in the main process:
`report(scope, err, extra?)` always logs and sends only when the key is baked in
(`__HONEYBADGER_API_KEY__`, a Vite `define` from the release workflow's `HONEYBADGER_API_KEY`
secret), the app is packaged, and Settings → Display & data → "Send crash reports" is on
(`preferences.crashReports`, absent = on). The window never talks to the network: `main.tsx`
forwards `error`, `unhandledrejection` and a render boundary through the preload's `reportError`
(`reportFromWindow` caps the strings). `store.onError` reports a failed change that is not a
`WorkspaceError`, plus the "invalid data" one; the capture, calls, screenshots, matters, drafter and
updater catch sites call `report`; `render-process-gone`/`child-process-gone` report crashes
(not `clean-exit`/`killed`); `process` uncaught and rejection handlers are ours (the SDK's would
exit), and SIGTERM/SIGINT call `app.quit()` (the SDK's own signal listener exits the process only
when no other listener exists; ours runs the before-quit cleanup instead). A notice that fails to send waits in `userData/errors.jsonl` (`QUEUE_MAX`) and is retried
every 5 minutes. `install-id` in userData is a random per-install id, never the device token.
Bundles are not minified so frames read without source maps. Sync and feed network failures are not
reported (a laptop offline is not a bug). Proving the path without a release: build with
`HONEYBADGER_API_KEY=<key>`, run with `LAWDIE_REPORT_ERRORS=1` (sends from an unpackaged build)
and `LAWDIE_TEST_ERROR=1` (one test error 3 s after launch); `HONEYBADGER_ENDPOINT=http://localhost:8787`
points at a local server (the SDK's transport drops the port, so that case goes through fetch).
A dev build, `npm test`, the screenshot harness and demo runs have no key and send nothing.

## Calendar meetings and Teams transcripts

Opt-in (`importMeetings` "Calendar meetings", `meetingTranscripts` "Teams transcripts"; 2026-11-08), Kiwi
only. Kiwi reads the person's Google and Outlook calendars with the grants it already holds from its
Integrations page (`GET /desktop-time/meetings?from&to`, `GET /desktop-time/meetings/transcript?join_url&start&end`, the occurrence's own session: a recurring
meeting shares one join link,
`kiwi/backend/src/lib/desktopMeetings.ts`), so this app never holds a calendar token. Kiwi's Microsoft
sign-in asks for Calendars.Read and OnlineMeetings.Read; transcripts also need
OnlineMeetingTranscript.Read.All, which a firm's Microsoft admin grants once. `src/shared/meetings.ts`
is pure and tested (`meetings.test.ts`); `src/main/meetings.ts` asks every 15 minutes (and "Check now").
Only meetings ending after the switch went on count (`MeetingsState.since`). A meeting that ended is
decided once (`placed`): a call capture counted at the same time gains it (`Activity.meeting`: the
row reads as the subject and the matter request carries `meeting_with`, the other invitees); else, when
anyone else was invited, it becomes a review row (`ownerID` `calendar:google|microsoft`, `endedBy`
"calendar") for the part this computer did not count (computer time and kept time win the overlap); a
solo block does nothing. A Teams meeting with time on it is asked for its transcript every 20 minutes
for six hours after it ends; the transcript stays on the meeting and becomes `transcript` evidence (and a
source) beside the entry's `meeting` evidence, at keep or when it arrives (`attachTranscript`).
Meetings and transcripts are never synced; Kiwi's matter model sees the subject and invitees, and the
narrative drafter quotes the transcript. Zoom transcripts are not built.

## Kiwi and Lawdie CRM

Kiwi, the CRM, or both (`SyncState.targets`, one per product, 2026-09-27; before that
Kiwi only, flat — `normalizeSync()` reads the old shape). Kept time goes one way, this
computer → each target (the one thing that comes back is Kiwi's own evidence, next
section), over ONE device token: the Time page that mints it registers it with the other
product too (`POST …/devices { name, token }` on both backends). Both
answer `GET /desktop-time/hello` and `POST /desktop-time/sync` under their API base
(`https://lawdie.co/kiwi-api`, `https://crm-api.lawdie.co/api`). The wire contract is
`syncRequest()` in `src/shared/model.ts`, `cleanSyncBody()` in
`kiwi/backend/src/lib/desktopTime.ts` and `lawdie-crm/server/services/desktopTimeService.js`;
change all three. `KiwiClient` serves both; its `product` names the destination in messages. Kiwi's
`RUN_LIVE_DESKTOP_TIME=1 … desktopTime.live.test.ts` spawns `src/shared/kiwi.live.test.ts`
here against its real routes.

## Kiwi and browser time

Opt-in (`importKiwiTime`, "Bring in browser and Kiwi time"), Kiwi only, after
`docs/kiwi-and-browser-time.md`. Every three minutes `src/main/feed.ts` pages
`GET /desktop-time/feed` (the Chrome extension's segments from `browser_activities`, Kiwi's
own chat and email time from `activity_time`, and the matters the person can reach),
claims each page before saving it (`POST /desktop-time/feed/claim` → `desktop_import_claims`:
one workspace owns a source until it is reviewed; Kiwi's `/billing/rollup` and web Keep
refuse a claimed row, and a draft already rolled up from one is trimmed), then
`importFeed()` in `src/shared/feed.ts` (pure, `feed.test.ts`). An imported row is closed,
pending activity with `origin`, `originRef`, `sourceKind`, `url` and `kiwiProjectID`; this
computer's time wins an overlap (`clipImported()`, re-checked at keep; a calendar row is not this computer's
time and never clips it); a receipt per source
outlives the raw row and is reported back (`POST /desktop-time/feed/review`). Keeping
records `sourceRefs` with the kept intervals; `syncRequest()` sends them and
`kiwi_project_id` to Kiwi only (the CRM drops both), and Kiwi's sync reserves the sources
for that entry before filing it. Matters: `Project` gains `kiwiProjectID`, `kiwiAccount`,
`matterNumber`, `aliases`, `nameBy`; imported time lands on the local project that matches
by id, then number, name, alias — never ambiguously — else waits under Kiwi's name. The AI
round also asks `POST /desktop-time/joins` which local matters are Kiwi's: high confidence
joins by itself (the model's name gives way to Kiwi's and stays as an alias; a person's
name, on the project or on a row, is kept) with Undo; any other confidence waits on the
Matters screen ("Kiwi matter links"). A workspace belongs to one Kiwi account
(`feed.account`). Kiwi side: `backend/migrations/20261110_01_desktop_feed.sql`,
`backend/src/modules/desktopFeed/`. Checked 2026-10-29: Kiwi's `email` time is reading
mail inside Kiwi, not an add-in in desktop Outlook, so it never doubles this app's Outlook
time.

## History

2026-09-25: Swift/SwiftUI app built, branded, verified on macOS (see `legacy/swift/`).
2026-09-26: Kiwi sync added to the Swift app; then the user asked for every platform,
and the app was re-founded on Electron + TypeScript rather than grafted (the capture
ideas were carried over from the Swift notes, not the code). Version 0.3.0. Installers
are unsigned: macOS users click Open Anyway once, Windows users Run anyway once.
2026-09-27: Lawdie CRM became the second destination (its `057_crm_desktop_time`
migration, `/api/desktop-time/*`, Time page "On your desktop"); Settings gained the picker,
then "Both" with one token registered on both sides at pairing.
2026-09-28: the inbox reviews stretches (sittings on one document grouped, 15-minute gap,
one entry with `sittings`), after "too many entries a user needs to manually accept".
Servers honour the entry's `seconds`. Version 0.6.0.
2026-10-15: Kiwi names matters; the inbox shows one row per matter per day (see Matters).
2026-10-19: macOS releases are signed with one self-signed certificate
(`scripts/mac-signing-cert.sh` → `MAC_CERT_P12`/`MAC_CERT_PASSWORD`, loaded in
`release.yml`), because ad hoc builds lost Screen Recording and Accessibility on every
update while System Settings still showed them on. Screen Recording is asked once a run
(`screenRecordingAttempt()`), never every minute. Version 0.7.1.
2026-10-21: the app updates itself (`src/main/updater.ts`, electron-updater against this
repo's GitHub Releases: checked 30 s after launch and every 4 hours, downloaded in the
background, installed on restart; failures are logged, never shown). `release.yml`
attaches the `.zip`s, `latest*.yml` and block maps it reads. The Mac updater installs only
an update signed like the running app, so it depends on the one certificate above. The
main bundle is an ES module: import electron-updater by its default export. Version 0.8.0.
2026-10-22: after the beta user's hour-long Teams call came out as seconds and reading in
Word as minutes, capture stopped ending at idle (the window in front counts while it is in
front) and a call counts in the background: `native/mic-users` (Core Audio's process list,
macOS 14.2+, built beside screen-text) and the Windows microphone registry say who is
recording; `src/main/calls.ts` asks every sample, and while a call app records, capture.ts
observes the call instead of the window in front, so the minutes are never counted twice.
The same day: unnamed mail (`MAIL_OWNER_IDS`) is one stretch per app rather than one per
message, which had sent an hour of Outlook into the short hops; and a matter whose whole
day is under `NOISE_SECONDS` joins the short hops ("brief touches") instead of a row.
Version 0.9.0.
2026-10-23: a blank title ("" with titles on) in the same app no longer splits a segment
(Finder flickered "Downloads" → "" every sample); titles off stays null. Rows of several
sittings say "between 12:17 and 12:33", since their time is less than the span
(`spanLabel()`), and durations under ten minutes show seconds. Version 0.9.1.
2026-10-25: "Personal" (`PERSONAL`) is the one reserved matter, after a football pool landed
on a legal matter: Kiwi's prompt offers it, a person sets it with a row's Personal button;
`inboxOf()` lists it apart (`personal`), `keepStretch()` refuses it and `syncRequest()`
leaves it out. "Not personal" sends an item back to review.
2026-10-29: Kiwi and browser time come into the inbox (section above): the plan was
reviewed and built in Codex 2026-10-26–28, then finished, tested and documented here.
Version 0.10.0.
2026-11-02: after the Oct 23 update installed unnoticed and macOS dropped Screen Recording
for six days (no titles, no screen details): an update downloads in the background but
installs only when the person presses Install (window callout, sidebar, tray, a
notification; `autoInstallOnAppQuit` off). A permission a switched-on feature needs and
lacks (`AppState.missing`, checked every 15 s in index.ts) shows a callout that cannot be
dismissed, a sidebar line and a tray item, and once a run a notification and the window.
Text is larger, and Settings → Display offers Standard/Large/Larger (`textSize`, the
window's zoom), after "unreadable at distance" on a laptop.
2026-11-03: screenshots, opt-in and local only, kept with entries (see Screenshots). The
"no screenshots" promise in Settings now reads "unless you switch them on".
RingCentral Meetings (a Zoom build, `us.zoom.ringcentral`) counts as RingCentral. Version 0.11.0
(0.10.0 was never tagged; its changes ship here).
2026-11-04, after the beta user's review: a sitting says where the time went next
(`endedTo`, the app's name: "switched to Outlook", "went to Google Chrome", never a title
inside the browser), and the site when Kiwi's browser time began as it ended
(`siteAfter()`/`endedText()`). Ten minutes without mouse or keyboard input is flagged
"idle" on the row (fixed, no setting; a call is never idle) and the Keep sheet offers
"Leave out … idle". A review row can be renamed in place (pencil; `describeActivities()`, the
activity's `description`): the person's text wins over the AI draft, is never drafted
over, and is what the Keep sheet starts from. A matter row's name renames the matter
everywhere (`renameMatterNamed()`: its project if it has one, else its activity). New time
that starts within 24 hours (`MERGE_WINDOW_MS`) of a kept desktop entry on the same
matter, or with no matter the same document in the same app (`keptMatch()`), is asked
about in two places: on its row in To review ("Add this to your kept entry …?", the row's
buttons become Keep separate / Add to entry) and under the entry in Kept ("New since").
Add to entry (`mergeIntoEntry()`): the entry is deleted, so the destinations are told, and
its sittings come back with the new ones as one row (`mergeKey`) to be kept again. Keep
separate (`separateFrom`) is never asked again. The Keep sheet keeps the captured bounds
exactly unless the times are edited (`keepBounds()`). Version 0.12.0.
2026-11-04, later: `manatt-narratives` (Meeth, 17 commits from 0.8.1) merged into main: billing
(section above). Resolved by hand: main's version, Install-on-press updater, callout, text sizes,
idle/merge/screenshot rows and Keep sheet kept, with the branch's rules check, hours and codes
added to the sheet; the branch's narrative `SourceRef` renamed `NarrativeSource` (feed.ts owns
`SourceRef`). Tests 162.
2026-11-04, later: billing for a person. Settings → Billing (the firm), matter number, bill-to
and code set on a matter, and an Invoice sheet (matter, period, rules) in place of "the day
shown"; the logo fetched from the firm's website. Tested: an invoice PDF made from a scratch
workspace through the sheet (`billing.test.ts` covers the model). The 0.12.0 Install path was
proved on this Mac the same day: a signed local 0.12.0 updated to a signed local 0.12.1 from a
local server in 3 s (ShipIt log); 0.11.0 hung because the fix shipped after its tag.
Same day: client rules made in the app (rulebook and rule sheets on the Client rules page; a
rulebook made here also checks entries at keep). Settings in four tabs.
Same day: "Why this entry" for entries kept from capture (work, sources, evidence, reasons).
Same day: bill rejection (invoices remembered; a client's note sends entries back and proposes
rules). The harness types into a textarea too.
2026-11-05: Codex's fixes (review decisions kept, billing workflow regressions; `review-regressions.test.ts`).
Version 0.13.0 (schema 3; the first build that reads a version 3 file). Tests 202.
2026-11-06: review rows take a matter. "Add a description" on a matter row without one; a Matter menu
on every row and item (known matters, No matter, New matter… in place); a name that is already a
matter's merges into it; toasts say what a move or merge did and the target unfolds; each item inside
a matter says what the work was (`describeItem`). Version 0.14.0. Tests 204.
2026-11-06, later: errors go to Honeybadger, project "Time Capture Desktop" (section above), opt-out in
Settings. Version 0.15.0. Tests 211.
2026-11-06, later: GitHub retired the `macos-14` runner label (jobs cancelled at start: "configuration
'macos-14-arm64-us-default' is not supported"), so 0.14.0 and 0.15.0 shipped for Windows and Linux only;
both workflows moved to `macos-15`. Version 0.15.1 is the first Mac build since 0.13.0.
2026-11-07: a welcome for a new person (five steps: switches live, connect or skip, the firm and its logo
for the bill) and a tutorial that walks the real screens with a sample stretch that is never saved, billing
included: client rules, imports, time sheets and invoices, the Billing tab (section above). Both verified through the harness
on an empty workspace and on one with history. Tests 216.
2026-11-08: calendar meetings (Google and Outlook) and Teams transcripts through Kiwi's own grants (section
above), verified end to end against a stand-in Kiwi: a Teams call named by its meeting, a conference-room
meeting as a row less the Word time, the transcript under Why this entry. Tests 224.
2026-11-09: a What's new card, after Kiwi's (section above): once per release after an update, every release
under "See all updates", notes written for a lawyer and kept in `src/shared/releases.ts`. Version 0.16.0
(calendar meetings and Teams transcripts ship here too). Tests 229.
2026-11-10: version 0.16.1 asks Kiwi for a Teams transcript by occurrence. Then the audit's top gaps
(`edge-cases.test.ts`): a workspace started fresh beside screenshots never deletes them (`screenshotsToDelete`,
`.kept-before` in the folder); a reconnect keeps unacknowledged deletions (`carriedDeletions`); Kiwi's matter
number fills an empty field only; suggested, flagged and dismissed entries do not sync (`syncableEntry`); the
lock screen is never work; editing a Keep end across midnight picks the day nearest the captured end; calendar
rows no longer clip imported time; a matter name two Kiwi matters share links neither; the first rate on a
matter fills its unbilled $0 entries. Tests 240.
2026-11-11: the audit's second batch (`edge-cases.test.ts`, `src/main/workspace.test.ts`): an excluded call app is no
call (`activeCall(recording, excluded)`, `excludedCallApp`); fast user switching ends capture; newer browsers
(Dia, Comet, Orion, DuckDuckGo, Zen, LibreWolf…); screenshots need the permission, time out, and are of the window
still in front, and an entry's go after 90 days; typing "Personal" as a row's matter is the Personal button (the
Matters page refuses it as a name); daily backups; a lock from before a restart never blocks; a save's leftovers
go; the Keep sheet says which time is missing. Checked and left: a clock set back already ends the sitting at
its last good moment, and renaming a matter keeps making its rows the person's (a join must not rename them).
Version 0.16.3. Tests 251.
2026-11-12: sitting summaries ("just some AI summary from what you captured for that sitting"): a line per sitting from
Kiwi's model, reading one screenshot of it when screenshots are on (Matters, Screenshots). Kiwi gained
`POST /desktop-time/summaries` and images in `completeText` (Gemini only). Verified against a stand-in running Kiwi's
own cleaners: the Word and Preview sittings went with a 960 px screenshot, the excluded app and the 30 s sitting did
not, the untitled Preview sitting was named and drafted from its line. Tests 261.
Same day, version 0.17.0 shipped it. Then, after reading Billables.ai's timekeeping page (their main screen is a list of
finished entries approved in bulk): unreviewed time waits until it is reviewed (Retention: never removed by the
retention setting, 90 days at most, a warning a week ahead) and review rows read as the entry they become, with
Approve and bulk approve on the Keep sheet's own logic (`src/shared/keep.ts`, Matters). Planned by Opus, built by two
Fable agents in parallel worktrees, merged here. Tests 290.
Same day: a search bar across matters, time to review, kept entries, client rules and invoices (section above), in 0.18.0.
Verified through the harness on a scratch workspace: each kind of result opens its screen. Tests 301.
Same day: idle options 1, 6, 12, 15, 30, 60 minutes (a value saved before stays listed), and the billing mode (section
above), also in 0.18.0. Tests 307.
Same day: time by hand (section above): hours and times changed in place, Add time and Add sitting, all through review.
Verified through the harness on a scratch workspace. Tests 317.
2026-11-13: an app-updates newsletter through Resend (section above): the email from the release notes, a preview, a
draft, a send and a contacts script. The preview was looked at in Chrome. Later the same day: the sending domain set up, a first send to the one subscriber, and the email redesigned with the kiwi and screenshots (a time sheet first, sent once; then the espresso layout). Tests 326.
2026-11-13: a user's window stopped answering clicks after a restart (LAW-1403). Found: `importedRemaining()` checked every imported
sitting against every other interval, and Approve asked it once per review row, so with unreviewed time now waiting 90 days a
workspace of 4,400 sittings took 4 s per feed page in the main process and 15 s per save in the window. It is now a sorted pass
(`Taken` in feed.ts, 21 ms and 59 ms on the same file) worked out once per screen. Recreated in the app on that file (the window held for 11 s in 0.18.0); the user had the import on and thousands waiting. Version 0.18.1.
2026-11-15: the same user still found 0.18.1 slow. Measured on the 4,400-sitting file with capture on, over the DevTools protocol
(`--remote-debugging-port`, a `longtask` observer): Activity drew all 936 review rows (28,000 elements) again once a second for the
window's clock and again at each 5 s save, so the window was blocked 15% of the time and a click took 110–230 ms. Now: the Activity
lists are drawn `PAGE_ROWS` (50) at a time with "Show 50 more" / "Show all" (`ShowMore`; a search hit past the page extends it, and
Select / Approve selected act on the rows drawn); `ActivityView` is `memo` and "Currently in …" counts on its own clock (`Elapsed`),
with `notify` and the screen's other props kept stable so the once-a-second tick never reaches it; and `createSharer()` in
`src/shared/state.ts` (tested, `state.test.ts`) hands the window the unchanged parts of each new workspace as the objects it already
had, so a save that only moved the sitting in progress works nothing out again. After: 1,800 elements, no long tasks in 30 s, a tick
18 ms, the To review tab 38 ms. Left as it is: the main process still copies, checks and writes the whole file at each 5 s sample
(about 60 ms on that file), and Matters and Time still follow the clock (short lists there). Tests 329.
2026-11-16: Honeybadger got "Cannot parse releases feed … net::ERR_TIMED_OUT" from the updater: a check that never reached
GitHub. The updater now only logs those (`isNetworkError()` in errorReport.ts, tested), as sync and the feed already do. Tests 330.
Same day: version 0.18.2 ships both, with a What's new entry for the lists drawn 50 at a time.
Same day: version 0.18.3 guards repeated Install requests while macOS prepares an update, and removes a failed
attempt's restart callback before retrying. Honeybadger's "The command is disabled and cannot be executed" pointed
to Squirrel's preparation check; overlapping Install requests could start that check twice. Covered by seven updater
tests, including failure/retry and Windows/Linux paths. Tests 337.
The 0.18.3 release exposed a publishing race: Linux made it latest before Windows had passed its timing test,
so Windows updaters requested a missing `latest.yml`. The release workflow now collects each platform's build
as an Actions artifact, checks all installers and matching manifest versions, uploads a draft, then publishes
only after all three builds and all uploads succeed. A failed build leaves the previous stable release in place.
2026-11-17, after a user's 11/16 feedback: a review row on no matter has a pencil beside "No matter" that names it in place
(`useMoveToMatter`, shared with the Matter menu: an existing name joins that matter, "Personal" is the Personal button);
New matter… is the Matter menu's first item; a menu near the left edge opens rightwards (`from-left` in Menu.tsx, the
Select menu had hidden under the sidebar); a row with the kept-entry question keeps Personal and Dismiss; kept entries
have Copy (on the Time page the applied lines' narratives, one per line, else the entry's description; `copyText` through the main process's clipboard) and a matter's heading on the
Time and Matters pages has Copy for its number and name, both selectable; a row's description pencil opens a textarea that grows to the whole text (`Editable multiline`). Version 0.18.4.
2026-11-18: the Keep sheet always has Hours (before, only under a client's rulebook), after the same user: "I'd rather override
the 0.1 and put in what I want to bill rather than do time math". Typed hours are `hoursSet` and are kept as typed (the
captured times stay); emptied, the box goes back to the captured time rounded. Tested in `keep.test.ts`, kept through the
harness on a scratch workspace (1.5 hr on a 4-minute sitting). Harness note: a `type:` step splits at its first `=`, so its
selector must not contain one (`input[type=number]` typed into the Start box instead). Version 0.18.5.
Same day: Edit… no longer means keep ("why does edit have keep time that approves it"). The sheet (heading "Edit time") has
Cancel, Save and Approve (was Keep time). Save (`saveRow` in KeepSheet) writes back onto the pending row through the
existing calls: `describeActivities`, `setRowHours`, `editActivityTime` (one sitting, not imported or calendar), and
`setMatter` last (an existing name joins it, "Personal" is Personal); billable, idle left out, codes, a rate and trimming
several sittings exist only on an entry, so the toast names them as applying at Approve. The tutorial's sample saves
nothing. Verified through the harness: typed 2.0 and Save left the row pending with `billHours` 2 and no entry.
Same day: icons for the repeated buttons ("the buttons with text are getting crowded"): `Icon` in ui.tsx (edit, dismiss,
copy, check, trash; 16 px line icons), `icon-btn` buttons keep their words as title and aria-label. Review rows: Dismiss
and Edit… are icons; Matter ▾, Personal (kept as a word by the user's decision) and Approve keep their words. Kept entries
(Time page, Kept list): Copy (a tick once copied), Edit and Delete. A matter heading's Copy and Copy name stay words.
2026-11-18, later: private apps are picked, not typed ("you should be able to select applications, not type them in that weird
format"). Settings → Capture lists each excluded app by icon and name (`excludedApps()`, ids for the other platform hidden, an id
nothing names shown under its guessed name) with Remove; Add apps… opens a sheet (`PrivateApps.tsx`): the apps used (most time
first) and every installed app, searchable, ticked several at a time, plus Choose an app file…. `src/main/apps.ts` lists them once
a run (macOS: the Applications folders' Info.plist through `plutil`; Windows: Start menu shortcuts; Linux: .desktop files); a Mac
icon is Quick Look's thumbnail (`getFileIcon` gives a bundle the generic one). Browsers, this app, the lock screen and manual or
calendar time are never offered. The setting is unchanged (`excludedOwnerIDs`; a path is stored as its file name, `exclusionID`),
so capture is untouched. Tested in `appExclusions.test.ts`; seen through the harness on a scratch workspace.
2026-11-18, later: packaged builds are hardened against reverse engineering and tampering. electron-builder's
`electronFuses` flips the Electron fuses (runAsNode off; NODE_OPTIONS and `--inspect` off; onlyLoadAppFromAsar and
embeddedAsarIntegrityValidation on), so the binary cannot be driven as a generic Node runtime and the app refuses a
tampered or swapped `app.asar` (macOS and Windows; the integrity fuse is inert on Linux/AppImage). electron-builder
re-signs after flipping (macPackager: addElectronFuses → signAfterPack), so the self-signed-cert updater still installs.
Not obfuscation: Honeybadger frames (`src/main/errors.ts`) and the renderer are unchanged, by the user's decision after a
trial of a JS obfuscator showed it only hid strings at a level that destroyed the frames and bloated the renderer ~19x.
`grantFileProtocolExtraPrivileges` stays on (the production renderer loads over `file://`). Verified end to end: a
fused+signed build updated to the next fused+signed build from a local feed with native Squirrel accepting the signature;
the Linux AppImage and a real Windows `electron.exe` carry the fuses too. `LAWDIE_UPDATE_FEED` (env, inert in production,
like `LAWDIE_USER_DATA`) points the updater at a local feed and prints the outcome for that test. Version 0.18.7.
2026-11-21, after a user's feedback (LAW-1497): Activity → Kept groups entries by day and then matter, as the Time page does
(`keptByDay` + `matterGroups`; the row drops the matter and day its headings carry). A merge is never silent: Add to entry
(`useAddToEntry`, from Kept's "New since" and a review row's kept-entry question) and folding into the day's email entry in
the Keep sheet each show a toast naming the entry. Then the actual report: a row renamed to a matter with time kept that
day kept a second entry silently when its time was earlier, and asked when later (`keptMatch` looks back only). Now, by the
user's choice ("merge automatically"), `sameDayEntry()` (model.ts: same matter, same local day, from this computer, confirmed,
not invoiced, not kept separate) is the entry, and `keepOrMerge()` (keep.ts; Approve's `approveRows` and the Keep sheet's
`keepActivity`) folds into it: hours added, narratives joined (`joinNarratives`), the entry's billable choice, rate and
codes kept. Such a row is not asked "Add to your kept entry?" (that stays for time across midnight); it says "Approve merges
this into …", and Approve's toast (or the Keep sheet's) says what it merged. Renaming a row into another matter shows no toast,
by the user's decision ("just when you hit approve"); the pencil's old "merged into" toast went with it. A client's rules finding still opens
the Keep sheet first. Tested in `keep.test.ts`; renamed and approved through the harness on a scratch workspace. Version 0.18.8.
2026-11-22, same ticket: the Matter menu is a search box over every matter to switch to, and New matter… left it ("it should
just show all the options to switch to … replaced with a basic search"). Seen through the harness with eight matters.
2026-11-22, same ticket: sittings say what they were ("it should be like switched to excel - summary"). Office reads what is
on screen (above), on-screen text keeps its latest read, and a summary sees up to three screenshots spread across the sitting
(`summaryShots`, `SUMMARY_SHOTS_PER_SITTING`; the body sends `images` and, for an older Kiwi, `image`). Each sitting reads
"Switched to Excel — ✦ summary", else the text read, else a hint naming the switches in Settings → Capture that would say
(`sittingLine`, `captureHint` in matters.ts; `SittingLine` in App.tsx), with its screenshots under it; a screenshot opens
large in the app (`ShotViewer`: ← →, Escape, Open in viewer). "switched to <next app>" left the item's facts (the next
sitting's line says it); other endings (browser, lock, calendar) stay. Kiwi's summary prompt (`desktopSummaries.ts`, Kiwi
`lawdie-main`) asks for specific lines, 20 words, and takes `images` (at most three a sitting,
20 a request). Seen through the harness.
2026-11-28, from Honeybadger (165 "Could not reach Kiwi … timeout" in matters on 0.18.8): the trace's line was `client.joins()`,
the first call of the AI round, so a Kiwi that hung on `/desktop-time/joins` past the 120 s timeout stopped every round before
summaries, naming and drafts (one install had 1,940 pending sittings, 665 summarised). Joins now fail on their own: the round
goes on, and joins wait `JOINS_RETRY_MS` (6 h) before they are asked again; a disconnected computer still stops the round. A
transport failure (`KiwiFailure` "transport": offline or timed out) in joins, summaries or the round is logged, not reported,
as sync and the feed already do. Tested in `src/main/matters.test.ts`. Kiwi's side (why joins hangs) is not looked at yet.
Same day: a screenshot of a window macOS does not offer or gives back empty (`not-found`, `empty`: full screen, another
Space) is logged, not reported (9 Honeybadger notices across 0.17.0–0.18.8, nothing to fix); a timeout or thrown error is still reported.
Same day, seen live on this Mac (0.18.7, Honeybadger 23:27 UTC): 11 s after launch the token decrypted to garbage and went out as
the Authorization header ("Cannot convert argument to a ByteString … index 12 … 65533", the same on Nov 22), while a sync five minutes
later read it right. `TokenFile.load()` now returns null for anything but printable ASCII (tokens are `ldt_` + base64url), so the round
waits for the next try. Tested in `src/main/sync.test.ts`. A 502/503/504 from GitHub on an update check is a network failure (`isNetworkError`). Version 0.18.11.
2026-12-04, from a user: Approve asked for a description even when the time was merging into an entry that already had one.
A row with no description of its own that has a `sameDayEntry` now approves: `approveCheck` checks and keeps it under the
entry's description (`joinNarratives` adds nothing, so the entry's stands, hours added), and "no-description" is only for a
row that would be an entry of its own. The Edit sheet opens such a row with an empty Description ("Leave empty to keep “…”",
no longer the document's name, which Approve would have joined on) and Approve there accepts it empty. Tested in
`keep.test.ts`; both paths approved through the harness on a scratch workspace. No What's new entry yet: add one with the release.
Same day, from the same user: the Matter menu's top result was covered while typing. The search box takes the focus when the
menu opens, and `tips.ts` shows a focused control's `title` as a bubble under it, which is where the first result sits. The
search box and the results in `MatterSearch` have no `title` now (the box's words are its aria-label), and any key hides a
tooltip (before, only Escape).
Same day, from the same user's notes: Matters has New matter (`NewMatterSheet` in App.tsx → `addProject()` in model.ts: name,
and optionally client, rate, number; refused for no name, "Personal" or an open matter's name; `Project.createdAt`; its page
opens next), so a matter can exist before any time is kept on it and is in every row's Matter menu. And matters are listed in
an order the person picks, "Most recent" (the default), "A–Z" or "Most used" (`src/shared/matterOrder.ts`, tested in
`matterOrder.test.ts`: `matterUse()` is when time was last approved on each matter (since 2026-12-16: the kept sittings' `reviewedAt`, the end of the work for an entry with none left; before, its last work, waiting time included) and its kept plus waiting time, `orderMatters()` sorts by it,
ties and matters with no time by name): one preference (`matterOrder`) set from the Matters page or inside the Matter menu
(`MatterOrderPicker`), for both. On the Matters page "Most used" puts the time in the range shown first, so the list agrees
with its Tracked column. Before, the page was by time in the range and the menu by name. Schema stays 3 (both optional).
Seen through the harness. No What's new entry yet: add one with the release.
Same day, from the same notes ("blank/empty captures … maybe system overload at ~920 entries; the system should handle normal
attorney load"): not reproduced, and nothing found that blanks a screenshot under load (a browser is never pictured, by rule).
What was found and fixed is the AI round (`src/main/matters.ts`), which is what fills a row in: a batch Kiwi could not answer
threw out of the whole round, was asked again unchanged 30 minutes later, and nothing behind it or after it (drafts after
matters) was reached, so with a long backlog rows stayed without a summary, matter or description. Now each stage fails on its
own (`Matters.stage`); a batch that is too much for Kiwi (`tooMuch`: a timeout, 500/502/504, 413) is asked again at half the
size down to `MIN_BATCH` (summaries 5, matters 20, drafts 5) and the smaller size stays for the run; one that fails at the
smallest size is set aside for the run so the next is asked; offline ends that stage only; a disconnected computer still ends
the round. Drafts clear a backlog like summaries do (up to 40 requests on the first round of a run, then 5).
`matterRequest(w, batch, skip)` and `draftRequest(w, skip, batch)` take the size and what to skip. Tested in
`src/main/matters.test.ts`. Still open: confirm on the user's computer what the blank rows are (a picture of one, or the log).
Same day, from the same notes ("the system can't distinguish non-billable admin from firm-billable admin"): **Non-billable
admin** (`ADMIN`, `isAdmin()` in model.ts; tested in `admin.test.ts`). A review row's "Non-billable admin" button replaced its
Personal button (the user's decision; Personal is now the last item of the row's Matter menu, and typing it as a matter still
works). The button (`AdminButton` → `keepAdmin()` in keep.ts) keeps the whole row as an entry marked `admin`: on no matter,
`billable` false, rate 0, no codes, under the row's description, a draft, or what it was in (no matter or description is
needed). `saveEntry()` holds the rule: an admin entry can never be made billable, and one given a matter in its Edit sheet
stops being admin and is ordinary time from then on. Its name typed as a matter in the Edit sheet keeps the row the same way;
the name is refused as a matter's (`addProject`, `updateProject`, `setMatter`, `renameMatterNamed`). Never out: `entriesCsv()`
drops it, `billable()` in invoice.ts already needs a matter (so no time sheet or invoice line), `syncableEntry()` drops it
(the user: "do not sync them"), and it has no Copy button, on the Time page or in Kept. Shown: its own "Non-billable admin"
group on the Time page and in Kept (`matterGroups`, after the matters and "No matter yet"), a tag on the entry, a line on
the Matters page apart from "No matter" (`statsFor(…, admin)`), counted in tracked hours and never in billable. Work done for
the firm that the firm is billed for is an ordinary matter. Schema stays 3 (`admin` is optional).
**Not built, by the user's decision ("leave the AI suggest off for now"): Kiwi's model proposing Non-billable admin** the way
it proposes Personal (internal chats, routine admin). `applyMatters()` drops the name if a model ever answers with it. Doing
it means offering the name in Kiwi's prompt (`kiwi/backend/src/lib/desktopMatters.ts`) and deciding what a suggested admin row
looks like before a person confirms it. Seen through the harness. No What's new entry yet: add one with the release.
Same day, the user again ("I said to REPLACE Personal so REMOVE it"): Personal is gone as something a person or the model can
choose. No button, no Matter menu item; `setMatter` and `renameMatterNamed` refuse the name, and `applyMatters` leaves time a
model calls "Personal" on no matter (Kiwi's prompt still offers it: `kiwi/backend/src/lib/desktopMatters.ts`, not changed
from here). Time not for a client is dismissed, or kept as non-billable admin. Only what was already marked personal is left
as it was: it still lists apart with "Not personal", is still never kept or synced (`isPersonal` stays for that), and goes
when it is reviewed or expires, so nothing a person called private starts syncing because of an update.
Same day, a user's Kiwi sync had failed for a week ("Kiwi sync failed"; the exact reason was never seen, and the user's file was
not to hand, so the cause on that computer is **not confirmed**). What the code showed: every sync sent every sitting within
retention and every entry ever kept, every minute, 500 a request, and one request that failed (past the 30 s limit as kept
entries piled up, or one item the server could not store) failed the whole sync for good. Now (`src/shared/syncPlan.ts`, pure,
`syncPlan.test.ts`; the loop in `src/main/sync.ts`, `sync.test.ts` against a stand-in server): a sync sends only what that
destination has not taken as it is now (`SyncLedger`: item → fingerprint, in `sync-sent.json` beside the token, ids and hashes
only, cleared at connect and disconnect; an item from the last week goes again once a day so the server can match it to a
matter opened since), 200 sittings or 50 entries a request, at most 40 requests or 50 s a run, the rest a minute later. A
request the server cannot take (timeout, 409, 413, 422, 500, 502, 504) is halved until one item is alone; that item is set
aside for 6 hours or until it changes and named in the target's error ("Everything synced except the entry “…” of Dec 3"),
while the rest goes through. Nothing is set aside when the server does not answer hello either (it is down), and a 401 or
being offline stops at once as before. The wire contract is unchanged (both servers upsert on the app's ids and never read
absence as deletion; read in Kiwi and the CRM, neither changed). The top bar shows the whole error as its tooltip.
`syncBatches()` in model.ts is no longer called by the app.
Same day, a user: "Add to entry" merged with the prior day's entry; time is kept day by day and **never aggregated across
days**. `keptMatch()` offers only an entry of the row's own local day (the 24-hour window of 2026-11-04 no longer reaches
back over midnight), `mergeIntoEntry()` refuses another day's entry, and a row merged across days by an older version is
listed one row per day (`inboxOf`, `stretchesOf`). Left as it was: one unbroken sitting that runs past midnight is one entry
on the day it started. Tested in `model.test.ts`.
Same day, a Codex review of the day's commits (two read-only workers) found six bugs, all fixed and tested. Sync: a slow
server made each run try 50, then 25, run out of time and start again at 50 for ever (`Sync.largest` now keeps the size
that was too much for the run of the app, doubling back after a clean run; only a timeout, 413, 502 or 504 lowers it, not a
500 from one bad item); "synced" was said with requests still queued or nothing landed (`lastSyncedAt` only when the queue
is drained; a run where nothing landed is a failure); a set-aside item's warning was cleared by the next quiet sync
(`refusedLine()` stands until the item is taken or gone); an entry sent while its sitting was refused was never sent again
when the sitting landed, so Kiwi never filed it on the sitting's matter (an entry's fingerprint says whether its sitting
has landed). Non-billable admin: Add to entry could reopen an admin entry as billable matter time (`keptMatch` never offers
one, `mergeIntoEntry` and `foldInto` refuse one), and the sittings an admin entry was kept from still synced (`syncRequest`
leaves them out). "Most used" counted a waiting sitting's span rather than its time.
Same day: version 0.18.12 ships all of the above, with a What's new entry. Tests 400.
Same day: 0.18.12's release build failed on two Add-to-entry tests whose sittings crossed midnight in UTC (the build servers' zone); nothing was published. The tests now stay on one day in any zone, and the release is 0.18.13 (the v0.18.12 tag stays on the failed commit). Before a release, run `TZ=UTC npm test`.
2026-12-07: version 0.18.14 ships chronological ordering, sitting readability/screenshot fallback/scaled summaries/Office 365 & save signals, compose-only desktop mail + optional delegated email chaining, Activity date-range filtering, all-time matter billing, suppression of contextless entries, and Codex review fixes across desktop and Kiwi.
2026-12-09: version 0.18.15 prepared (not pushed or tagged): the browser extension bridge (Screenshots → Browser extension bridge) with a Codex review's five findings fixed (private-app exclusion, receipts that outlive the row, call time subtracted, inbox files kept when a save fails, `XDG_CONFIG_HOME` on Linux), tests beside them in `extension.test.ts`, `feed.test.ts` and `nativeHost.test.ts`, and a What's new entry. The build, typecheck and tests could not be run in the session that wrote this (npm needed an approval nobody was there to give): run `npm run build && npm run typecheck && TZ=UTC npm test -- --no-file-parallelism` before the release.
2026-12-16 (on main, not released): a row's description follows its sittings ("Matter description doesn't auto-update when sittings are removed or moved"). A row is not stored: it is whichever pending sittings are together now, and its description is on those sittings, so one written for ten stayed on the seven left and went with the three that moved. Each writing now records what it was for (`Cover` in model.ts: one id and how many sittings it was put on; `Draft.of` from `applyDrafts()`, `Activity.described` from `describeActivities()`; both optional, schema stays 3, a description from before is taken as whole). `draftOf()` says a row's draft is stale when it holds fewer of the draft's sittings than it was put on, or sittings carrying another draft; a stale draft is not the row's (`descriptionOf()`, `inboxOf()`/`stretchesOf()` give none, so it is not shown, searched or approved as written) and `draftRequest()` asks for the row again, beside the quarter-growth rule. No path that takes a sitting out of a row (move, dismiss, keep, retention) clears anything: the one check sees them all. `Matters` (main) listens to the store and runs a round `REDRAFT_AFTER_MS` after the last change when `staleRows()` differs from what it last asked. The person's own words are never dropped: they stay with the row holding at least half of their sittings, with `left` (the row says "N sittings are no longer in this row since you wrote this" and offers Redraft, which clears them); the few that moved do not take the words along. The row says "Updating description…" only with AI suggestions on and Kiwi connected; otherwise "Add a description". Tested in `model.test.ts` ("a row's description after its sittings change"). Seen through the harness.

2026-12-16, pages are where they were left: a page's own choices (Time's range, Activity's tab, period, order, rows drawn and rows unfolded, Matters' range, open matter and archived toggle, Settings' tab) are held with `useKept` (src/renderer/src/ui.tsx) instead of `useState`, so they outlive the page for the life of the window. App.tsx records each route's scroll position as it scrolls and puts it back on return; the client rules page still opens from the top. A new page-level filter should use `useKept` with a name of its own.

## Report a problem

2026-12-22 (LAW-2192), after Kiwi's: the sidebar's "Report a problem" and the tray's "Report a problem…" (`--route report`) open
`Report.tsx`: a kind (`PROBLEM_CATEGORIES`), what happened, and an optional picture. "Snip the window" goes as in Kiwi: a bar
first (the person may open any screen; the draft waits), then Snip lays a layer to drag a box on, or "Whole window". The
picture is taken by the main process (`captureSnip`, `webContents.capturePage`, zoom-corrected, PNG under `SNIP_MAX_BYTES`)
while `html.snip-mask` (styles.css) makes all text transparent, paints each element holding text as a grey bar
(`data-snip-text`, set for the capture and removed after) and flattens images, canvases and video to grey: layout,
colour and icons only. The main process sends (`sendProblemReport`; the window never talks to the network) what the
person wrote, the picture, the version, platform, OS release, screen and the Kiwi account email when connected
(`problemPayload()`, tested in `problemReport.test.ts`) to the problem-reports Lambda (`PROBLEM_REPORT_URL`), which emails
it to abhinav@lawdie.ai from reports@reports.lawdie.co (SES, us-east-1) with the picture attached and Reply-To set to the
account. The Lambda is `infra/problem-reports/` (`handler.py`, tests in `test_handler.py`, `deploy.sh` creates or updates
it: role limited to that SES identity, 365-day log group, Vanta tags, two at a time at most, a public function URL; the
recipient is fixed in the function, never taken from the request; a report must carry the app key `PROBLEM_REPORT_KEY` in
`x-lawdie-key` (the function holds its hash, set by `deploy.sh`; 0.19.0 sends none and is refused); at most `HOURLY_MAX` (20) reports an hour per container,
then 429).
2026-12-31: once the email is sent, the Lambda also files a Linear ticket, best effort. The Linear API key is a SecureString in
Parameter Store named by `LINEAR_KEY_PARAMETER` (`/lawdie/time-capture/problem-reports/linear-api-key`, put there by hand;
`deploy.sh` never reads it); with the variable unset, or no such parameter, nothing is filed and nothing is logged. The
ticket goes to the team `LINEAR_TEAM_KEY` (default LAW) as "Time Capture problem: <kind>: <first line>" (80 characters),
labelled Problem report and App / Desktop Time (looked up by name, never created; a missing one is logged and the ticket
filed without it). The key is read once per container; the team and the labels are kept only once every label is found
(otherwise looked up again on the next report). The body is the category, what the person
wrote, version, platform, OS and screen, a line saying a picture went with the email (the picture stays in the email,
never on the ticket), and the account last, under Reporter. A failure in Parameter Store or Linear is logged by its class
and status only (never the key or the report), is not remembered, and the app still gets 201. `deploy.sh` grants
`ssm:GetParameter` on that one parameter (the default aws/ssm key needs no `kms:Decrypt` grant) and sets the timeout to
30 s (SES, Parameter Store at connect 2 s / read 3 s with one attempt, and two Linear calls of 4 s at most); the ticket is
skipped, and logged, when under 9 s remain on the Lambda context.
2026-12-31, on main, not released: four things from the Time Capture meeting. **Times that say something**: a row's
sittings are stored to the second and printed to the minute, so a row read "2:56–2:56" three times over and the same line
twice. `sittingLines()` (matters.ts, tested in `model.test.ts`) is the one way times are listed now: sittings under a minute
apart read as one line, and a line that starts and ends in a minute is not listed (the Edit time dialog, an unfolded row's
`SittingTimes`, Kept). In the dialog and on a row, more than one line is folded behind "N times" until asked for. For showing only: what is kept is
still every sitting. A line shows the time worked, not its length. On a row, pressing a joined line gives each sitting's
own times back. A line that is whole sittings (`lineSittings()`, judged part by part) can be dismissed from the dialog. **Delete**: the Edit
time dialog deletes the whole row (asks first), the inline time editor one sitting (does not ask); both are a dismiss, so
the time is under Activity → Dismissed. **Search jump**: `reveal()` (Search.tsx) waits until the target has held its place
for two frames, then scrolls once, smoothly; it used to scroll while the screen was still drawing. It waits on animation
frames, which a hidden window does not run. **Delegated tab**: delegated work has its own Activity tab (shown when
`followDelegations` is on or there is any), to answer first, answered below; it no longer sits in To review, and the
sidebar count still counts it. **Pictures on a fed browser row**: when Kiwi's feed brought a browser sitting in before the
extension handed it over, `ingestBrowserSegment` returned null and the inbox deleted the pictures; `shotsOntoFed()` now puts
them on the feed's row (pending, screenshots on, none yet; tested in `feed.test.ts`), and `clipImported()` drops an
imported row's pictures of time it loses to a call. Seen through the harness and the
DevTools protocol on scratch workspaces.
Same day: the line joining sittings is gone (the dots and the "away" notes stay), and version 0.19.3 ships all of it with a What's new entry. No newsletter pictures were taken for it.
