# Review & Live Dogfood Log

Branch: `fix/mcp-smooth`  
Baseline: `v0.3.2` (`2615f5a`)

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
