# Review and live verification log

| Issue | Verification on the named historical build | Evidence limit |
| :--- | :--- | :--- |
| [#2](https://github.com/zznabil/paotui/issues/2) Keyboard opens a dialog | `adc5966`: Ctrl+H named the Excel Find and Replace HWND in 51 ms | Passed in a foreground session; headless activation had blocked the earlier run. |
| [#3](https://github.com/zznabil/paotui/issues/3) Stalled AX | `44529d1`: tree timed out at 31,007 ms; list answered in 1–2 ms; reset in 2,016 ms | `fe3484b` fixed the read-only timeout wording. |
| [#4](https://github.com/zznabil/paotui/issues/4) Modal Invoke | `b44b712`: Replace All returned in 2,364 ms and named the new modal | The first pass did not establish that the modal could be dismissed. |
| [#5](https://github.com/zznabil/paotui/issues/5) Classic value write | `858674e`: typed fallback updated Format Cells; `79f7854`: Data Validation Source read back 15/15 | Early runs without foreground did not exercise the typed fallback; Source once appended instead of replacing. |
| [#6](https://github.com/zznabil/paotui/issues/6) Tab in typed text | `48b827e`: Excel A1/B1 read “Item”/“Price”; follow-up 4/4 | Value search sometimes missed despite successful typing. A later stress run exposed a separate first-character drop. |
| [#7](https://github.com/zznabil/paotui/issues/7) Background drag | `10a494a`: returned a takeover hint for Excel’s fill handle | “Sent” alone did not prove a fill. |
| [#8](https://github.com/zznabil/paotui/issues/8) Exact AX ranking | `f015519`: “Bold” ranked first and `exact: true` returned only “Bold” | A later value-search check still exposed intermittent misses. |
| [#9](https://github.com/zznabil/paotui/issues/9) Sibling hint | `45e1d50`: empty result stayed JSON `[]`; the sibling hint arrived as a separate resource | A sibling can own the control; the hint does not choose the target. |
| [#10](https://github.com/zznabil/paotui/issues/10) Target aliases | `fa27aee`: `ax_tree` accepted `window:<id>`; `raise_window({target})` reached native | Alias validation does not establish activation. |
| [#11](https://github.com/zznabil/paotui/issues/11) Coordinate frame | `9089dc2`: window-local click after reset selected B2; covered click succeeded | Subsequent scorecards could not reproduce the occlusion defect and kept covered click report-only. |

**TL;DR:** These checks record what historical builds did, not current-release sign-off.  
Original baseline: `v0.3.2` (`2615f5a`); review branch: `fix/mcp-smooth`.

## Review decisions

| Reviewed build | Decision | Evidence |
| :--- | :--- | :--- |
| `c7fbeaf` | Blocked despite 43/43 unit checks | Delivered modal held input; Enter/Escape returned `InputBusy` and AX timed out. |
| `d73b608` | Blocked | The child process freed the modal, but JSON IPC broke real image frames. |
| `858674e` | Approved | Real PNGs through screenshot, observe and zoom; the regression failed without advanced IPC serialisation; 44/44 tests. |
| `cb1ea30` | Scorecard approved | Independent observer and known-broken Tab calibration; the reviewer’s 9-action subset was not a full takeover run. |
| `79f7854` → `717c00e` | Approved after follow-up | Source 15/15, substring 15/15, value hit 14/14; reviewer’s later Tab stress 50/50 and the topmost cover valid 15/15 across three runs. |
| [`be2eec5`](https://github.com/zznabil/paotui/pull/15) → `bb17a13` | Activation-retry review and live repair passed | Retry only after confirmed no-send. After three refusals, name the foreground holder or explain why no app window is listed. |
| `d27855b` | Reverted | The 2-second AX result cache hid another server’s changes. Fresh native traversal remained the limiting cost. |
| `dfa956c` → `b5b6241` | Grid read change approved | Empty value searches on the WinForms fixture fell from about 3.1 s to 1.4 s; Google Sheets joined the grid check. |
| `cb90ba2` | Approved | Recycled-session reply gives a single re-read instruction; slow foreground-less tab selection remained a native limit. |

[Full review notes and commands](https://github.com/zznabil/paotui/blob/v0.12.0/docs/review-log.md) · Next: [Check the scorecard](scorecard.md) or [read the native limits](upstream-notes.md).
