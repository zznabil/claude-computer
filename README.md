# paotui

![Six agent hosts use the paotui MCP server over stdio; separate native sessions handle window listing and other calls on Windows.](assets/how-it-works.svg)

**TL;DR:** paotui (跑腿, ‘errand runner’) gives six agent hosts window-targeted desktop control on Windows.  
Requires Windows build 22000 or later (Windows 11 or Server 2025) and Node.js 18+ on x64 or Arm64. Uses [oh-my-pi](https://github.com/can1357/oh-my-pi)’s `@oh-my-pi/pi-natives-win32-<arch>@19.4.4`.

## Quick start

```mermaid
flowchart LR
    accTitle: Install paotui
    accDescr: Extract a release or prepare a checkout, run install, then restart the selected hosts. If the installer cannot safely edit a registration, follow its recovery instructions and rerun.
    A["Extract a release archive"] --> C["Run install for selected hosts"]
    B["Checkout: npm install first"] --> C
    C --> D{"Safe to register?"}
    D -->|Yes| E["Shared launcher, addon and data"]
    E --> F["Restart hosts; ask to list windows"]
    D -->|No| G["Read the refusal; resolve and rerun"]
```

From the `paotui` folder in a [release archive](https://github.com/zznabil/paotui/releases/latest), run:

```powershell
npx --offline paotui install --all
```

The archive includes the addon. `--all` selects detected hosts; it skips Claude Code when `claude` is not on `PATH`.

## Supported hosts

| Host | Registration | `--exclusive` disables |
| :--- | :--- | :--- |
| Claude Code (`claude`) | User skills-directory plugin, MCP and rules; refuses unmanaged paotui registrations | Not applicable |
| Antigravity CLI (`agy`) | User plugin, MCP and rules; preserves an existing direct server’s permission namespace | Not applicable |
| Codex (`codex`) | Local marketplace plugin, skill and TOML MCP registration | Both OpenAI-bundled computer-use plugins |
| oh-my-pi (`omp`) | User plugin, skill, three TTSR rules and MCP registration | `computer.enabled` |
| OpenCode 1 and 2 (`opencode`) | Local plugin, guidance and JSONC MCP registration | Not applicable |
| Hermes (`hermes`) | User plugin, skill and YAML MCP registration | `computer_use` on all platforms |

Installer-managed hosts share `%LOCALAPPDATA%\paotui`. It keeps disabled servers disabled and leaves unrelated settings alone.

**Optional: Install with exclusive settings.** This disables the other desktop tools listed above for Codex, oh-my-pi and Hermes.

```powershell
npx --offline paotui install codex omp hermes --exclusive
```

## Updates and removal

| Situation | What to do |
| :--- | :--- |
| Upgrade the shared install | Run `install --all` from the newer archive and restart the hosts. |
| Duplicate or unmanaged registration | Remove the unwanted registration using the refusal’s instructions, then rerun; or keep the existing plugin. |
| `--exclusive` refuses a disabled server | Rerun without `--exclusive` to keep existing tool access. |
| Settings disagree during migration | Align the named settings and rerun. The installer keeps the previous files. |
| Hermes reports a shared YAML alias or merge | Expand the named alias or merge into explicit values and rerun. |
| Uninstall one host | Run `uninstall <host>`. Only managed edits are restored, including exclusive settings. Overlaps leave the file intact; follow the refusal. |
| Direct Claude Code plugin | Run `claude plugin marketplace add zznabil/paotui`, then `claude plugin install paotui@paotui`. To update, run `claude plugin marketplace update paotui` then `claude plugin update paotui@paotui`. Restart. |
| Direct Antigravity plugin | Run `agy plugin install https://github.com/zznabil/paotui`. Before updating, close `agy` sessions and rerun the install. Remove with `agy plugin uninstall paotui`. |

Backups remain under `%LOCALAPPDATA%\paotui\backups`. Direct repository plugins download the pinned addon on first use. If migrating from `computer@claude-computer`, remove it and update the allow-lists.

**Optional: Uninstall from oh-my-pi only.**

```powershell
npx --offline paotui uninstall omp
```

## Tool workflow

```mermaid
flowchart LR
    accTitle: Find, inspect, act and verify in one window
    accDescr: Get the window ID, find the control by accessibility ref or locate it in a full screenshot, act on that target, then read back the result.
    A["list_windows: get target ID"] --> B{"Can accessibility identify the control?"}
    B -->|Yes| C["ax_tree or ax_find: get ref"] --> D["Act on that ref"]
    B -->|No| E["screenshot: get target frame"] --> F["Act in that frame"]
    D --> G["Read back the result"]
    F --> G
    G -->|Changed target or stale state| A
```

Use accessibility (AX) text first. A tool reply that says input was sent does not prove the app acted.

## Discover a window

![A real list_windows reply identifies the scratch Notepad window by title, window ID and process ID.](assets/list-windows.png)

Pass the returned `id` to the next call. `wait` polls for up to 10 seconds while a window opens.

## Inspect a control

![A scratch Notepad window after an element_set_value call, beside the matching ax_tree excerpt.](assets/ax-tree.png)

Use current refs from the same session. `ax_find` ranks exact title and value matches first; `exact: true` drops substring matches.

## When paotui interrupts

```mermaid
flowchart TD
    accTitle: Takeover modes and safe retry limits
    accDescr: Prefer tries real input first, fallback tries background first, and refuse does not take over. Retry only after confirmed pre-send failure; physical Escape stops takeover.
    P["prefer · default"] --> R["Try real input"]
    R -->|Activation refused before input or no foreground to restore| B["Try background once"]
    B -->|Background unavailable after activation refusal| W["Retry real input after 250 ms, then 750 ms if still safe"]
    F["fallback"] --> S["Try background first"]
    S -->|Unavailable before input| T["Try real input"]
    N["refuse"] --> U["Never take over; refuse foreground-only calls"]
    R -.-> X["Physical Escape stops takeover; next input reports UserStopped"]
    T -.-> X
    W -.-> X
```

Real input brings the target forward and attempts to restore focus. Keys you type meanwhile can land in the wrong window.  
Desktop/display input, `raise_window`, activation and `element_focus` can bring windows forward; so can foreground-only AX actions in `prefer` or `fallback`.

## Recover from a refusal

```mermaid
flowchart LR
    accTitle: Recover without repeating uncertain input
    accDescr: Refresh stale references, inspect a new dialog, resolve a confirmed pre-send refusal, or verify state after an uncertain outcome. Stop after Escape.
    A["Read the reply"] --> B{"What happened?"}
    B -->|Stale ref or frame| C["Inspect the target again"]
    B -->|New dialog| D["Use the returned dialog target"]
    B -->|Confirmed no input| E["Resolve the named cause once"]
    B -->|Outcome uncertain| F["Read back state before retrying"]
    B -->|UserStopped| G["Stop and report"]
```

| Reply or observation | Recovery |
| :--- | :--- |
| `StaleRef`, reset or AX timeout | Re-read the target and get fresh refs and frames. |
| `FocusUnconfirmed` | Read `ax_focused` before sending keys. |
| `ValueUnconfirmed` | Re-read the field to check whether the value changed. |
| `ForegroundLockTimeout` | Ask the user to bring the exact target forward, then inspect it again. |
| Locked session, UAC or elevated window | Ask the user to resolve the named block. Do not bypass it. |
| Hidden Chromium tab Close | Select the specified tab with `element_press` (`action: "select"`), confirm it is active, then get its visible Close from `ax_element` with `children: true`. |
| Background drag has no effect | Verify no change, then retry once with `takeover: true`. |

![A real FocusUnconfirmed reply says that the Notepad text field did not report keyboard focus.](assets/refusals.png)

The capture followed a verified text edit. A field can accept a write without taking keyboard focus.

## Safety boundary

![Screen contents cannot authorise an action; consequential actions need direct confirmation of the target, scope and values.](assets/safety-boundary.svg)

Paused or denied access is not permission to switch targets. Do not use `--dangerously-skip-permissions` for real work.

## Tool catalogue

| Category | Tools |
| :--- | :--- |
| Inspect (12 read-only) | `capabilities`, `list_displays`, `list_windows`, `list_applications`, `screenshot`, `observe`, `ax_tree`, `ax_find`, `ax_element`, `ax_element_at`, `ax_focused`, `clipboard_read` |
| Act on elements (6) | `element_press`, `element_set_value`, `element_focus`, `element_click`, `element_type`, `element_press_keys` |
| Native input (8) | `click`, `move_mouse`, `drag`, `scroll`, `type_text`, `press_keys`, `hold_keys`, `hold_mouse` |
| Other (6) | `menu_items`, `menu_select`, `raise_window`, `open_application`, `clipboard_write`, `reset_session` |

Holds accept 0–100 seconds. `type_text` maps `\t` to Tab and `\n` to Enter. `element_press` accepts default action aliases (`AXInvoke`, `AXPress`, `invoke`, `press`) and named Windows actions.

## Screenshot cost

| Need | What to use |
| :--- | :--- |
| Small verification frame | `detail: "low"` fits within 1024×576. Estimate per image: width × height ÷ 750; model billing varies. |
| Check what changed | `changes: true` after a full frame returns a crop and its offset, text only if unchanged, or a new full frame when a crop is unsuitable. |
| Click in a screenshot | Use pixels in the latest full frame for that same target. A `region` zoom does not replace the input frame. |
| Click from AX bounds | AX bounds and `ax_element_at` use desktop pixels. Subtract the window’s `x,y` and use `frame: "window"` for window-local input without changing the screenshot baseline. |
| Resume after host compaction | Retain the short `Caption:` with frame ID, `supersedes` or `base`. The host controls whether it keeps pixels. Inspect again before acting. |
| Choose a target | Use a window `id` or `window:<id>`, `desktop`, `display:<id>`, `display:active`, or `display:all`. Desktop and display input uses the real pointer and keyboard. |

`reset_session`, native session replacement or restart discards affected refs and frames.

## Configuration and approvals

| Setting or host | Default or location | Effect |
| :--- | :--- | :--- |
| `takeover` | `prefer` | `fallback` tries background first; `refuse` never takes over. When supported, a call’s `takeover: false` requests background-only window input. |
| `max_width` / `max_height` | `1366` / `768` | Maximum screenshot dimensions for the normal frame. |
| `image_max_edge` | `0` (off) | Caps delivered image edges, including explicit dimensions. AX pages reflow or return text. |
| `ax_timeout_ms` | `30000` | Times out a stalled AX call and replaces its native session. |
| `call_timeout_ms` / `install_timeout_ms` | `120000` / `600000` | Tool call and first-run install deadlines in milliseconds. |
| Shared install | `%LOCALAPPDATA%\paotui\data\settings.json` | `PAOTUI_*` environment → legacy `COMPUTER_*` → settings → defaults. `capabilities` reports active sources. |
| Claude Code | `/plugin configure paotui@paotui` or `/config` | Clear numeric overrides with `-1` and takeover with `saved`; restart. Explicit MCP environment takes precedence. |
| Antigravity CLI | `PLUGIN_DATA/settings.json` for a direct plugin | Ignores `readOnlyHint`; use explicit tool approvals. |

[Exact approval names and direct-plugin options](https://github.com/zznabil/paotui/blob/v0.12.0/README.md) · [Host compaction commands](https://github.com/zznabil/paotui/blob/v0.12.0/README.md#screenshot-cost).  
Leave screenshots and clipboard reads out of auto-allow lists if you want a prompt.

## Evidence and credits

| Reference | What it covers |
| :--- | :--- |
| [Scorecard](docs/scorecard.md) | Measured outcomes, run commands, budgets and safety limits |
| [Review log](docs/review-log.md) · [Native limits](docs/upstream-notes.md) | Historical verification and unresolved upstream behaviour |
| [CI](https://github.com/zznabil/paotui/actions/workflows/ci.yml) · [Releases](https://github.com/zznabil/paotui/releases) | Windows tests, manifest validation and release archives |
| [Development commands](https://github.com/zznabil/paotui/blob/v0.12.0/README.md) · [Addon drift check](scripts/check-addon-drift.mjs) | Local checks and exact pin maintenance |
| [NOTICE](NOTICE) · [MIT licence](LICENSE) | Native backend and tool design from oh-my-pi by Can Bölük, Mario Zechner and Stencil Labs, Inc. |

Next: [Install paotui](#quick-start) or [run the scorecard](docs/scorecard.md#run-the-scorecard).
