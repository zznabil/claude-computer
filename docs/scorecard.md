# MCP scorecard

The scorecard gives one number, 0 to 100, for how well a build of this server serves agents on a real Windows desktop. Each round of work MUST keep the score or raise it beyond the noise band.

## How it measures

- **Two servers.** The server under test performs each measured action. A separate observer server (always this repo's code) sets up state and checks the effect through accessibility. A check never trusts the reply text of the server under test.
- **Own apps only.** The suite opens its own Excel with `/x` on a throwaway workbook in `%TEMP%` and a scratch WinForms window. It closes both when it ends. It never touches other windows.
- **No images for a model.** `drag` needs a screenshot frame for its coordinates; the script reads only the frame size from that reply.
- **Runs.** Each action runs 5 times (`--runs`); `uia_stall` runs 2 times (`--stall-runs`), because one stall costs up to 130 s on v0.3.2.

## Score

| Part | Weight | Per action | What it rewards |
| :--- | ---: | :--- | :--- |
| Correctness | 60 | runs with the effect seen, an honest reply and no error, divided by valid runs | doing the right thing and saying so |
| Reliability | 25 | 1 minus the share of runs that timed out | no stalls or wedged sessions |
| Speed | 15 | `min(1, budget / p95)` | p95 latency within its budget |

Score = 60 × mean correctness + 25 × mean reliability + 15 × mean speed, over scored actions with at least one valid run. Each scored action has equal weight. `node test/scorecard.mjs --rescore <result.json>` recomputes a saved result with the current rules.

- **False failure:** the reply is an error, but the effect happened.
- **False success:** the reply is not an error, but the effect is missing.
- **Invalid run:** the observer could not set up the state (for example a dialog did not open). It counts in `invalid`, not against the server.

## Actions and budgets

| Action | Issue | Effect the observer checks | p95 budget (ms) |
| :--- | :--- | :--- | ---: |
| `list_windows` | #3 | JSON list contains the workbook window | 200 |
| `capabilities` | | JSON object with a backend | 300 |
| `ax_find_substring` | #8 | `value: "Bold", limit: 1` returns the cell that reads exactly "Bold" (seeded after "ExtraBold" and "Bolder") | 5000 |
| `ax_find_exact` | #8 | `exact: true` returns only "Bold" | 5000 |
| `ax_find_empty` | #9 | text of an empty result parses as `[]` | 5000 |
| `type_text_tab` | #6 | `"Item…\tPrice…\n"` fills two adjacent cells | 1000 |
| `ax_find_value_hit` | #6 | a value search finds the text the observer just read in a cell (hit rate) | 5000 |
| `press_keys_dialog` | #2 | Ctrl+H opens exactly one Find and Replace; the reply is not an error | 1000 |
| `element_press_modal` | #4 | Replace All opens the message box; the call returns without error | 3000 |
| `set_value_format_type` | #5 | Format Cells → Custom → Type: reads "dd-mmm-yyyy" | 2000 |
| `set_value_dv_source` | #5 | Data Validation → Source: reads the new list | 2000 |
| `click_window_frame` | #11 | after `reset_session`, `frame: "window"` click selects the cell | 1000 |
| `element_click_covered` | #11 | `element_click` on a cell under a topmost scratch window selects it. Report only, not scored (see round 5). | 1000 |
| `drag_background` | #7 | fill-handle drag fills to "Apr", or the reply says to rerun with `takeover: true` | 2000 |
| `drag_takeover` | #7 | the same drag with `takeover: true` fills to "Apr" | 2000 |
| `aliases` | #10 | `raise_window({target})` and `target: "window:<id>"` are accepted | 5000 |
| `uia_stall` | #3 | `ax_tree` on New Formatting Rule: `list_windows` during the stall answers within 1 s, and `ax_find` works again after the dialog closes | 40000 |

## Run it

1. Unlock the screen; the suite needs a foreground window for takeover.
2. Close nothing; the suite opens and closes its own Excel.
3. Run `node test/scorecard.mjs` from the repo root. It writes `test/scorecard-results/<short sha>.json`.
4. To score another build, extract it and pass its root: `git archive 2615f5a | tar -x -C %TEMP%/cc-score-v032`, then `node test/scorecard.mjs --server %TEMP%/cc-score-v032 --label 2615f5a`. The addon loads from the shared data folder, so no install is needed.
5. `--only a,b` runs some actions; a partial run MUST NOT be compared with a full one.

## Calibration

- **Broken build:** a copy of HEAD with the #6 fix removed (`type_text` sends `\t` as text) MUST score lower than HEAD by more than the noise band.
- **Noise band:** two HEAD runs without changes give the band (`|run A − run B|`). A later round MUST NOT lower the score by more than it.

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

Gate for later rounds: at or above 95.1 (rescored round 4 low run 95.5, noise ±0.4 at most from the rescored pair; the brief's ±0.7 band is kept as the stricter bound: 95.9 − 0.7 = 95.2).

### Results

| Run | Score | `set_value_dv_source` | `ax_find_substring` | `ax_find_value_hit` | `type_text_tab` |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `79f7854-r1` | 99.9 | 5/5 | 5/5 (p95 3078) | 5/5 (p95 2702) | 5/5 |
| `79f7854-r2` | 99.2 | 5/5 | 5/5 (p95 2985) | 4/4 (p95 2546) | 4/5 |
| `79f7854-r3` | 100 | 5/5 | 5/5 (p95 2827) | 5/5 (p95 2474) | 5/5 |

- **F:** 15/15 over three runs (was 0/5).
- **G:** `ax_find_substring` 15/15 and `ax_find_value_hit` 14/14 (one run skipped because typing failed first); every p95 is within the 5000 ms budget.
- **New defect:** `type_text_tab` lost the first character after a Tab once in 15 runs: G read `"rice…"` for `"Price…"`.
