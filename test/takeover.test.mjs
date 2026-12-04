// Exercise the built-in mode without a desktop or the user's settings.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(path.join(os.tmpdir(), "paotui-takeover-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));
process.env.CLAUDE_PLUGIN_DATA = path.join(dir, "paotui");
delete process.env.PAOTUI_TAKEOVER;
delete process.env.COMPUTER_TAKEOVER;
const { callTool, shutdown, useNative } = await import("../server/tools.mjs");

async function withBrowser(test) {
	const state = { front: "2", clicks: 0, presses: 0, clickModes: [] };
	class Session {
		capabilities = { backend: "win32", takeover: true };
		screenState = {};
		escapeStops = 0;
		setRunDeadline() {}
		async close() {}
		async listWindows() {
			return [{ id: "1", pid: 5, focused: state.front === "1" }, { id: "2", pid: 42, focused: state.front === "2" }];
		}
		async click(_target, _x, _y, opts) {
			state.clickModes.push(opts.takeover);
			if (!opts.takeover)
				throw new Error("BackgroundUnavailable: window 1 (Chrome_WidgetWin_1) drops background mouse_click events: Chromium requires input originating from the system input queue; no input was sent");
			state.clicks++;
			if (!opts.returnFocus) state.front = "1";
		}
		async axAttributes() { return [["FrameworkId", "STRING(Chrome)"]]; }
		async axPerform() {
			if (state.front !== "1")
				throw new Error("BackgroundUnavailable: window 1 (Chrome_WidgetWin_1) can take foreground during UI Automation actions; no action was sent; use coordinate input instead");
			state.presses++;
		}
		async raiseWindow(id) { state.front = id; }
	}
	useNative({ DesktopSession: Session });
	try {
		await test(state);
	} finally {
		await shutdown(10);
	}
}

const invoke = (name, args) => callTool(name, args, {});

test("the default sends real coordinate input first and honours background-only calls", async () => {
	await withBrowser(async state => {
		const caps = JSON.parse((await invoke("capabilities", {})).content[0].text);
		assert.equal(caps.takeoverSetting, "prefer");
		assert.equal(caps.settingSources.takeover, "default");
		const args = { target: "1", x: 10, y: 10 };
		const clicked = await invoke("click", args);
		assert.match(clicked.content[0].text, /^click: sent/);
		assert.deepEqual([state.clicks, state.front, state.clickModes], [1, "2", [true]]);
		await assert.rejects(invoke("click", { ...args, takeover: false }), /This call selected background-only input/);
		assert.deepEqual([state.clicks, state.front, state.clickModes], [1, "2", [true, false]]);
	});
});

test("the default takes over for a foreground-only AX press and hands focus back", async () => {
	await withBrowser(async state => {
		const pressed = await invoke("element_press", { ref: "e1" });
		assert.match(pressed.content[0].text, /^press performed on e1/);
		assert.deepEqual([state.presses, state.front, state.clicks], [1, "2", 0]);
	});
});
