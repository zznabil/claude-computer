# MCP scorecard

Run the desktop scorecard on Windows 11 (build 22000 or later), the only OS paotui supports.

The scorecard's headline is a portable score from 0 to 100 for correctness and reliability. It also reports local speed for same-machine comparisons and a legacy composite for historical comparisons.

## How it measures

- **Two servers.** The server under test performs the measured actions. A separate observer server sets up and checks state. The harness also reopens output files, reads local browser targets and compares decoded pixels where needed.
- **Own apps only.** The suite uses an Excel `/x` process and disposable WinForms and Chromium windows. Excel cleanup tracks the scratch workbook HWND and the dialogs opened by the run. An unknown workbook or window stops cleanup. The harness verifies the scratch workbook by full path and closes that workbook through its retained COM reference. Scratch changes are disposable. A late-arriving workbook stays open. A skipped cleanup leaves Excel and the temporary files in place. Save As uses a Windows common dialog whose PID and owner HWND match the launched WinForms fixture. The fixture writes only the unique planned file in its temporary directory. The scorecard never launches Notepad. The shared-desktop Calculator probe records an ownership skip without launching, focusing, pressing or closing Calculator.
- **Local analysis.** Screenshots and AX frame decoding stay in the harness. No images go to a model.
- **Runs.** Most actions run five times (`--runs`). `uia_stall` runs twice (`--stall-runs`). The observer probes listing for one second, then closes the owned dialog so the tree read can unwind. The clipboard, AX, display and Calculator coverage checks run once.

## Score

| Metric | Calculation | Compare |
| :--- | :--- | :--- |
| Portable score | `100 × (60 × mean correctness + 25 × mean reliability) / 85` | Across machines with the same checks and coverage |
| Local speed | `100 × mean(min(1, budget / success p95))` | Same-machine A/B only |
| Legacy 60/25/15 composite | `60 × mean correctness + 25 × mean reliability + 15 × mean legacy speed` | Historical results and `--rescore` |

Correctness counts verified effects and expected safe refusals. Reliability deducts timeouts. Each scored action with a valid run has equal weight. Local speed averages only actions with verified successful latency samples. The report lists measured actions out of eligible actions so missing samples are visible. Stale refs have no speed eligibility because refusal is the required outcome. The legacy calculation still uses p95 across non-timeout replies, including errors. `node test/scorecard.mjs --rescore <result.json>` recomputes that legacy composite.

Absolute response deadlines still apply, including the one-second `uia_stall` window-list probe. No hardware scale factor is applied. Every run records CPU and core counts, power source and active plan, OS build, display geometry and DPI, and detected app, server and harness versions. It records the requested addon version from the manifest and the loaded versions observed in the tested server's loader reports.

- **False failure:** the reply is an error, but the effect happened.
- **False success:** the reply is not an error, but the effect is missing.
- **Invalid run:** setup failed before any request to the server under test. After the first request, observer errors and lost state count as scored failures. A server under test that fails to find a window, control or frame the observer established records a failure.
- **Expected refusal:** `stale_refs` requires an error and independently checks that the sibling stayed unchanged.

Every score reports scored attempts versus planned attempts, plus setup skips and post-action failures. Compare runs with the same action set, repetition counts and coverage. Older `--rescore` inputs still work and report an unknown planned count when the historical file lacks it.

## Actions and budgets

