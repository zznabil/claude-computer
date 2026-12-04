# Review & Live Dogfood Log

Branch: `fix/mcp-smooth`  
Baseline: `v0.3.2` (`2615f5a`)

This log records historical checks. Current builds support Windows 11 only (build 22000 or later).

## Issue Status

| Issue | Baseline (live) | After fix (live) | Sign-off | Notes |
| :--- | :--- | :--- | :--- | :--- |
| #2 `press_keys` dialog takeover | Blocked on headless foreground lock (`cannot save the current foreground window`) | Takeover still blocked by session foreground lock; `adc5966` reports opened dialog even when focus is handed back (verified by unit tests; ready for coordinator live run) | **pending live** (unit pass) | Run `node test/live-issues-excel.mjs --only 2` in foreground session |
| #3 `ax_tree`/`ax_find` hang & wedge | Hung/wedged in v0.3.2 | `ax_tree` on New Formatting Rule times out at 31007 ms and recycles session; `list_windows` answers in 1–2 ms; `reset_session` closes in 2016 ms (`44529d1`); read-only wording fixed in `fe3484b` | **yes** | Unit + live pass |
| #4 `element_press` modal block | Pending modal repro in baseline | `element_press("Replace All")` returned in 2364 ms with `delivered. It had not returned because a new window opened: id ... "Microsoft Excel"`; plain press returned in 2049 ms (`b44b712`) | **yes** | Unit + live pass |
| #5 `element_set_value` Win32 edit/combo | `AxFailed: wrote 11 characters, but the field now reads "General"` (2017 ms) | `a49d536` clicks field (`axClick`) and sends `ctrl+a` + `typeText` to dialog window; script updated to `element_click` `Custom` first; live takeover blocked here by null foreground | **pending live** (unit pass) | Run `node test/live-issues-excel.mjs --only 5` in foreground session |
| #6 `type_text` `\t` handling | Takeover blocked on Notepad; Excel background needed cell readback | Excel `type_text("Item\tPrice\n")` (169 ms) wrote `"Item"` to `A1` and `"Price"` to `B1` (`48b827e`) | **yes** | Unit + live pass |
| #7 Background `drag` in Excel | Not tested in baseline | Background `drag` with `frame: "window"` returned `drag: sent` + takeover rerun hint (`10a494a`) | **yes** | Unit + live pass |
| #8 `ax_find` exact match | `ax_find({title:"Bold", limit:5})` returned `Aptos ExtraBold`..`Arial Rounded MT Bold` (3792 ms) | `ax_find({title:"Bold", limit:5})` returned `"Bold"` first (5210 ms); `exact:true` returned only `"Bold"` (5441 ms) (`f015519`) | **yes** | Unit + live pass |
| #9 Ribbon popup missing `Rename Sheet` | `Rename Sheet` found on main Excel window (`e17`, 2769 ms) | Empty `ax_find` keeps pure JSON in `textOf` (`[]`) and puts sibling-window hint in `content[1].resource.text` (`45e1d50`, verified live in `test/live-issue-7-9.mjs` and `test/live-issues-excel.mjs:104`) | **yes** | Mitigated; unit + live pass |
| #10 `raise_window` `target` & `window:<id>` | `raise_window({target})` -> `InvalidArguments` (1 ms); `ax_tree({target:"window:<id>"})` -> `WindowNotFound` (3 ms) | `ax_tree({target:"window:<id>"})` returned tree (47 ms); `raise_window({target})` passed validation and reached native (`fa27aee`) | **yes** | Unit + live pass |
| #11 `click` after `reset_session` / occluded `element_click` | `click` after `reset_session` -> `InvalidCoordinateFrame` (1 ms) | `click({frame:"window"})` after `reset_session` clicked `B2` (172 ms, verified via `"ClickedB2"`); covered `element_click` on `"Column left"` succeeded (43 ms) (`9089dc2`) | **yes** | Unit + live pass |

