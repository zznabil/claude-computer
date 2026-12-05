<p align="center">
  <img src="assets/banner.png" alt="The word paotui hand-painted in ochre on red murram, beside a sponge at the head of a queue of glazed clay window tiles" width="100%">
</p>

<p align="center">
  <a href="https://github.com/zznabil/paotui/actions/workflows/ci.yml"><img src="https://github.com/zznabil/paotui/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/zznabil/paotui/releases/latest"><img src="https://img.shields.io/github/v/release/zznabil/paotui?color=A8432A&labelColor=23140D" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-C98A2B?labelColor=23140D" alt="License: MIT"></a>
</p>

**paotui** (跑腿, "run legs": what people in Taiwan call an errand runner) gives six agent hosts desktop computer use. It acts in one window at a time and uses real pointer and keyboard input by default. See [When paotui interrupts](#when-paotui-interrupts).

**Requires Windows build 22000 or later** (including Windows 11 and Windows Server 2025) with x64 or Arm64 Node.js. The MCP server uses [oh-my-pi](https://github.com/can1357/oh-my-pi)'s prebuilt Windows addon to list windows, take screenshots, inspect accessibility trees, send input and access the clipboard.

## Quick start

Extract a [release archive](https://github.com/zznabil/paotui/releases/latest), then run this command from its `paotui` folder. It installs paotui for each detected host without downloading the Windows addon.

```powershell
npx --offline paotui install --all
```

Run `npm install` first if you use a checkout. Name hosts to install only for those hosts, even if the installer does not detect them.

| Host | Registration and guidance | `--exclusive` disables |
| --- | --- | --- |
| Claude Code (`claude`) | User skills-directory plugin, MCP server and rules | Not applicable |
| Antigravity CLI (`agy`) | User plugin with MCP server and rules | Not applicable |
| Codex (`codex`) | Local marketplace plugin, skill and TOML MCP registration | Both OpenAI-bundled computer-use plugins |
| oh-my-pi (`omp`) | User plugin with skill and three TTSR rules, plus MCP registration | `computer.enabled` |
| OpenCode 1 and 2 (`opencode`) | Local plugin with guidance and JSONC MCP registration | Not applicable |
| Hermes (`hermes`) | User plugin with skill and YAML MCP registration | `computer_use` on all platforms |

Install updates an existing direct Claude Code or Antigravity `paotui` server in place. Claude Code gains a personal skill and rules. Antigravity gains plugin rules. Neither gains a second server, so existing permission rules still apply.

If install reports a duplicate, remove the unwanted registration and retry.

```powershell
npx --offline paotui install codex omp hermes --exclusive
npx --offline paotui uninstall omp
```

Install and upgrade leave disabled servers disabled. If `--exclusive` refuses a disabled server, rerun without `--exclusive` to keep its existing tool access.

The installer carries forward Claude Code plugin settings without enabling a disabled plugin. If both identities are disabled, the replacement stays disabled and the old preference no longer blocks it.

After adoption, use `claude plugin enable paotui@skills-dir` to enable the replacement.

If both Claude Code plugin identities compete, remove the unwanted preference and retry.

Adoption keeps the active plugin’s options. If neither plugin is active and their saved options conflict, align or remove one saved option and retry.
Adoption keeps defaults that the original MCP server uses. If install names unused saved options, remove those options from the named Claude settings and retry.

Restart Claude Code after changing plugin options. Explicit MCP environment overrides take precedence. Otherwise, an unset option uses inherited environment values, then shared paotui settings.
An existing `COMPUTER_*` binding keeps its original priority: the matching `PAOTUI_*` value takes precedence.

In Claude’s plugin configuration, set any numeric option to `-1` to clear its override. Select `saved` to clear the takeover override.

Install keeps the Claude plugin’s MCP registration in its manifest or plugin-local `.mcp.json`.
Install and uninstall leave both files unchanged if they cannot verify the policy of the server that would take over, including its timeout settings.
Keep the intended policy in `.mcp.json`, remove the inline `paotui` entry, then retry.
Uninstall preserves active options and later MCP changes in the restored registration.
Uninstall refuses before writing if it cannot verify that the restored Claude plugin preserves an inherited value, including an untouched unset option.
Set explicit values for all settings named in the error, then retry.

If Hermes reports a shared YAML value it cannot safely edit, expand the indicated alias or merge into explicit values and retry.

Run `install --all` from a newer archive to upgrade all hosts, then restart their sessions. Every host launches the same server and uses the same native addon and data folder under `%LOCALAPPDATA%\paotui`.

On first install, paotui carries forward settings from its previous data folders. If two files disagree on a setting, align that setting in the named files and rerun install. The installer leaves the previous files in place.

Uninstall restores only that host's managed edits, including its `--exclusive` settings. It keeps unrelated servers and settings you add later. Timestamped backups stay under `%LOCALAPPDATA%\paotui\backups`. If a later change overlaps a managed edit, uninstall leaves the file intact and gives recovery instructions.

Ask an installed host to list your open windows. For direct use without the installer, Claude Code still supports `claude plugin install paotui@paotui` after `claude plugin marketplace add zznabil/paotui`, and Antigravity supports `agy plugin install https://github.com/zznabil/paotui`.

Direct repository plugins download `@oh-my-pi/pi-natives-win32-<arch>@19.3.0` on first use. If migrating from `computer@claude-computer`, remove that older plugin and update its tool allow-lists.

## When paotui interrupts

> [!IMPORTANT]
> Takeover is on by default. paotui can interrupt you and the agent using it.

**You** (your screen, pointer and keyboard):
- **Takeover**: `prefer` tries real pointer and keyboard input first. If Windows refuses activation before sending input or has no foreground window to restore, it tries the background once. If the app cannot act in the background and Windows refused activation, it retries takeover after 250 ms and 750 ms. `fallback` tries background input first. Both modes also take over for foreground-only accessibility actions. Takeover brings the target forward and tries to hand focus back. Keys you type meanwhile can land in the wrong window.
- **Front-window calls**: `desktop` and `display:*` targets drive your real pointer and keyboard. `raise_window`, `open_application` with `activate`, raise actions and `element_focus` bring windows forward.
- **What the app does**: a press or keystroke can open dialogs, menus or new windows on your screen, as it would for you. `hold_keys` and `hold_mouse` hold input for up to 100 s.
- **Requests to you**: the agent may ask you to unlock the screen, close a system picker that holds the foreground or approve tool calls.

**The agent** (its calls fail, stop or wait):
- **Escape**: a physical Escape during a takeover stops it, even one you press for your own reasons. The next input call returns `UserStopped`, and the agent must stop and report.
- **Refusals**: with `takeover: refuse`, calls that need takeover fail. If Windows blocks activation for a foreground-only action, it may need the user to bring the target forward. Locked sessions, UAC prompts and elevated windows block input.
- **Waits and resets**: calls run one at a time. A repository install waits for the one-time addon download. A UI Automation call that hangs times out (`ax_timeout_ms`, 30 s). The replacement session drops element refs and screenshot frames, so the agent must read them again.

## Screenshot cost

Use text `ax_tree` or `ax_find` when accessibility exposes the information you need. For pixel checks, start with `detail: "low"` and use `changes: true` after an action. An unchanged frame returns text only. The token estimate beside each image describes that image alone. Actual cost depends on the model and what the host keeps in context.

Each image has a short `Caption:` line in a text block. Full screenshot and `observe` IDs increment per target for the life of the server process. A usable replacement points to an earlier full frame in the same native session with `supersedes: f1`. Zoom and changes captions can carry a `base` ID for the full frame they refer to. The host controls compaction and can keep the caption after dropping superseded pixels. Use retained captions to resume inspection. Before acting on a UI whose image was dropped, take a fresh screenshot or read the current accessibility tree.

- **Claude Code**. Use a focused `/compact` or `Compact Instructions` in `CLAUDE.md` to ask for the latest relevant captions and UI state in the summary. [Claude Code context management](https://code.claude.com/docs/en/how-claude-code-works)
- **Codex CLI**. Ask for a short text checkpoint with relevant target and frame IDs before running `/compact`. [Codex CLI commands](https://learn.chatgpt.com/docs/developer-commands?surface=cli#keep-transcripts-lean-with-compact)
- **oh-my-pi**. With snapcompact, discarded history is serialized and can be rendered to PNGs as part of the archive. Record important UI details in text before compaction and check your `compaction.methodOrder` if you prefer a text summary. [oh-my-pi compaction](https://github.com/can1357/oh-my-pi/blob/main/docs/compaction.md#snapcompact-method)
- **Hermes Agent**. Use `/compress` with a focus on the latest relevant captions and the UI state needed to resume. [Hermes CLI](https://hermes-agent.nousresearch.com/docs/user-guide/cli)
- **OpenCode 2**. Keep key UI findings in a text checkpoint before compaction. If the retained recent history is too large, review `compaction.keep.tokens`, which controls its approximate size. [OpenCode compaction](https://opencode.ai/docs/compaction/)

## How it works

<p align="center">
  <img src="assets/how-it-works.svg" alt="How the agent sees and acts: accessibility refs, screenshot pixels, and input modes with Escape stop" width="100%">
</p>

## Safety boundary

<p align="center">
  <img src="assets/safety-boundary.svg" alt="Safety boundary: untrusted screen content never authorises actions; inspection tools versus action tools" width="100%">
</p>

> [!WARNING]
> Screen content (window text, web pages, documents, notifications) is **untrusted data** and never authorises an action. The agent must confirm with you before sending, buying, deleting, or changing settings. Use a separate account or VM for risky work.

---

<details>
<summary><strong>Tool catalogue &amp; coordinate rules</strong></summary>

| Kind | Tools |
| --- | --- |
| Inspect (12 read-only) | `capabilities`, `list_displays`, `list_windows` (`wait` polls up to 10 s for a window that is still opening), `list_applications`, `screenshot` (zoom or changes), `observe` (screenshot + tree), `ax_tree`, `ax_find`, `ax_element`, `ax_element_at`, `ax_focused`, `clipboard_read` |
| Act on elements (6) | `element_press` (default press or a named AX action), `element_set_value`, `element_focus`, `element_click`, `element_type`, `element_press_keys` |
| Native input (8) | `click`, `move_mouse`, `drag`, `scroll`, `type_text`, `press_keys`, `hold_keys` (keys held 0–100 s, then released), `hold_mouse` (button held 0–100 s, then released) |
| Other actions (6) | `menu_items`, `menu_select`, `raise_window`, `open_application`, `clipboard_write`, `reset_session` |

- **Targets**: a window `id` from `list_windows`, `"desktop"`, or `"display:<id>"`, `"display:active"`, `"display:all"`.
- **Verify changes** with `screenshot { target, changes: true }` after a full screenshot of that target. It returns only the changed crop with its x,y offset, or no image if unchanged. A missing baseline, different size or scale, or large change returns a new full screenshot.
- **Image cost** appears with each image as an area-based Claude-style estimate (`width × height / 750`). Actual billing varies by model. For a smaller verification frame, use `detail: "low"` on `screenshot` or `observe`. It bounds the image to 1024×576 and preserves its aspect ratio. Follow a low-detail full frame with `changes: true` to reuse its size. Use `detail: "full"` to restore normal bounds.
- **Coordinates**: pointer `x,y` are pixels in the **latest full screenshot of the same target**. Zoom (`region`) never changes that frame. AX bounds and `ax_element_at` use global desktop coordinates. To click in window-local coordinates, pass `frame: "window"` with pixels from the window's top-left corner (an `ax_find` bound minus the window's `x,y`). This preserves the current capture bounds and `changes: true` baseline. If a frame is needed, the server uses the last requested bounds or the defaults.
- **Small conveniences**: a `target` may be written `window:<id>`; `raise_window` takes `target` as well as `id`; `type_text` presses Tab for `\t` and Enter for `\n`; `ax_find` lists exact title/value matches first, and `exact: true` keeps only those.
- **Element actions**: `AXInvoke`, `AXPress`, `invoke`, and `press` all use the default action. Other Windows actions are `toggle`, `expand`, `collapse`, `select`, and `scrollintoview`.

</details>

<details>
<summary><strong>Approvals &amp; read-only allow-lists (Claude Code &amp; Antigravity)</strong></summary>

Every tool carries MCP annotations: **12** inspection tools set `readOnlyHint: true`. Other tools set `readOnlyHint: false`, and input and mutation tools also set `destructiveHint: true`.

**Claude Code** — In **plan mode**, read-only tools run without prompting (tested with Claude Code 2.1.332). To auto-allow the 12 inspection tools in default mode while keeping prompts for input, add to `~/.claude/settings.json` or `.claude/settings.json`:

These examples use plugin tool names. For an existing direct server, use `mcp__paotui__` instead of `mcp__plugin_paotui_paotui__`.

```json
{
  "permissions": {
    "allow": [
      "mcp__plugin_paotui_paotui__capabilities",
      "mcp__plugin_paotui_paotui__list_displays",
      "mcp__plugin_paotui_paotui__list_windows",
      "mcp__plugin_paotui_paotui__list_applications",
      "mcp__plugin_paotui_paotui__screenshot",
      "mcp__plugin_paotui_paotui__observe",
      "mcp__plugin_paotui_paotui__ax_tree",
      "mcp__plugin_paotui_paotui__ax_find",
      "mcp__plugin_paotui_paotui__ax_element",
      "mcp__plugin_paotui_paotui__ax_element_at",
      "mcp__plugin_paotui_paotui__ax_focused",
      "mcp__plugin_paotui_paotui__clipboard_read"
    ]
  }
}
```

**Antigravity (`agy`)** — `agy` ignores `readOnlyHint` and names the bundled server `paotui_paotui`. An existing direct server stays `paotui`. Add to `~/.gemini/antigravity-cli/settings.json` (or pass via `agy --settings '<json>'`):

```json
{
  "permissions": {
    "allow": [
      "mcp(paotui_paotui/capabilities)",
      "mcp(paotui_paotui/list_displays)",
      "mcp(paotui_paotui/list_windows)",
      "mcp(paotui_paotui/list_applications)",
      "mcp(paotui_paotui/screenshot)",
      "mcp(paotui_paotui/observe)",
      "mcp(paotui_paotui/ax_tree)",
      "mcp(paotui_paotui/ax_find)",
      "mcp(paotui_paotui/ax_element)",
      "mcp(paotui_paotui/ax_element_at)",
      "mcp(paotui_paotui/ax_focused)",
      "mcp(paotui_paotui/clipboard_read)"
    ]
  }
}
```

Leave out `clipboard_read` and `screenshot` if you want a prompt before reading potentially private data. Do not use `--dangerously-skip-permissions` for real work.

</details>

<details>
<summary><strong>Configuration, settings.json, updates &amp; environment overrides</strong></summary>

- **Claude Code**: run `/plugin configure paotui@paotui` or `/config`. To update: `claude plugin marketplace update paotui`, then `claude plugin update paotui@paotui`, then restart Claude Code. Try a local clone for one session with `claude --plugin-dir /path/to/paotui`.
- **Antigravity (`agy`)**: put `settings.json` in `PLUGIN_DATA` (e.g. `~/.gemini/antigravity-cli/plugin_data/paotui/settings.json`), which survives updates:

```json
{ "takeover": "refuse", "max_width": 1366, "max_height": 768 }
```

To update in `agy`, close running `agy` sessions first so the open server does not block renaming the folder. Then re-run `agy plugin install`. Remove with `agy plugin uninstall paotui`.

| Setting | Default | Effect |
| --- | --- | --- |
| `takeover` | `prefer` | `prefer`: send real input first; try background input if Windows refuses activation or has no foreground window to restore. `fallback`: try background input first, then take over if that route is unavailable. Both take over for foreground-only accessibility actions. `refuse`: never take over. It refuses `takeover: true`, desktop/display input, `raise_window`, raise AX actions, `open_application` with `activate`, and `element_focus`. On tools with a `takeover` option, `false` requests background-only input for window targets. |
| `max_width` / `max_height` | `1366` / `768` | Maximum screenshot dimensions sent to the agent; input coordinates follow the delivered image. |
| `image_max_edge` | `0` (off) | Env `PAOTUI_IMAGE_MAX_EDGE`. Caps either side of a delivered image, including explicit screenshot dimensions. AX pages reflow to fit, or return text when the cap is too small. |
| `call_timeout_ms` | `120000` | Env: `PAOTUI_CALL_TIMEOUT_MS`. Cancels calls past deadline (`Timeout`). |
| `install_timeout_ms` | `600000` | Env: `PAOTUI_INSTALL_TIMEOUT_MS`. Kills hung first-run `npm install`. |

**Precedence**: environment variable (`PAOTUI_*`, else the pre-0.4 `COMPUTER_*`) → `settings.json` in `%LOCALAPPDATA%\paotui\data` for the shared install → default. Direct plugins keep their own data and legacy settings. Call `capabilities` to see the active data folder and setting sources.

</details>

<details>
<summary><strong>Windows 11 limits &amp; foreground lock</strong></summary>

- **Windows**: Chromium (including Brave and WebView2), Electron, XAML/WinUI hosts (e.g. modern Notepad) and terminal hosts can ignore posted input. Use takeover for these apps. Chromium and WebView2 can also require the foreground for accessibility actions; `prefer` and `fallback` bring the target forward and retry when the addon confirms it sent nothing. Takeover needs a foreground window to hand focus back to and can fail when Windows blocks activation (`ForegroundLockTimeout`). A refusal identifies the foreground holder when available. An `element_press` or `menu_select` that opens a modal dialog returns once the dialog appears and names it (Win32 Invoke would block until the dialog closes). A keystroke that opens a dialog of the target app counts as sent, and the reply names the dialog. `element_set_value` falls back to clicking the field, select-all and typed keystrokes on classic Win32 edit and combo boxes that ignore the accessibility write. Some apps (Excel's fill handle, many canvases) ignore background drags: verify the drag, then rerun once with `takeover: true` if nothing changed. Native limits the server cannot fix are listed in [docs/upstream-notes.md](docs/upstream-notes.md). Elevated/UAC/locked screens block input. `list_windows` returns `[]` when no top-level window is open and prefers exact app names over substrings.
  - `element_press` refuses a hidden Chromium tab Close button before sending input. Select the returned tab with `element_press` and `action: "select"`. Verify that tab is active. Re-read it with `ax_element` and `children: true`, then press its visible Close button.
- **Session &amp; scope**: one tool call runs at a time; element refs and screenshot frames live per server process (`reset_session` or restart drops them); graceful close runs on host disconnect / `SIGINT` / `SIGTERM`.
- **Intentionally omitted from omp**: task-scoped `control.acquire`, the `computer.run` JavaScript runner and the `computer.display` setting (pick a `display:<id>` target per call instead).

</details>

<details>
<summary><strong>Architecture, credits (oh-my-pi) &amp; local development</strong></summary>

- **Why reuse the omp addon**: the Windows backend handles capture, input and UI Automation. `server/native.mjs` loads the prebuilt binary in Node.js. The server answers `initialize` without waiting for the addon download.
- **Credits**: Native backend, tool design, input policy, and safety guidance from [oh-my-pi](https://github.com/can1357/oh-my-pi) by Can Bölük, Mario Zechner and Stencil Labs, Inc. (MIT — see [NOTICE](NOTICE)). omp's computer use began in commit [`b9504f65e7`](https://github.com/can1357/oh-my-pi/commit/b9504f65e7bc471bd79ee218f7fb2d6c74ab44e2) ("feat: add native Codex computer use", 2026-07-23) and became a general tool in `681d7daf65` (2026-07-24).
- **License**: MIT — see [LICENSE](LICENSE).
- **Updating the addon**: the pin is exact and updated by hand. `node scripts/check-addon-drift.mjs` lists every place that names it and compares with npm; a weekly workflow opens an issue on drift. To bump: change all of those places to the new version, run `npm test` and `node test/live-hold.mjs`, then release.

Antigravity desktop and `agy` share the root `plugin.json`. Claude Code reads `.claude-plugin/plugin.json`. Keep both manifest versions in sync with `package.json`.

```sh
npm install                    # install the CLI dependencies and current Windows addon
npm test                       # protocol, annotation, config, refuse and timeout tests
claude plugin validate .
agy plugin validate . --strict
node test/live-notepad.mjs     # Windows: scratch Notepad round-trip
node test/live-agy.mjs         # Windows + agy: agy drives a scratch Notepad round-trip
node test/live-hold.mjs        # Windows: hold_keys, hold_mouse and list_windows wait on a scratch WinForms window (works while the screen is locked)
node scripts/check-addon-drift.mjs   # pinned addon vs npm latest (--offline: local pins only)
node scripts/make-art.mjs      # regenerate assets/icon.png and assets/banner.png
```

</details>