| Action | Issue | Effect the observer checks | p95 budget (ms) |
| :--- | :--- | :--- | ---: |
| `list_windows` | — | JSON list contains the workbook window | 200 |
| `capabilities` | — | JSON object with a backend | 300 |
| `ax_find_substring` | #8 | `value: "Bold", limit: 1` returns the cell that reads exactly "Bold" (seeded after "ExtraBold" and "Bolder") | 5000 |
| `ax_find_exact` | #8 | `exact: true` returns only "Bold" | 5000 |
| `ax_find_empty` | — | text of an empty result parses as `[]` | 5000 |
| `type_text_tab` | #6 | `"Item…\tPrice…\n"` fills two adjacent cells | 1000 |
| `ax_find_value_hit` | — | a value search finds the text the observer just read in a cell (hit rate) | 5000 |
| `press_keys_dialog` | #2 | Ctrl+H opens exactly one Find and Replace; the reply is not an error | 1000 |
| `element_press_modal` | #4 | Replace All opens the message box; the call returns without error | 3000 |
| `set_value_format_type` | #5 | Format Cells → Custom → Type: reads "dd-mmm-yyyy" | 2000 |
| `set_value_dv_source` | #5 | Data Validation → Source: reads the new list | 2000 |
| `click_window_frame` | #11 | after `reset_session`, `frame: "window"` click selects the cell | 1000 |
| `element_click_covered` | — | Report only. `element_click` on a cell under a topmost scratch window selects it. See round 5. | 1000 |
| `drag_background` | #7 | fill-handle drag fills to "Apr", or the reply says to rerun with `takeover: true` | 2000 |
| `drag_takeover` | — | the same drag with `takeover: true` fills to "Apr" | 2000 |
| `aliases` | #10 | `raise_window({target})` and `target: "window:<id>"` are accepted | 5000 |
| `ax_find_within` | — | `within: <group ref>` finds the checkbox "Pick i" in a 6-checkbox group of a 200-button scratch window, at the observer's bounds | 500 |
| `uia_stall` | #3 | `list_windows` answers within 1 s during the New Formatting Rule tree read. After the dialog closes, `ax_find` must return the observer's seeded H3 `Bold` cell. | 40000 |
| `delta` | #23 | An unchanged capture has no image. A window-relative click changes the seeded patch. The crop contains the changed pixel, matches the observer's independent PNG at its reported offset, covers under 10% of the full frame, and preserves the input frame. | 3500 |
| `gpu_blank` | — | Report only. A temp-profile Chromium data-URL app renders non-flat pixels at both sizes. Both display selectors keep their input frames. A WinForms capture has no false blank note. | 6000 |
| `save_as` | — | After Save As in the owned WinForms common dialog, reopening the uniquely named `%TEMP%` output returns the seeded contents. | 4000 |
| `browser_chrome` | — | Browser workflow. A local page loads, Ctrl+W closes its tab, and the other seeded tab stays open. | 5000 |
| `browser_crowded_close` | #20 | An owned Brave window starts with 72 tabs. A hidden Close either closes its own tab or refuses without changing any tab. For a refusal, select the intended tab, verify it is active and press its newly visible Close. Check the exact 71 surviving target IDs and URLs. | 6000 |
| `chromium_background_press` | #39 | Press a button in a scratch Chromium app. Verify the owned WinForms window holds the foreground before and after. Two AX reads must agree on one press after success or zero presses after a refusal. The refusal must name the foreground window and its app and give one recovery step. | 2500 |
| `webview2_element_click` | #46 | Click an HTML button by ref in a scratch WebView2 host. The owned WinForms cover locks the foreground. Two AX reads must agree on one click or on zero clicks after a foreground-lock refusal that names the cover and gives one recovery step. Requires the WebView2 Runtime and a cached WinForms SDK in `NUGET_PACKAGES` or the default NuGet cache. | 2500 |
| `webview2_overlap_click` | #46 | Click a scratch WebView2 button with another HTML button over its centre. Two AX reads must agree that the requested button's counter advanced once and the overlapping button's counter stayed at zero. Same WebView2 requirements. | 2500 |
| `webview2_descendant_click` | #46 | Click two WebView2 list items by ref. Each has a child button over its centre, one enabled and one disabled. Each row must record one click and each child must record zero pointer-down events across two AX reads. Same WebView2 requirements. | 2500 |
| `appcontainer` | — | Report-only ownership coverage. Records an invalid attempt with `ownership unprovable` on the shared desktop. | — |
| `menustrip` | — | The scratch WinForms MenuStrip selection changes a fixture label. | 2500 |
| `stale_refs` | — | After closing the first of two same-title fixtures, the old ref returns an error. The observer checks the sibling's pixels and zero click counter. | 2000 |
| `clipboard` | — | In a dedicated isolated desktop with an empty clipboard, the observer verifies the text round-trip and restores the empty clipboard only if the sequence and marker still match under the Windows clipboard lock. | 1500 |

The report counts first-pass completions, recovered completions, expected safe refusals, failures and invalid attempts. Recovery includes scripted retries, harness restarts, successful fallbacks and successful foreground retries reported by the server. Per verified completion, it reports MCP tool calls, scripted retries, harness restarts, reported foreground retries, images, pixels and estimated tokens. Failed attempts contribute to the cost numerator. With zero verified completions, the per-completion values are `null`. Total server-internal retries and restarts remain `null` because the protocol exposes no complete counters. Text uses a four-character estimate and PNGs use the server's pixel-area estimate. The scripted harness makes no model calls.

Foreground changes compare the visible foreground window at task start and end. These samples include fixture setup and can miss intermediate switches. The report counts explicit takeover requests and successful fallback replies separately. The AX report compares the plain and frame-format rows against the observer, including a text fallback. It resolves sampled frame refs against their roles and full seeded labels and counts lookup errors separately from mismatches. The multi-monitor and DPI report verifies a distinct colored marker on each display and skips a single-display desktop.

## Run it

1. Unlock the screen; the suite needs a foreground window for takeover.
2. Close nothing. The suite closes its verified scratch workbook and terminates its launched Excel process only after a zero-workbook check. An instance with other workbooks stays running.
3. For a gate run, predeclare an unlocked and quiet desktop with `node test/scorecard.mjs --desktop quiet --runs 2`. Leave input to the harness while it runs. It verifies the input desktop at both ends, samples owned foreground windows around attempts, and requires zero fixture processes after cleanup. The default mode is diagnostic.
4. To score another build, extract it and pass its root: `git archive 2615f5a | tar -x -C %TEMP%/cc-score-v032`, then `node test/scorecard.mjs --server %TEMP%/cc-score-v032 --label 2615f5a`. The addon loads from the shared data folder, so no install is needed.
5. `--only a,b` runs some actions; a partial run MUST NOT be compared with a full one.
6. `--escape-gate` adds a report-only check. A human must start the gate and physically press Escape. The scratch form must observe Shift go down and go up at least 150 ms before the five-second hold would have completed.
7. Leave `--isolated-clipboard` off on a shared desktop. Use it only on a dedicated desktop without clipboard sharing or concurrent clipboard activity. The harness skips nonempty clipboards because it cannot restore arbitrary formats.

8. Run `node test/scorecard.mjs --desktop contention --runs 1` separately. An owned fixture holds the foreground during the scored Ctrl+H probe. The JSON retains its identity and the tool's refusal, if any.

## Calibration

- **Broken build:** a copy of the server with one deliberate regression should score below both unchanged runs in the portable metric. Version 2 calibrates with `changes: true` returning a fresh full image. For local speed, compare only matched success-latency coverage. A failed action contributes no latency sample. Earlier rounds removed the #6 Tab fix.
- **Noise gate:** use provisional bands of ±0.5 portable points and ±0.75 same-machine local-speed points. Repeat the noise-bound measurements across sessions before treating either band as established. Keep the full-precision scores and benchmark SHA-256 for two unchanged-harness runs. Scores near 100 compress the observed spread, so two near-ceiling runs alone cannot justify tightening the gate.