## New Items Raised During Dogfooding

1. **#3 read-only timeout wording** (`ax_tree` timeout said `"Input may have been partly delivered"`): **Fixed** in `fe3484b`.
2. **#5 failed-takeover hint** (`element_set_value` fallback suggested `element_set_value` again): **Fixed** in `851c225`.
3. **#11 `ax_focused({})` schema**: takes no `target` argument (by design; documented in tool schema).

## Round N+1 (reviewer: Claude, implementer: agy)

| Item | Commit | Case | Result | Evidence |
| :--- | :--- | :--- | :--- | :--- |
| E sibling-window hint | `c7fbeaf` | AX timeout on Excel main window while the "Microsoft Excel" message box is open | PASS | Timeout text ends `Other windows of this process are open (a modal may be blocking it): id 3674850 "Find and Replace" ...; id 789200 "Microsoft Excel" ... Dismiss or target those first.` |
| E `npm test` | `c7fbeaf` | unit suite | PASS | 43/43 |
| E modal can be dismissed after #4 | `c7fbeaf` | `press_keys` enter/escape on the message box id named by the #4 reply | **FAIL (blocking)** | `InputBusy: another desktop operation owns input/focus control; no input was sent` (both keys); `ax_find` on the message box itself: `Timeout ... 30000 ms` |
| #2 in a session with a foreground | `adc5966` | `press_keys("ctrl+h")` on Excel | PASS | `it opened id 2034450 "Find and Replace" ... Act on that window id and do not repeat the input.` (51 ms) |
| #6 recheck | `48b827e` | `type_text("Item\tPrice\n")` | PASS | A1 = "Item", B1 = "Price" (first run read A1 empty once; second run correct) |
| Script | this commit | `node test/live-issues-excel.mjs` full | exit 0, no crash | `find()` logs AX errors instead of crashing; `dismiss()` tries keys, then the OK button; no Excel left running |

**E verdict: NO.** After the #4 "delivered" reply, the target app is unreachable through this server until a human closes the message box: input fails with InputBusy and AX calls time out. Likely cause: the abandoned `axPerform` still holds the addon's input lock and Excel's UIA provider. #5 and #8 could not run after #4 for the same reason.

### E rerun on `d73b608` (main session in a child process)

| Case | Result | Evidence |
| :--- | :--- | :--- |
| Full `node test/live-issues-excel.mjs` | PASS, exit 0, no Excel left | #4 message box `dismissed: enter`; #8 "Bold" first (3417 ms), exact only "Bold"; #5 `value set on e128 by clicking it, selecting its text and typing` (155 ms); #9 found `Rename Sheet` |
| `screenshot` of a scratch WinForms window | **FAIL (blocking regression)** | `The first argument must be of type string or an instance of Buffer, ArrayBuffer, or Array or an Array-like Object. Received an instance of Object`: `fork()` uses JSON IPC, so the frame's `Uint8Array` arrives as a plain object |
| Hard kill of the server (`taskkill /F`) | PASS | worker pid 3860 gone within 3 s; no orphan |
| Fork cost | PASS | first main call 81 ms; `ax_tree` after `reset_session` 91 ms |
| `npm test` | PASS 43/43, but it does not cover this path | unit tests use the in-process stand-in (`mocked`), so the worker IPC is untested |

**E verdict: NO** until screenshots work again through the worker.

### E rerun on `858674e` (advanced IPC serialisation)

