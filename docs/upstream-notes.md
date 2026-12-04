# Upstream notes

paotui supports Windows 11 only (build 22000 or later).

Defects in the oh-my-pi desktop addon (`@oh-my-pi/pi-natives` 19.2.1; the 19.3.0 release notes list no fix for them) that this server can only mitigate. Each entry gives the repro, what the server does about it, and what a native fix would look like. Found while driving Excel for Microsoft 365 on Windows 11 (build 26300).

## Windows: a UI Automation call blocks the session's only worker (#3)

**Repro**: Excel → Home → Conditional Formatting → New Rule…; `ax_tree` on the "New Formatting Rule" dialog. The native call never returns.

**Effect**: every request of a `DesktopSession` runs on one worker thread; `cancel()` does not interrupt a UIA call in progress, and `close()` times out waiting on its channel.

**Server mitigation**: AX calls have a shorter deadline (`ax_timeout_ms`). A call past it abandons the session and the next call opens a new one. Window, display and application listings use a second session, so they answer while the main one is stuck.

**Native fix**: a per-call deadline inside the UIA walk that returns a partial tree, or a UIA worker that can be abandoned without wedging the session.

## Windows: UIA Invoke is synchronous while a modal is up (#4)

**Repro**: Find and Replace (Ctrl+H), Find what "-", `element_press` on "Replace All". Excel shows its "We made N replacements" message box.

**Effect**: `axPerform` blocks until the message box closes, or fails after about 60 s with `AxFailed: UI Automation failed`, although the press took effect.

**Server mitigation**: `element_press` and `menu_select` watch the target process's windows. A new window ends the wait with a "delivered, do not repeat" reply and recycles the blocked worker.

**Native fix**: post the invoke (or run it on a thread that can be abandoned) and return once it is dispatched.

## Windows: posted mouse drags are ignored by some apps (#7)

**Repro**: Excel, "Jan" in D1, D1 selected. With `fallback`, `drag` from the fill handle down to row 12. The reply is `drag: sent`; D2:D12 stay empty. With `takeover: true` or the default `prefer`, the series fills.

**Effect**: the background route posts mouse messages; Excel's fill handle reads the real cursor and button state, so it never sees a drag. Native cannot tell, so it reports success.

**Server mitigation**: a background drag reply and the tool description tell the caller to check the result and rerun once with `takeover: true`.

**Native fix**: raise `BackgroundUnavailable` for drags into windows known to read the real pointer, so the `fallback` setting takes over by itself.

## Windows: the UIA value write does not stick on classic Win32 edit and combo boxes (#5)

**Repro**: Format Cells → Number → Custom → "Type:"; `element_set_value` "dd-mmm-yyyy". Native reports `AxFailed: wrote 11 characters, but the field now reads "General"`. Same on Page Setup "Rows to repeat at top:" and the Data Validation "Allow:" and "Source:" fields.

**Server mitigation**: `element_set_value` selects the field's text, types the value through the element input route and reads it back.

**Native fix**: for Win32 `Edit` and `ComboBox` classes, send `WM_SETTEXT` or `CB_SELECTSTRING` and notify the parent (`EN_CHANGE`, `CBN_SELCHANGE`).

## Windows: takeover needs a foreground window (#2, #5)

**Repro**: a session where `GetForegroundWindow()` returns null (for example a remote or headless desktop). Any takeover fails with `InputFailed: cannot save the current foreground window`.

**Server mitigation**: `prefer` tries background input when there is no previous foreground window to restore. `fallback` already tries background input first. If the app needs the foreground, use an accessibility action that can run in the background or ask the user to bring the target forward.

**Native fix**: allow takeover without a window to hand focus back to, and report that focus was not handed back.

## Windows: synthetic input is refused when target integrity cannot be read (#27)

**Reported repro**. On Windows 11 build 26300, `press_keys` with `takeover: true` on a focused Hermes desktop window returned `PermissionDenied: … cannot read process … integrity token; no input was sent`. The installer's AppContainer access grant suggests a restricted process. The grant alone does not establish the window owner's token type. [paotui #27](https://github.com/zznabil/paotui/issues/27)

**Native cause**. Win32 `uipi_block` already opens the target with `PROCESS_QUERY_LIMITED_INFORMATION`. It refuses synthetic input when it cannot read the target integrity and separately refuses targets whose integrity is confirmed higher than the caller's. Window input and the native button route use this check. [Pinned addon source](https://github.com/can1357/oh-my-pi/blob/v19.3.0/crates/natives/src/desktop/win32/window.rs#L511-L544)

**Server mitigation**. After a window-target refusal, read the current state with `ax_find` or `ax_tree`. If the action is still needed, use `element_focus`, which can bring the window to the front. Try `element_press` once and verify the result with AX. After a button refusal, verify with AX and ask the user to act manually if the action is still needed or the state cannot be verified. Takeover uses the same native check. The Calculator live test verified the AX route after focusing the digit button. It did not reproduce the token-query refusal.

**Native follow-up**. Add actionable guidance for the unreadable-handle and unreadable-token diagnostics. Preserve the higher-integrity refusal and secure desktop checks. [oh-my-pi #21393](https://github.com/can1357/oh-my-pi/issues/21393)

## WinForms TreeView items have no names (2026-11-30, dogfood turn 8)

**Repro:** a .NET Framework WinForms `TreeView` (class `SysTreeView32`) with nodes `Workspace > src > index.mjs, tools.mjs`, all expanded.
- `ax_tree` (also with `all: true`) lists the items as role `tree`, `nativeRole: "Tree"`, with no title; `ax_find {title: "tools.mjs"}` and `{role: "treeitem"}` return `[]`. The items do support press, expand, collapse and select.
- The .NET UI Automation client (`UIAutomationClient`, raw view) sees only a `Pane` with no children for the same control.
- **Effect:** an agent cannot find a tree item by name. Workarounds: `element_press` / `select` on the unnamed items in order, or keyboard navigation in the tree.

## element_press on a WinForms tab takes about 4 s without a foreground window

agy's session (no foreground window) measured 4010 ms for `element_press` on a `TabItem`. In a session with a foreground window, the same press takes 12 to 54 ms, and `action: "select"` 12 ms. Not reproduced outside a session without a foreground window. agy's turn 9 timing in that session: default, `select` and `press` each took 4002 to 4013 ms, all inside native `axPerform`, not in the server's action watch. The native addon appears to wait 4 s for a foreground change that cannot happen there.

## Chromium UI Automation Invoke can take the foreground (#39)

Chrome for Testing 158.0.8127.107 ran an isolated `--app` behind scratch Notepad. In the original check, the 19.3.0 addon refused `element_press` before sending an action.

A direct UI Automation `InvokePattern.Invoke()` on the HTML button incremented its AX-visible counter from 1 to 2. The foreground HWND changed from Notepad to a Chrome-owned HWND during the call.

**Server mitigation**: in `prefer` and `fallback`, paotui uses the window ID from the native refusal, verifies the target owns the foreground, and retries once. It hands focus back if the target still owns the foreground. In `refuse`, paotui does not activate the target.