## Accepted risk (user decision, 2026-12-02)

The harness closes the retained scratch workbook and permits `TerminateProcess` only after reading zero Protected View windows and zero open workbooks and confirming the pinned process's PID and start time. Each count has its own observation window:

- A workbook opened after the workbook count is read can be lost when the process is terminated.
- The Protected View count is read first. A Protected View window opened between the two reads can be terminated even if the later workbook count is zero. The Protected View observation becomes stale from its own read until termination.

The reads are separate Excel COM calls and termination is a separate Windows operation. The harness has no atomic check-and-terminate operation. The routing assumption is that the `/x` instance receives no shell or DDE opens. A user opening a workbook in its window or a client explicitly targeting that instance through window-bound COM can still add one.

The user accepted this class of race on 2026-12-02 (option B). An isolated-session mode would remove it.

## Round 8 helper output and process inventory

A successful Excel opener emits one JSON response even if the Office methods return values. The harness assigns itself to a run-scoped Windows job before launching servers and fixtures. The job collects process admissions across the tree, including Chromium children without a profile marker and WinForms helpers. Exit verification checks the active count and compares the admission log with the job's total. The inventory reports `no matching residuals observed` when the final marker census and live job view find none. The job check is a separate exit proof for admitted children, and a missing admission makes inventory verification incomplete.

| Run | Portable | Scored coverage | Child admissions | Active children at deadline | Excel and Chromium before → after |
| :--- | ---: | ---: | ---: | ---: | :--- |
| Full `--desktop quiet --runs 2` | 95.294118 | 29/45 | 590 | 1 | Both 0 → 0 |
| Focused WinForms and browser | 100 | 2/2 | 28 | 0 | Both 0 → 0 |

The full run terminated the verified Excel instance. The job inventory captured all 590 child admissions, but PID 31428 was still active at the cleanup deadline. It was the Windows print helper `splwow64`. A subsequent PID and start-time check confirmed that it had exited. The focused run verified all child exits and reported no matching residuals observed. Both inventory monitors exited.

The quiet gate did not qualify. Orca held foreground for the Ctrl+H refusals. A late Format Cells dialog stopped the subsequent Excel actions and was reconciled during cleanup. The first Format Cells helper returned valid JSON. Both browser close attempts used takeover and passed.

A single late Excel dialog can leave roughly 15 subsequent attempts unscored. The harness stops Excel actions until cleanup can reconcile the dialog, so one setup delay can sharply reduce coverage. This remains a coverage fragility for future work.

## Round 7 verified empty Excel teardown

The harness pins the process handle for the Excel /x instance it launched and checks the PID and start time. It gets Excel's Application object through the owned workbook HWND, closes the retained workbook without saving, and reads the remaining workbook count on that object. Zero open workbooks and zero Protected View windows permit termination through the pinned handle. Missing counts, foreign workbooks or mismatched identity leave cleanup unresolved and the final inventory lists any residual process.