| Case | Result | Evidence |
| :--- | :--- | :--- |
| `screenshot`, `observe`, zoom on a scratch WinForms window | PASS | PNG headers valid: 8415 / 8415 / 1728 bytes; `observe` tree present |
| Regression test calibration | PASS | Removing `serialization: "advanced"` in a scratch copy fails `E worker IPC preserves Uint8Array frames in capture and observe` |
| Full `node test/live-issues-excel.mjs` | PASS, exit 0, no Excel left | #4 box `dismissed: enter`; #5 typed fallback (158 ms); #8 "Bold" first; #9 found |
| Hard kill of the server | PASS | worker exits, no orphan |
| `npm test` | PASS | 44/44 |
| #6 repeat (`--only 6` x4, cells read back) | PASS 4/4 | A1 "Item", B1 "Price"; 2 of 7 full runs earlier showed `ax_find(value:"Item")` empty, so the value search is intermittent, not the typing |

**E verdict: YES** on `858674e`.

## Round 4: MCP Scorecard (implementer: Claude, reviewer: agy)

Reviewed `cb1ea30` (`test/scorecard.mjs`, `docs/scorecard.md`, `test/scorecard-results/*.json`):

- **Design & real-effect checks:** Every action uses a separate observer server (`ob`, repo HEAD) to set up state and verify real desktop/AX effects (`cell()`, `obFind`, `excelWindows`, `ax_element_at`) rather than trusting `ut`'s reply text (`drag_background` checks either real fill to `"Apr"` or an honest `takeover: true` hint).
- **Unit suite (`npm test`):** 44/44 pass on `cb1ea30`.
- **Committed full results (`4ea9836`):**
  - `v0.3.2` (`2615f5a`): **55.4** (correctness 18.8, reliability 23.4, speed 13.2)
  - `HEAD` run A / run B: **95.8** / **96.5** (delta +40.4 to +41.1; noise band **±0.7**); `ax_find_value_hit` (#6) **5/5** + **5/5** (10/10)
  - `HEAD` broken `#6` (`4ea9836-calib-tab-broken`): **91.8** (−4.0 to −4.7 below HEAD, outside noise band)
  - Open Round 5 items surfaced: `set_value_dv_source` **0/5** (fallback appends instead of replacing) and `ax_find_substring` **2/15** top-hit misses.
- **Reviewer live calibration (non-takeover 9-action subset, N=2; coordinator stopped before running full takeover checks in foreground):**
  - `HEAD` (`cb1ea30`, `review-head-partial`): **98.8** (correctness 60.0, reliability 25.0, speed 13.8); `type_text_tab` `++`, `ax_find_value_hit` **2/2**.
  - Broken `#6` (`%TEMP%\cc-score-calib`, `review-calib-partial`): **91.1** (correctness 52.5, reliability 25.0, speed 13.6); `type_text_tab` `xx`, delta **−7.7**.
- **Minor non-blocking note:** `test/scorecard.mjs` does not remove its `%TEMP%\cc-scorecard-*` workbook directory in `finally`.

**Round 4 verdict: YES** on `cb1ea30`.

## Round 6: Items I and J (implementer: Claude, reviewer: agy)

Reviewed `717c00e` (`fix(I,J)`) and `86332df` (Round 6 scorecard results and docs):

- **Item I (`type_text` 100 ms settle after Tab before text):**
  - Code (`server/tools.mjs`): `TAB_SETTLE_MS = 100` waits after a Tab only when text follows (not trailing or doubled Tab); covered by unit test in `test/server.test.mjs` (`47/47` `npm test` pass).
  - Scorecard (`717c00e-r1..r3.json`): `type_text_tab` **15/15** (`5/5`, `5/5`, `5/5`) with 0 character drops.
  - Stress check (`--only type_text_tab_stress --stress-tab 50`): reviewer independent run passed **50/50** (100 Tab+text transitions, 0 drops, 0 unreadable cells). Pre-fix `627a418-stress-tab.json` had 1/50 drop (`"rice40172s22"`), confirming calibration. The `T=undefined U=undefined V=undefined` on run 0 of `717c00e-stress-tab.json` is a harness scroll/setup miss on column `T`, not a dropped character after Tab.
- **Item J (`element_click_covered` invalid in full runs):**
  - Code (`test/scorecard.mjs`): WinForms cover re-applies `TopMost` on `Shown` and harness waits until topmost.
  - Scorecard (`717c00e-r1..r3.json`): `element_click_covered` valid **15/15** (`invalid: 0`, report-only).
- **Overall scorecard:** Round 5 `99.9 / 99.2 / 100` -> Round 6 `100 / 100 / 99.9` (`717c00e-r1..r3.json`), above the `99.2` gate with 0 open defects.

**Round 6 verdict: YES** for I and J on `717c00e`.

## Round 5 (reviewer: Claude, implementer: agy)

| Item | Commit | Status | Evidence |
| :--- | :--- | :--- | :--- |
| F set_value on Data Validation Source appends | `79f7854` | **YES** | scorecard `set_value_dv_source` 15/15 over 3 runs (was 0/5) |
| G value ax_find flake | `79f7854` | **YES** | `ax_find_substring` 15/15, `ax_find_value_hit` 14/14, p95 ≤ 3078 ms (budget 5000) |
| H covered click does not discriminate | scorecard (this round) | documented, report only | occlusion error not reproducible: 5 cover setups x 2 builds (docs/scorecard.md) |
| Gate | `79f7854` | PASS | 99.9 / 99.2 / 100 vs rescored round 4 HEAD 95.5 / 96.3 |
| New: Tab drops the next character | `79f7854` | open | `type_text_tab` 1/15: G read `"rice…"`; candidate for round 6 |


## Turn 1: PR #15 Review & Live Dogfood (reviewer/dogfooder: agy, branch: `fix/foreground-retry`)

### PR #15 Verdict: **APPROVE** (`be2eec5`)
- **Correctness & safety:** `sendActivating` only retries when `ACTIVATE_REFUSED` matches both `refused to activate the exact target window` and `no input was sent` on the same line, so any error where input may have been sent is never retried. Backoff is `[250, 750]` ms (2 retries, 3 attempts total) with `checkEscape(s)` after each sleep.
- **Tests:** `npm test` passes **55/55** (5.6 s). New tests cover fallback takeover (2 refusals -> 4 calls), explicit `takeover: true` (1 refusal -> "once"), cap at 2 retries (4 calls -> `refused it 3 times in a row`), and non-retry on `input may have been sent` (1 call).
- **Non-blocking nit:** `server/tools.mjs:337` checks `/refused to activate the exact target window/.test(m)` instead of `ACTIVATE_REFUSED.test(m)`, so a hypothetical refusal without `no input was sent` would still say `3 times in a row`.
- **Scorecard:** Not run here (this session has no foreground window); coordinator should run `node test/scorecard.mjs` if a fresh run is needed.

### Live Dogfood (`test/live-dogfood-turn1.mjs`)
1. **WinForms form (PowerShell):** **PASS** — filled Full Name + Email (`element_set_value` 2–3 ms), toggled Accept Terms (`element_press` 4 ms), clicked Submit Form (`element_press` 70 ms). Independently verified `state.json` (`{"email":"ada@example.com","accepted":true,"name":"Ada Lovelace"}`) and AX read (`Saved: Ada Lovelace`).
2. **Notepad on new temp file:** **PARTIAL (edit PASS, save blocked by headless session)** — `element_set_value` wrote 2 lines in 3 ms in background. Saving via `element_press("File")` failed with `BackgroundUnavailable` (`can take foreground during UI Automation actions; use coordinate input instead`), `element_click("File")` failed with `cannot save the pointer position`, `raise_window` failed with `foreground lock` (504 ms), and `press_keys("ctrl+s")` failed with `cannot save the current foreground window`.
3. **Calculator:** **PASS** — launched via `open_application` (1101 ms after 775 ms `list_applications`), pressed `Clear`, `1`, `2`, `3`, `Add`, `4`, `5`, `6`, `Equals` via `element_press` (5–10 ms each), independently verified `Result 579` via `ax_find`.

### Ranked Friction Findings (by agent effort saved)

| Rank | Tool call | Expected | Observed | Proposed fix | Check |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `list_applications({})` | Filterable list so finding one app does not flood context | Returned **102,448 chars** (~25k tokens) in 775 ms with no filter option | Add optional `name` (case-insensitive substring) and `running` (boolean) filters to `list_applications` | Unit test: `list_applications({ name: "calc" })` returns only matches; live call returns <1 KB |
| 2 | `open_application({ id: "calc.exe" })` | Error names MCP tool `list_applications` | 796 ms -> `InvalidTarget: application "calc.exe" was not found; use apps.list() or an existing native application path` | Rewrite `apps.list()` to `list_applications` in error tidying | Unit test: mocked `InvalidTarget` with `apps.list()` is rewritten to `list_applications` |
| 3 | `list_windows({ title: "...", waitMs: 8000 })` | Validation error lists valid option names | `InvalidArguments: unknown option "waitMs"; nothing was sent` | Include valid parameter names in `unknown option` error (e.g. `valid options: app, title, wait`) | Unit test: unknown option on `list_windows` matches `/valid options:.*wait/` |
| 4 | `press_keys({ target, keys: "ctrl+s" })` on Win11 Notepad (no foreground) | Actionable hint without a dead-end loop | Hint suggests `element_press`, which also fails on Notepad with `BackgroundUnavailable` | When `why` mentions `XAML`, do not suggest `element_press` as a background fallback | Unit test: XAML `press_keys` fallback failure omits `element_press` from hint |
| 5 | `server/tools.mjs:337` (PR #15 nit) | `"3 times in a row"` only when retries ran | Regex omits `no input was sent` guard | Use `ACTIVATE_REFUSED.test(m)` on line 337 | Unit test: `refused to activate ...; input may have been sent` does not say `3 times in a row` |

## Turn 2 Review & Turn 3 Implementation (reviewer/implementer: agy, branch: `fix/foreground-retry`)

### Turn 2 Verdict: **APPROVE** (`5950b2f`)
- **Unit tests:** `npm test` passes **60/60** (5 new tests for findings 1–5).
- **Live verification against branch server:**
  - 1a. `list_applications({})`: 2 content items, **12,343 chars** (down from 102,448), hint resource: `showing 50 of 402 applications; pass query (a name substring), runningOnly: true or a higher limit to see others`.
  - 1b. `list_applications({ query: "Calculator" })`: **1 content item** (unchanged pure JSON text item), 599 chars, 3 entries.
  - 2. `open_application({ id: "calc.exe" })`: `InvalidTarget: application "calc.exe" was not found; use list_applications (query filters by name) or an existing native application path`.
  - 3. `list_windows({ title: "x", waitMs: 1000 })`: `InvalidArguments: unknown option "waitMs" (valid options: app, title, limit, wait); nothing was sent`.
  - 4. `press_keys({ target, keys: "ctrl+s" })` on Win11 Notepad (no foreground): explains XAML window & menus need foreground, recommends `element_set_value` for text and asking the user for keys/menus (no longer suggests `element_press`).

### Turn 3 Implementation (Item 6)
- **Item 6:** When a takeover activation is refused after all retries (`ACTIVATE_REFUSED`), `input()` reads the foreground window via the probe session (`foregroundWindow(ctx)` -> `snapshotWindows`) and includes `Foreground is currently held by id <id> "<title>" (<app>, pid <pid>).` in both fallback takeover and explicit `takeover: true` errors.
- **Unit test:** Added `a refused activation after retries names the window holding the foreground` in `test/server.test.mjs` covering both fallback and explicit `takeover: true` (`npm test` 61/61 pass).
- **Scorecard:** Coordinator to run `node test/scorecard.mjs` in a foreground session.

### Turn 3 Repair (unlisted foreground holder + `raise_window` retry)
- **Fix 1 (unlisted foreground holder):** `foregroundHolderNote(ctx)` always reports what holds the foreground after retries fail: `Foreground is currently held by id ...` when `list_windows` has a focused window, or `The foreground window is not an app window list_windows shows (a system picker or dialog, or the secure desktop); ask the user to close it, then retry.` when none is listed (e.g. Windows `OpenWith` picker).
- **Fix 2 (`raise_window` retry + holder):** `raise_window` now retries twice (`[250, 750]` ms) on `RAISE_REFUSED` (`/refused to raise window[^\n]*foreground lock/`), notes successful retries in the reply, and includes `foregroundHolderNote(ctx)` when all 3 attempts fail.
- **Tests:** Added unit tests for unlisted foreground holder and `raise_window` retry (2 refusals -> pass) + 3 refusals -> holder named (`npm test` 63/63 pass). Live repro needs a foreground session (coordinator to rerun).

## Turn 4 Review & Turn 5 Performance (reviewer/implementer: agy, branch: `fix/foreground-retry`)

### Turn 4 Verdict: **APPROVE** (`9425625`)
- **Correctness:** When `InvalidCoordinateFrame` fires on a window target, `input()` reads `snapshotWindows(probe)`. Only when the list is readable, non-empty, and lacks the target id does it throw `WindowNotFound` (enriched with `describeWindowMiss`). Known windows with no capture, empty lists (locked screen), and unreadable lists all fall through to the existing `InvalidCoordinateFrame` frame hint.
- **Tests:** `npm test` 64/64 pass; scorecard `turn4.json` 99.9.

### Turn 5 Implementation: Short-TTL `ax_find` cache (`server/tools.mjs`)
- **Cause:** Profiling a 250-control WinForms window (`test/live-bench-ax-find.mjs`) showed every native `axQuery` walks the entire UIA tree (~1.4 s on WinForms, ~2.5 s on Excel), even for `limit: 5` or narrowing a just-run query with `exact: true`, and empty `value` queries double that (~3.1 s / ~5.1 s).
- **Fix:** Added a 2 s `findCache` keyed by `[target, role, title, value]` in `server/tools.mjs`. Follow-up `exact: true` / `limit` narrowing and repeated read-only lookups reuse the fresh native result in <1 ms. Cleared immediately on any non-read-only tool call (`!entry.def.annotations.readOnlyHint`) and on `onMainDropped`.
- **Unit test:** `ax_find reuses a fresh native query for exact/limit narrowing and invalidates on any mutating call` in `test/server.test.mjs` (`npm test` 65/65 pass).
- **Before / After (`node test/live-bench-ax-find.mjs`, 250-control WinForms window, N=5):**

| Query | Before p50 (ms) | After p50 (ms) | Before p95 (ms) | After p95 (ms) |
| :--- | ---: | ---: | ---: | ---: |
| `ax_find(title: "Bold", limit: 5)` | 1413 | **0** | 1506 | 1435 |
| `ax_find(title: "Bold", exact: true)` | 1435 | **0** | 1626 | **1** |
| `ax_find(title: "NoSuchControl")` | 1416 | **1** | 1426 | 1474 |
| `ax_find(value: "NoSuchValue")` | 3113 | **1** | 3214 | 3150 |
| `ax_find(role: "button", limit: 5)` | 1400 | **0** | 1849 | 1415 |

### Turn 5 Revert & Fresh-Read Profile
- **Reverted** the 2 s `ax_find` cache from `d27855b` after coordinator's two-server stale-read repro (external/app/user changes are invisible to a server-local cache, and polling loops could see stale `[]` for 2 s).
- **Where the 1.4 s goes (fresh-read profile on 250-control WinForms window, `test/live-bench-ax-find.mjs`):**
  - `ax_tree(maxDepth: 3)`: 1398 ms
  - `ax_find(role: "button", limit: 5)` (no `FIND_POOL` bump): 1400 ms
  - `ax_find(title: "Bold", limit: 5)` (`FIND_POOL = 200`): 1413 ms
  - `ax_find(title: "NoSuchControl")`: 1416 ms
  - `ax_find(value: "NoSuchValue")`: 3113 ms (2× 1416 ms + 100 ms Item G retry)
- **Conclusion:** Every single native `axQuery` walks the entire UIA tree (~1.4 s on 250 WinForms controls, ~2.5 s on Excel) regardless of `limit` or `FIND_POOL`. No safe server-layer speedup remains that preserves 100% fresh reads and Item G's empty-value retry; further speedup requires upstream native addon work (UIA `FindFirst`/`FindAll` with `PropertyCondition` or early-stop at `limit`). `npm test` passes 64/64.

## Turn 3 review (reviewer: Claude, implementer: agy)

| Check | Result |
| :--- | :--- |
| `885b11f` live: refusal with a Windows OpenWith picker in front | blocked: no holder named (the picker is not in `list_windows`); `raise_window` not retried |
| `bb17a13` repair, live: explicit takeover, fallback, `raise_window` | each says the foreground window is not an app window `list_windows` shows and to ask the user to close it; 3 attempts in about 2.6 s |
| `npm test` | 63/63; both new tests fail on `885b11f` |
| Scorecard `turn3-bb17a13` | 99.9, all actions 5/5 |

**Turn 3 verdict: YES** on `bb17a13`.


## Turn 6 Review & Turn 7 Dogfood (reviewer/dogfooder: agy, branch: `fix/foreground-retry`)

### Turn 6 Verdict: **APPROVE** (`dfa956c`)
- **Tests:** `npm test` passes **65/65**.
- **`GRID_APPS` review:** `/excel|xlmain|libreoffice calc|soffice|scalc|spreadsheet/i` is safe (fails open to `true` when window cannot be identified or on screen targets). Non-blocking note: browser-hosted spreadsheets like `Google Sheets` (Chrome/Edge title does not contain `spreadsheet`) and WPS Spreadsheets (`et.exe`) are not matched; worth adding if browser sheets are targeted later.
- **Bench rerun (`node test/live-bench-ax-find.mjs`, 250-control WinForms, N=5):**
  - `ax_tree(maxDepth: 3)`: p50 **1444 ms** (p95 1635 ms)
  - `ax_find(title: "Bold", limit: 5)`: p50 **1419 ms** (p95 1503 ms)
  - `ax_find(title: "Bold", exact: true)`: p50 **1459 ms** (p95 1654 ms)
  - `ax_find(title: "NoSuchControl")`: p50 **1476 ms** (p95 1506 ms)
  - `ax_find(value: "NoSuchValue")`: p50 **1417 ms** (p95 1838 ms) — confirmed down from 3113 ms (2× faster)
  - `ax_find(role: "button", limit: 5)`: p50 **1420 ms** (p95 1439 ms)

### Turn 7 Dogfood (`test/live-dogfood-turn7.mjs`)
1. **WinForms TreeView:** **PARTIAL/FAIL** — `ax_tree` only showed `- tree [ref=e2]` -> `- tree [ref=e3]`; none of the `TreeItem` nodes (`Workspace`, `src`, `tools.mjs`) appeared in `ax_tree` or `ax_find`.
2. **WinForms Save As dialog (`SaveFileDialog`):** **PASS** — `element_press("Save As...")` returned in 1101 ms naming the opened dialog `id 720966 "Export Report"`; `element_set_value` (5 ms) + `element_press("Save")` (25 ms) wrote `exported.txt` (`hello from Save As`, verified on disk).
3. **Multi-tab Settings Form (`TabControl`):** **PASS** — filled General tab (`element_set_value` 4 ms), switched to Advanced tab (`element_press` **4010 ms**), checked Enable Telemetry (3 ms), set Port `8080` (2 ms), clicked Apply (64 ms); `settings.json` verified (`{"profile":"Work","port":"8080","telemetry":true}`).

### Turn 7 Ranked Findings

| Rank | Tool call | Expected | Observed | Proposed fix | Check |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `element_press({ ref: "e4" })` on WinForms `TabItem "Advanced"` (`actions: ["press", "select"]`) | Fast (<100 ms) tab selection | Took **4010 ms** (4 s) before returning `press performed on e4` | Investigate why `element_press` stalls 4 s on `TabItem` (likely `Invoke` timeout/fallback to `Select` or `watchAction` delay); prefer `select` action when `actions` has `select` and not `invoke` | Unit test: `element_press` on a `tab`/`TabItem` with `select` action invokes `select` directly; live `TabItem` press <100 ms |
| 2 | `ax_tree` / `ax_find` on WinForms `TreeView` (`SysTreeView32`) | Child `TreeItem` nodes (`Workspace`, `src`, `tools.mjs`) visible and queryable | Only `- tree [ref=e2]` -> `- tree [ref=e3]` returned; `ax_find({ title: "src" })` returned `[]` | Upstream native addon: inspect UIA `TreeWalker` / `RawViewWalker` for `SysTreeView32` `TreeItem` children (document in `docs/upstream-notes.md` if upstream) | Live `test/live-dogfood-turn7.mjs` Task 1 finds `src` and `tools.mjs` and writes `{"selected":"Workspace\\src\\tools.mjs"}` |
| 3 | `GRID_APPS` in `server/tools.mjs` | Covers common spreadsheet grids | Matches Excel/Calc/spreadsheet, misses `Google Sheets` in browser titles | Add `google sheets` to `GRID_APPS` | Unit test: Chrome window titled `Budget - Google Sheets` keeps the empty-value retry |

## Turn 8 Review & Turn 9 Investigation/Fix (reviewer/implementer: agy, branch: `fix/foreground-retry`)

### Turn 8 Verdict: **APPROVE** (`b5b6241`)
- `GRID_APPS` now includes `google sheets` with unit test coverage (`npm test` 65/65 pass; scorecard `turn8.json` 99.9).
- WinForms `TreeView` (`SysTreeView32`) UIA limit and foreground-less tab-press limit are accurately documented in `docs/upstream-notes.md`.

### Turn 9 Investigation (Finding 1: 4 s `TabItem` press) & Server Fix
- **Timing in this session (no foreground window, `node test/live-bench-tab.mjs`):**
  - `Advanced` `action=(default)`: **4013 ms**
  - `General` `action=select`: **4007 ms**
  - `Advanced` `action=press`: **4007 ms**
  - `General` `action=select`: **4002 ms**
  - `Advanced` `action=(default)`: **4005 ms**
- **Root cause:** `watchAction` in `server/tools.mjs` breaks immediately when `done` resolves; the exact 4000 ms wait is inside native `s.axPerform` (UIA `SelectionItemPattern.Select` in a session with no foreground window), not in the server layer.
- **Server fix:** Removed the redundant `"Verify with a fresh read."` line when `element_press` already returns the `RECYCLED` notice (`"The native session was recycled: earlier element refs and screenshot frames are gone, so re-read before acting."`). Extended the `#4 element_press` modal unit test in `test/server.test.mjs` (`npm test` 65/65 pass).

## Turn 9 review (reviewer: Claude, implementer: agy)

| Check | Result |
| :--- | :--- |
| `cb90ba2` diff | `element_press` drops "Verify with a fresh read." when the reply already says the session was recycled |
| `npm test` | 65/65; the new assertion fails on `b5b6241` |
| Scorecard `turn9-cb90ba2` | score 99.9 |
| Tab press finding | 4 s is inside native `axPerform` in a session without a foreground window; recorded in `docs/upstream-notes.md` |

**Turn 9 verdict: YES** on `cb90ba2`.