The browser observer records the Ctrl+W delivery mode from the tool reply along with the active Chromium target and surviving tab IDs. A successful reply with both tabs open is a scored failure. [Related Chromium background-input issue](https://github.com/zznabil/paotui/issues/39)

| Run | Portable | Scored coverage | Excel before → after | Chromium before → after |
| :--- | ---: | ---: | ---: | ---: |
| Focused workbook teardown | 100 | 1/1 | 0 → 0 | 0 → 0 |
| Full `--desktop quiet --runs 2` | 100 | 44/45 | 0 → 0 | 0 → 0 |

The full run terminated the pinned Excel process with zero remaining workbooks and Protected View windows. It logged no cleanup failures. The quiet gate failed because Brave, Explorer and Codex held foreground during some samples. The shared clipboard check was the sole scored setup skip. The local-speed score was 98.271699 with 20/21 latency coverage.

Both Ctrl+W calls ran in takeover. Each removed the active landed target and left only the original keep tab. The earlier Brave diagnostic also reported takeover, but both tabs survived then. That was scored as a failure. This round produced no background-sent-but-dropped reproduction for the conditional issue draft.

The report-only GPU blank and crowded-tab close probes still failed. The Excel helper also emitted a COM return value before its JSON response for Format Cells and Data Validation. The observed dialogs remained tracked and those actions passed.

## Round 6 desktop and cleanup verification

The harness inventories scorecard Excel and Chromium processes before and after each run. It reports newly remaining PIDs and window titles as cleanup failures. The focused cleanup probe closed the scratch workbook and released the COM references, then found an empty Excel window still running. The shared-desktop harness leaves that process open because a new workbook can arrive between a zero-workbook read and an application-wide quit.

An uncertain Excel dispatch stops later Excel actions. The reconciliation window keeps the original owner, title and dispatch timestamps. Cleanup can cancel the observed dialog through the verified HWND. Browser results record active targets, surviving target IDs and URLs, foreground windows, the full Ctrl+W reply and any keydown events delivered to the scratch page.

| Run | Portable | Scored coverage | Excel before → after | Chromium before → after | New cleanup failure |
| :--- | ---: | ---: | ---: | ---: | :--- |
| Focused workbook close | 100 | 1/1 | 0 → 1 | 0 → 0 | PID 9892, Excel |
| Quiet declared, full `--runs 2` | 88.235294 | 42/45 | 1 → 2 | 0 → 0 | PID 40348, Excel |
| Deliberate contention | 29.411765 | 1/1 | 2 → 3 | 0 → 0 | PID 36232, Excel |
| Browser diagnostic, before selecting the start tab | 29.411765 | 2/2 | 3 → 3 | 0 → 0 | None |
| Browser diagnostic, verified start tab | 29.411765 | 2/2 | 3 → 3 | 0 → 0 | None |

The full-action harness SHA-256 was `813a5850438a123afbb8bb1f7bb5e1b0f4522e1928682510c9b63b14cf05d3ba`. The focused browser recheck and the final three unit suites ran after the final reconciliation and tab-selection changes.

The full run was on the unlocked Default input desktop, but Brave and Orca held the foreground during several attempts. The owned competing window held foreground at the start of the contention attempt. Orca held it when Ctrl+H was refused. Neither run qualified as a quiet gate.

| Run | Action | Failure or setup skip |
| :--- | :--- | :--- |
| Full | `ax_find_substring` | One result ranked ExtraBold above Bold. |
| Full | `press_keys_dialog` | Brave held foreground when Windows refused activation. |
| Full | `drag_takeover` | Orca and Brave held foreground on the two refusals. |
| Full | `aliases` | Orca held foreground when Windows refused the raise. |
| Full | `gpu_blank` | The owned Chromium app window did not appear. |
| Full | `browser_chrome` | The owned Chromium window or debugging port did not appear. |
| Full | `browser_crowded_close` | The owned crowded-tab fixture did not appear. |
| Full | `appcontainer` | The harness could not establish Calculator ownership. |
| Full | `clipboard` | The shared desktop did not meet the isolation requirement. |
| Full | `multi_monitor_dpi` | The observer saw one display. |
| Contention | `press_keys_dialog` | The owned fixture lost foreground to Orca before Windows refused Ctrl+H. |
| Browser diagnostic | `browser_chrome` | Brave initially selected keep. Navigation replaced that tab. Ctrl+W reported a takeover send while both target IDs stayed open. |
| Browser diagnostic, verified start tab | `browser_chrome` | The start target navigated and remained active. The keep and landed targets both survived a reported Ctrl+W send with the owned window in foreground. The scratch page reported no keydown. The native delivery failure remains unconfirmed. |

## Round 5 workbook-only cleanup (2026-12-02)

The harness writes its seeded XLSX before launching Excel. At teardown it closes the specific scratch workbook through its retained COM reference, then releases its COM references. The harness records remaining workbooks and Protected View windows when Excel can report them. It retains the temporary directory if other workbooks remain or the counts are unavailable. The late-arrival regression inserts a saved foreign workbook after the workbook count and HWND checks and verifies it stays open.

Activation-refusal notes retain the full foreground holder ID, title, app and PID when the server can identify the holder. The scorecard preserves distinct holder notes across attempts.

The scorecard regressions use fake adapters and no wall-clock waits. The server tests for parallel window listing, cancellation, reset and Tab settling now verify event order instead of elapsed time.

| Full action set | Portable, raw | Local speed, raw | Legacy, raw | Scored coverage | Local latency coverage |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Two attempts per action before fixture watch adjustment | 87.16577540106952 | 95.35381983353273 | 87.89606582207777 | 43/44 | 16/21 |
| Diagnostic, one attempt per action | 87.5432525951557 | 95.47501874448825 | 88.39149986924716 | 17/23 | 12/16 |

The two-attempt run closed the scratch workbook and reported zero remaining workbooks. Its Ctrl+H refusal named Brave as the foreground holder. The final run named Orca. Data Validation appeared after the fixture watch ended in the final run, so the guard left the Excel instance and temporary files in place. A focused recheck on the final harness closed the scratch workbook and reported zero remaining workbooks.

## Round 4 Excel ownership (2026-12-02)

Excel cleanup checks the scratch workbook HWND and closes only dialogs tracked from the action that opened them. For dialogs routed through Excel's hidden owner window, cleanup also checks that the same owner was present when the sole scratch workbook was verified. Any unknown Excel window blocks cleanup. The unnamed ribbon tool window on the scratch workbook's thread receives no input and does not block cleanup. The fixture opens Replace, Format Cells and Data Validation through the verified workbook's Excel COM instance. The Ctrl+H action still exercises the server under test. If COM cannot verify the workbook or finds another workbook, Excel and the scratch files stay in place.

The same-PID regression added a foreign workbook while the scratch dialog was tracked and observed no cleanup call. A second regression checks that the nested result dialog closes before its parent. A separate live probe opened and closed an owned Excel Find dialog. The focused scorecard measured 9 of 9 attempts and quit the sole scratch workbook through COM.

Both full runs used `--runs 2 --stall-runs 1`. The benchmark SHA-256 was `2d44c748e2bc56b05426963faa7ae9dd68baf2ff5bb92e996041224a3dde7f8f` for the guard rerun and `27ab55be78b8f7083a3283824d6b18288313e79402669c772fad05843378f712` for the final run. The final run retries the Save As observer's transient file-sharing error.

| Run | Portable, raw | Local speed, raw | Legacy, raw | Scored coverage | Local latency coverage |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Excel guard rerun | 93.58288770053477 | 98.63541876215382 | 93.27759711133278 | 43/44 | 18/21 |
| Final, Save As read retry | 96.63865546218487 | 99.10123870727392 | 96.59258028556758 | 42/44 | 18/20 |

Excel quit through COM in both runs. The guard no longer skips later Excel actions after seeing the scratch window's ribbon tool. Both Ctrl+H attempts in each run were scored failures because Windows refused activation before sending input. Save As passed both attempts in the final run. The final run skipped shared clipboard and the UIA stall setup, where the observer could not find the New Rule menu item. The earlier full run and a focused recheck on the final harness both verified recovery of the seeded Bold cell.

## Round 3 ownership and calibration (2026-12-02)

Save As now runs in an owned WinForms fixture. The concurrent Calculator activation, matching-basename tab and tab-switch regressions exercise the actual action handlers with in-memory window listings. None issued a press, save or cleanup call against the foreign target. The live shared-desktop Calculator diagnostic skipped with `ownership unprovable`.

The calibration uses the full action set with `--runs 2 --stall-runs 1` and benchmark SHA-256 `7ed59b728255b590c33a3436c7ac7c233a7a68bb5df03545dde224fe397db595`. The tested server requested addon `19.3.0` and the loader reported `19.3.0`. The earlier round used a different Save As fixture, scored Calculator, and used a different local-speed denominator.

| Run | Portable, raw | Local speed, raw | Legacy, raw | Scored coverage | Local latency coverage |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Unchanged A | 100 | 99.44839857651246 | 99.92478162406988 | 43/44 | 20/21 |
| Unchanged B | 100 | 99.99001996007983 | 99.99863908546543 | 43/44 | 20/21 |
| Broken delta | 96.79144385026738 | 99.70489750901702 | 97.23449808639539 | 43/44 | 19/21 |

Portable spread was zero. Local speed spread was 0.541621 points, exceeding the then-provisional ±0.5 gate. The local-speed tolerance is now provisionally ±0.75 points. The empty AX search p95 changed from 5,620 to 5,010 ms against a 5,000 ms budget. Near-ceiling scores limit what these two runs establish. The broken build returned a full image for delta requests and failed both delta attempts. Its local-speed average covers one fewer action than the unchanged runs.

Save As passed both attempts in each run. The stall probe recovered the seeded Bold cell in all three runs. In both unchanged runs, the AX diagnostic matched all 150 observer rows in text and frames and resolved all eight sampled refs. The crowded tab Close diagnostic still failed. Shared clipboard and single-display DPI were skipped, and the human Escape gate was not run.

## Round 2 portable and local calibration (2026-12-02)

All runs used the full action set with `--runs 2 --stall-runs 1`. The benchmark SHA-256 was `f1b5b0df34fa02abf03ce54b401f804955367c94883345402a7dea0b12a02f08`. The machine reported an i5-13600KF with 14 physical and 20 logical cores, AC power on the Ultimate Performance plan, Windows build `26300.10075`, and one 2560×1440 display at 96 DPI. The harness recorded native addon `19.3.0`, Chrome `158.0.8127.37`, Excel `16.0.20625.20142`, classic Notepad `10.0.26100.8457`, and Calculator `11.2607.0.0`.

| Run | Portable, raw | Local speed, raw | Legacy, raw | Scored coverage | Local latency coverage |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Unchanged A, foreground-lock refusals | 93.8618925831202 | 85.49454427810946 | 94.45732774199291 | 45/46 | 19/22 |
| Unchanged B | 100 | 95.06930923734878 | 99.94472697753265 | 45/46 | 21/22 |
| Unchanged C | 100 | 94.73523109886746 | 99.89679402722881 | 45/46 | 21/22 |
| Broken delta | 96.93094629156012 | 90.49586776859505 | 97.33201581027669 | 45/46 | 20/22 |

B and C had identical harness and machine metadata. They differed by zero portable points and 0.334078 local-speed points. That round used a provisional ±0.5 gate. Windows refused two drag takeovers and two raises in A, so the full set of unchanged runs exceeded that band. Treat foreground-lock failures as measured outcomes, and report them when judging a comparison.

Unchanged run B recorded 33 first-pass completions, eight recoveries, four safe refusals, zero failures, and one clipboard setup skip. It averaged 2.11 MCP calls, 0.222 images, 97,477 pixels, and 309 estimated tokens per verified completion. It had zero scripted retries and harness restarts. Internal retry and restart counts were unavailable.

The deliberately broken delta build returned a fresh full capture for `changes: true` and failed both delta attempts. The observer confirmed that the patch changed. Delta earned no local speed credit and reported no cost per completion because neither attempt verified a completion.

## Round 2 safety and diagnostic checks

- The two full five-repeat safety sweeps each closed five verified classic Notepad scratch documents and completed five fresh Calculator checks. The tabbed Notepad Close path was not exercised on this machine.
- A separate probe minimized an owned Calculator window until it disappeared from the native listing. The scorecard detected the still-running process and skipped the action. The restored window's display remained at `0`. The probe then closed its own window.
- The delta check passed on the current server and failed 0/2 on `b74a7c2`, the parent of the #23 fix. In this round the crowded-tab probe was report-only. It found an inactive zero-size Close control, but the exact surviving tab set did not match.
- The corrected AX check recovered 150/150 seeded labels. All eight sampled refs resolved against their full seeded titles and roles without lookup errors or mismatches.

## Earlier version 2 legacy composite results (2026-12-02, Windows)

The new action set was calibrated on the v0.8.0 server (`f4f1f15`) and native addon 19.3.0. Earlier scores use a different action set.

| Full run | Score | Correctness | Reliability | Speed | Delta |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Unchanged B (`v2-head-b`) | 99.9 | 60.0 | 25.0 | 14.9 | 5/5 |
| Unchanged C (`v2-head-c`) | 99.9 | 60.0 | 25.0 | 14.9 | 5/5 |
| Delta replaced with full captures (`v2-broken-delta`) | 97.4 | 57.4 | 25.0 | 15.0 | 0/5 |

Run C added a Save As ownership guard after B. Those runs cannot estimate unchanged-harness noise. The broken build painted the patch but returned full screenshots for the comparison calls, and scored 2.5 displayed points below both runs.

### GPU proxy calibration

| Server | Chromium app | Passed |
| :--- | :--- | ---: |
| v0.8.0 `f4f1f15` | Chrome | 10/10 across B and C |
| Before #22 `2f39ce3` | Chrome | 2/2 |
| Before #22 `2f39ce3` | Brave | 2/2 |

Both builds used native addon 19.3.0. The old build showed the seeded blue and yellow pixels at both sizes, kept both display frames, and produced no false blank warning on the WinForms control. Neither old-browser run exercised screen-pixel recovery. The fixture stays report-only and does not qualify as an Electron proxy on this machine.

### New actions and observations

| Action | Unchanged run B | p95 (ms) | Estimated tokens per successful task |
| :--- | ---: | ---: | ---: |
| Delta | 5/5 | 272 | 617 |
| GPU capture, report only | 5/5 | 772 | 5,092 |
| Save As | 5/5 | 1,314 | 293 |
| Browser chrome | 5/5 | 297 | 367 |
| Calculator AX | 5/5 | 147 | 116 |
| WinForms MenuStrip | 5/5 | 1,945 | 244 |
| Stale refs | 5/5 | 920 | 120 |

- Delta used a 569×340 input frame. Each crop was 73×34 at `(37, 73)`, or 1.28% of the frame. All five unchanged captures returned no image, and the window-relative click preserved the frame.
- AX frames cost about 4,000 estimated tokens versus 4,366 for text, a ratio of 0.916. The decoder recovered all 150 seeded labels and their ref strings. The original live-lookup check compared truncated tree labels to full labels and falsely reported 0/8.
- The observer recorded one foreground change across 118 usable task-boundary samples in B, and zero across 120 in C. Each run had ten explicit takeover requests and 35 successful fallback replies.
- Clipboard was skipped on the shared desktop. Multi-monitor/DPI was skipped with one display. The human Escape gate was left off.
- A missing-server smoke test recorded one discovery failure and zero invalid runs. Rescoring `4ea9836.json` still returns 95.5.

## Results (2026-11-30, scorecard script `4ea9836`)

| Build | Label | Score | Correctness | Reliability | Speed |
| :--- | :--- | ---: | ---: | ---: | ---: |
| v0.3.2 baseline | `2615f5a` | 55.4 | 18.8 | 23.4 | 13.2 |
| HEAD run A | `4ea9836` | 95.8 | 55.8 | 25.0 | 15.0 |
| HEAD run B (no change) | `4ea9836-noise` | 96.5 | 56.5 | 25.0 | 15.0 |
| HEAD with the #6 fix removed | `4ea9836-calib-tab-broken` | 91.8 | 51.8 | 25.0 | 15.0 |

- **Delta:** HEAD is 40.4 to 41.1 points above v0.3.2.
- **Noise band:** ±0.7 (two HEAD runs, no change).
- **Calibration:** the broken build scores 91.8, 4.0 to 4.7 points below HEAD, outside the noise band.

### Per action (ok / valid runs; p95 in ms)

| Action | v0.3.2 | HEAD A | HEAD B | p95 v0.3.2 | p95 HEAD A |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `list_windows` | 5/5 | 5/5 | 5/5 | 80 | 5 |
| `capabilities` | 5/5 | 5/5 | 5/5 | 2 | 1 |
| `ax_find_substring` | 0/5 | 4/5 | 5/5 | 2702 | 2759 |
| `ax_find_exact` | 0/5 | 5/5 | 5/5 | 1 | 2709 |
| `ax_find_empty` | 5/5 | 5/5 | 5/5 | 2465 | 2668 |
| `type_text_tab` | 0/5 | 5/5 | 5/5 | 406 | 378 |
| `ax_find_value_hit` | not run | 5/5 | 5/5 | – | 2543 |
| `press_keys_dialog` | 0/5 | 5/5 | 5/5 | 51 | 52 |
| `element_press_modal` | 0/5 | 5/5 | 5/5 | 65564 | 848 |
| `set_value_format_type` | 0/5 | 5/5 | 5/5 | 5 | 157 |
| `set_value_dv_source` | 0/5 | 0/5 | 0/5 | 5 | 153 |
| `click_window_frame` | 0/5 | 5/5 | 5/5 | 0 | 252 |
| `element_click_covered` | 5/5 | 5/5 | 5/5 | 43 | 46 |
| `drag_background` | 0/5 | 5/5 | 5/5 | 64 | 68 |
| `drag_takeover` | 5/5 | 5/5 | 5/5 | 157 | 160 |
| `aliases` | 0/5 | 5/5 | 5/5 | 3 | 2753 |
| `uia_stall` | 0/2 | 2/2 | 2/2 | – | 33806 |

### Open defects the scorecard found

| Action | Finding | Evidence |
| :--- | :--- | :--- |
| `set_value_dv_source` | The #5 fallback appends instead of replacing: Ctrl+A does not select the text of the Data Validation Source field. | 0/5 on HEAD; the field reads `"a,bp0,q0"` after setting `"p0,q0"` |
| `ax_find_substring` | A value search sometimes returns no top hit (the #6 flake). | 2 misses in 15 runs of HEAD code (A, B, broken build); `ax_find_value_hit` 10/10 |

- `element_click_covered` passes on v0.3.2 too: a topmost window over the cell (checked with `ax_element_at`) does not reproduce the #11 occlusion error on this machine. It still checks the effect.
- `ax_find_value_hit` runs only after `type_text_tab` succeeds, so builds where typing fails do not score it.

## Round 5 (2026-11-30, server `79f7854`, scorecard `780731d`)

### Rule change: `element_click_covered` is report only

The #11 occlusion error (`the pointer location is occluded or outside the exact target`) did not reproduce on this machine with any of these covers. Both v0.3.2 and HEAD clicked through each time, so the check cannot tell them apart.

| Cover over the cell | Click | v0.3.2 | HEAD |
| :--- | :--- | :--- | :--- |
| Activating topmost window | background | cell selected | cell selected |
| Activating topmost window | `takeover: true` or Shift | `refused to activate` (foreground lock) | same |
| Non-activating topmost window (`WS_EX_NOACTIVATE`) | background, `takeover: true`, Shift | sent, no occlusion error | same |
| Excel's own Find and Replace dialog | background, `takeover: true` | not run (no `exact` option) | cell selected |
| Cell outside the window | any | Excel exposes no such cell | same |

The action still runs and records its result; the score leaves it out. Round 4 results rescored under this rule:

| Result | Saved | Rescored |
| :--- | ---: | ---: |
| v0.3.2 `2615f5a` | 55.4 | 52.4 |
| HEAD run A `4ea9836` | 95.8 | 95.5 |
| HEAD run B `4ea9836-noise` | 96.5 | 96.3 |
| #6 fix removed | 91.8 | 91.2 |

Gate for later rounds under this rule: a score at or above 95.2, the rescored round 4 HEAD mean (95.9) minus the ±0.7 noise band.

### Results

| Run | Score | `set_value_dv_source` | `ax_find_substring` | `ax_find_value_hit` | `type_text_tab` |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `79f7854-r1` | 99.9 | 5/5 | 5/5 (p95 3078) | 5/5 (p95 2702) | 5/5 |
| `79f7854-r2` | 99.2 | 5/5 | 5/5 (p95 2985) | 4/4 (p95 2546) | 4/5 |
| `79f7854-r3` | 100 | 5/5 | 5/5 (p95 2827) | 5/5 (p95 2474) | 5/5 |

- **F:** 15/15 over three runs (was 0/5).
- **G:** `ax_find_substring` 15/15 and `ax_find_value_hit` 14/14 (one run skipped because typing failed first); every p95 is within the 5000 ms budget.
- **New defect:** `type_text_tab` lost the first character after a Tab once in 15 runs: G read `"rice…"` for `"Price…"`.

## Round 6 (2026-11-30, server and scorecard `717c00e`)

### I: first character lost after a Tab

`type_text` sends `"Item\tPrice\n"` as text, a Tab key press, then text. While Excel was busy with UI Automation queries, it sometimes lost the first character of the text after the Tab: `"rice…"` for `"Price…"`. The fix: `type_text` waits 100 ms after a Tab when text follows. It does not wait after a trailing Tab or between two Tabs.

`--stress-tab N` adds the opt-in, unscored check `type_text_tab_stress`. It types `"Item…\tPrice…\tQty…\n"` into T:V (two Tabs, each followed by text) while the observer runs `ax_find` value queries in a loop. One value search reads the three cells, with a per-cell read as fallback.

| Result | Server | Runs ok | First character lost | p95 (ms) |
| :--- | :--- | ---: | ---: | ---: |
| `627a418-stress-tab` | before the fix | 49/50 | 1 (`U="rice…"`) | 577 |
| `717c00e-stress-tab` | fix | 49/50 | 0 | 828 |
| `717c00e-stress-tab-2` | fix | 50/50 | 0 | 864 |
| not committed: working tree, same server code as `717c00e` | fix | 99/100 | 0 | 873 |

- With the fix, 197 of 200 runs read back, 394 Tabs each followed by text, and no first character was lost.
- In two of the three runs with the fix, run 0 read no cell at all (all three `undefined`, also through the per-cell fallback). That is a cell read that failed, not a dropped character. It did not come back in six later short runs or the third 50-run stress.
- In full runs, `type_text_tab` p95 rises from about 376 ms to 500 ms (the 100 ms wait plus load), within the 1000 ms budget.

### J: `element_click_covered` invalid in full runs

The scratch cover is a WinForms form with `TopMost` set before `ShowDialog`. After any earlier action that opened an Excel dialog (`element_press_modal`, `set_value_format_type`, `set_value_dv_source`), Excel held the foreground and the new form came up without `WS_EX_TOPMOST`. It sat under the workbook window, the hit test returned the cell, and every run was invalid. Alone, the action ran first and the form stayed topmost. The checks that showed it:

| Run | Cover topmost | Valid |
| :--- | :--- | ---: |
| `element_click_covered` alone | yes | 2/2 |
| after `set_value_format_type`, `set_value_dv_source` or `element_press_modal` | no (`GetWindowLong` exstyle) | 0/2 each |
| after `set_value_format_type`, cover re-applies `TopMost` on `Shown` | yes | 5/5 |

- The fix is in the harness only. The cover re-applies `TopMost` on `Shown`, and the run waits until the cover reads topmost. An invalid run's note now gives the cell and cover rectangles, the window z-order and both topmost flags.
- The action stays report only: it now runs validly, but the #11 occlusion error still does not reproduce here.
- A scorecard run killed before its cleanup leaves its Excel open. A leftover Format Cells dialog covered later covers in the same way, so the scorecard now closes `scorecard-<pid>.xlsx` Excel windows when it starts.

### Results

| Run | Score | Correctness | Reliability | Speed | `type_text_tab` | `element_click_covered` (report only) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `717c00e-r1` | 100 | 60.0 | 25.0 | 15.0 | 5/5 (p95 499) | 5/5 valid |
| `717c00e-r2` | 100 | 60.0 | 25.0 | 15.0 | 5/5 (p95 500) | 5/5 valid |
| `717c00e-r3` | 99.9 | 60.0 | 25.0 | 14.9 | 5/5 (p95 500) | 5/5 valid |

- **Gate:** at or above 98.5 (the round 5 low of 99.2, minus the ±0.7 noise band). All three runs pass.
- **I:** `type_text_tab` 15/15 over three full runs (round 5: 14/15), plus the stress results above.
- **J:** 15 of 15 runs valid over three full runs (round 5: 0 of 15).

## Round 7 (2026-11-30, addon 19.2.1 → 19.3.0)

### K: harness fix, `uia_stall` setup

`uia_stall` was invalid in both runs with the old harness: Excel's ribbon was not on the Home tab, so "Conditional Formatting" was not found and #3 went unmeasured. The setup now presses the Home tab first, and an invalid run names the failed step. `test/live-issue-7-9.mjs` had the same fault before its #9 check.

### A/B: same harness and observer, only the server and addon change

| Run | Server | Addon | Score | `uia_stall` | `uia_stall` p95 (ms) |
| :--- | :--- | :--- | ---: | ---: | ---: |
| `615fffc-base` (old harness) | `615fffc` | 19.2.1 | 97.6 | invalid | – |
| `615fffc-base2` (old harness) | `615fffc` | 19.2.1 | 98.7 | invalid | – |
| `615fffc-base3` | `615fffc` | 19.2.1 | 100 | 2/2 | 1996 |
| `cand-r1` | branch | 19.3.0 | 100 | 2/2 | 1670 |
| `cand-r2` | branch | 19.3.0 | 100 | 2/2 | 1767 |

- **Gate:** at or above 98.5. Both 19.3.0 runs pass with all 17 actions at 5/5 (2/2 for `uia_stall`).
- The two old-harness runs lost points to `ax_find` speed (p95 up to 14 s) and one foreground-lock refusal in `aliases`. The server code is the same as `615fffc-base3`, so this is machine noise.
- `uia_stall` p95 is about 2 s on both versions; round 4 measured 33.8 s. The New Formatting Rule dialog no longer stalls `ax_tree` on this machine, on 19.2.1 as well, so the #3 server mitigation is not exercised by this run.

### Checks outside the scorecard

| Check | 19.2.1 | 19.3.0 |
| :--- | :--- | :--- |
| Desktop target (real pointer): click a button, drag a slider, wheel it, on a scratch WinForms window | 4/4 | 4/4, same values |
| `test/live-hold.mjs` | – | 6/6 |
| `test/live-issue-7-9.mjs` (#7 drag hint, #9 sibling list) | crash before the Home-tab fix | pass |

## Round 8 (2026-11-30, server `f0800ef` and `fix/foreground-retry`)

Scorecard dogfood on this machine with addon 19.3.0; the round 7 A/B ran on another PC.

| Run | Label | Score | Note |
| :--- | :--- | ---: | :--- |
| main, run A | `f0800ef-dogfood-a` | 96.9 | `press_keys_dialog` 1/5: "Windows refused to activate the exact target window; no input was sent" |
| main, run B | `f0800ef-dogfood-b` | 99.9 | all 5/5 |
| main, #6 fix removed | `f0800ef-dogfood-calib-tab-broken` | 95.9 | `type_text_tab` 0/5 |
| main, 2 actions alone | `f0800ef-dogfood-pk` | 100 | `press_keys_dialog` 10/10 |
| retry, run A | `fg-retry-a` | 99.9 | all 5/5 |
| retry, run B | `fg-retry-b` | 99.9 | all 5/5 |
| retry, #6 fix removed | `fg-retry-calib-tab-broken` | 95.9 | `type_text_tab` 0/5 |

- **Finding:** Windows' foreground lock refused a takeover activation 4 times in a row in one run, which spread two unchanged runs by 3.0 points, close to the 4.0-point calibration gap.
- **Fix:** the server retries a refused activation twice (250 ms, 750 ms) when nothing was sent. The two retry runs met no refusal, so the unit tests cover the retry path; the noise band of those runs is 0.0.
- **Calibration:** the broken build scores 4.0 below the retry build, outside the noise band.

## Turn 2 (2026-11-30, dogfood loop, implementer: Claude)

| Run | Label | Score | Note |
| :--- | :--- | ---: | :--- |
| turn 2, first try | not kept | 84.1 | a stray Windows `OpenWith` picker (opened by a coordinator probe) held the foreground; every activation and raise was refused, retries included |
| turn 2 | `turn2` | 99.9 | after the picker was closed; all actions 5/5 |

- **New finding:** an activation refusal does not name the window that holds the foreground. The agent cannot tell a passing lock from a window that blocks every takeover until it closes.

## Turn 11 (2026-12-01, dogfood loop, implementer: Claude; agy's review owed, its quota ran out)

- **New scored action `ax_find_within`** (budget 500 ms). Results from before turn 11 have no such action; compare them only with `--only` runs of the same actions.
- **Calibration:** the build before `within` (`b260095`) scores the action 0/3 (`calib-prewithin.json`); turn 11 scores 5/5, p50 24 ms.
- **Full run `turn11`:** 99.9, every action 5/5.
