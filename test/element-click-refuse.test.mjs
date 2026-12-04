import assert from "node:assert/strict";
import { test } from "node:test";

process.env.PAOTUI_TAKEOVER = "refuse";
const { callTool, cancelRequest, shutdown, useNative } = await import("../server/tools.mjs");

class Session {
	capabilities = { backend: "win32", takeover: true };
	screenState = {};
	escapeStops = 0;
	setRunDeadline() {}
	async close() {}
	async axAttributes(ref) {
		if (ref === "e3") return [["FrameworkId", "STRING(Chrome)"], ["IsEnabled", "BOOL(false)"]];
		return [["FrameworkId", ref === "e1" ? "STRING(Chrome)" : "STRING(WinForm)"], ["IsEnabled", "BOOL(true)"]];
	}
	async axClick() {
		assert.fail("Refused takeover must not call native pointer input");
	}
}

test("explicit takeover refusal gives a route appropriate to the clicked element", async () => {
	useNative({ DesktopSession: Session });
	try {
		const refusal = 'BackgroundUnavailable: element_click with takeover: true would take the user\'s keyboard and pointer; the plugin\'s takeover setting is "refuse", which keeps input in the background, so nothing was sent. ';
		await assert.rejects(callTool("element_click", { ref: "e1", takeover: true }, { requestId: 1 }), {
			message: refusal + "Ask the user to perform the click manually.",
		});
		await assert.rejects(callTool("element_click", { ref: "e2", takeover: true }, { requestId: 2 }), {
			message: refusal + "Try element_click without takeover: true.",
		});
		await assert.rejects(callTool("element_click", { ref: "e3", takeover: true }, { requestId: 3 }), {
			message: "InputFailed: the element is disabled; no input was sent. Retry element_click once the element is enabled.",
		});
	} finally {
		await shutdown(10);
	}
});

test("#39 a foreground-only AX press in refuse mode does not activate the target", async () => {
	class ChromiumSession extends Session {
		async listWindows() {
			return [{ id: "1", pid: 5 }, { id: "2", title: "Scratch", app: "Notepad", pid: 42, focused: true }];
		}
		async axPerform() {
			throw new Error("BackgroundUnavailable: window 1 (Chrome_WidgetWin_1) can take foreground during UI Automation actions; no action was sent; use coordinate input instead");
		}
		async raiseWindow() {
			assert.fail("Refuse mode must not activate the target");
		}
	}
	useNative({ DesktopSession: ChromiumSession });
	try {
		await assert.rejects(callTool("element_press", { ref: "e1" }, { requestId: 1 }), { message:
			"BackgroundUnavailable: Window 1 (Chrome_WidgetWin_1) must be in the foreground for this UI Automation action. No action was sent. " +
			'Foreground is currently held by id 2 "Scratch" (Notepad, pid 42). Ask the user to bring the target window to the foreground.',
		});
	} finally {
		await shutdown(10);
	}
});

const wpfClickRefusal = "BackgroundUnavailable: window 1 (HwndWrapper[Scratch.exe;;fixture]) drops background mouse_click events: " +
	"WPF ignores posted pointer and text input, and posted keys unless it owns the foreground; no input was sent";

test("#50 the refuse setting explains a covered WPF click when takeover is omitted", async () => {
	const clicks = [];
	class WpfSession extends Session {
		async axAttributes() { return [["FrameworkId", "STRING(WPF)"]]; }
		async axNode() { return { enabled: true }; }
		async listWindows() {
			return [{ id: "2", title: "Scratch note", app: "Notepad", pid: 42, focused: true }, { id: "1", focused: false }];
		}
		async axClick(ref, opts) {
			clicks.push([ref, opts]);
			throw new Error(wpfClickRefusal);
		}
	}
	useNative({ DesktopSession: WpfSession });
	try {
		await assert.rejects(callTool("element_click", { ref: "e1" }, { requestId: 1 }), {
			message: `${wpfClickRefusal}. The plugin's takeover setting is "refuse". ` +
				'Foreground is currently held by id 2 "Scratch note" (Notepad, pid 42). Ask the user to bring the target window to the foreground.',
		});
		assert.deepEqual(clicks, [["e1", {}]]);
	} finally {
		await shutdown(10);
	}
});

test("#50 a WPF value-setting fallback under refuse diagnoses its plain click", async () => {
	let focused = false;
	let value = "old";
	const input = [];
	class WpfFieldSession extends Session {
		async axAttributes() { return [["FrameworkId", "STRING(WPF)"]]; }
		async listWindows() {
			return [{ id: "1", focused }, { id: "2", title: "Scratch note", app: "Notepad", pid: 42, focused: !focused }];
		}
		async axQuery() { return [{ ref: "e1", role: "textfield" }]; }
		async axSetValue() { throw new Error('AxFailed: wrote 3 characters, but the field now reads "old"'); }
		async axNode() { return { enabled: true, value }; }
		async axClick(ref, opts) {
			input.push(["click", ref, opts]);
			if (!focused) throw new Error(wpfClickRefusal);
		}
		async keyChord(id, keys) { input.push(["keys", id, keys]); }
		async typeText(id, text) {
			input.push(["text", id, text]);
			value = text;
		}
	}
	useNative({ DesktopSession: WpfFieldSession });
	try {
		await callTool("ax_find", { target: "1" }, { requestId: 1 });
		const args = { ref: "e1", value: "new" };
		await assert.rejects(callTool("element_set_value", args, { requestId: 2 }), { message:
			`${wpfClickRefusal}. The plugin's takeover setting is "refuse". ` +
			'Foreground is currently held by id 2 "Scratch note" (Notepad, pid 42). Ask the user to bring the target window to the foreground.',
		});
		assert.deepEqual(input, [["click", "e1", {}]]);
		focused = true;
		const result = await callTool("element_set_value", args, { requestId: 3 });
		assert.match(result.content[0].text, /^value set on e1/);
		assert.deepEqual(input, [["click", "e1", {}], ["click", "e1", {}], ["keys", "1", ["ctrl", "a"]], ["text", "1", "new"]]);
	} finally {
		await shutdown(10);
	}
});

test("Gecko refuses press and writes based on their native HWND and PID even after a mismatched subtree lookup", async () => {
	let foreground;
	let value = "before";
	let ownerPid = 5;
	const calls = [];
	class GeckoSession extends Session {
		async listWindows() {
			return [
				{ id: "1", title: "Waterfox scratch", app: "Waterfox", pid: 5, focused: foreground === "1" },
				{ id: "2", title: "Cover", app: "Scratch", pid: 6, focused: foreground === "2" },
			];
		}
		async axAttributes(ref) {
			if (ref === "e10") return [["NativeWindowHandle", "I4(1)"], ["ProcessId", `I4(${ownerPid})`]];
			return [["FrameworkId", "STRING(Gecko)"], ["NativeWindowHandle", "I4(0)"]];
		}
		async axParent(ref) { return ref === "e10" ? null : { ref: "e10", role: "window" }; }
		async axQuery() { return [{ ref: "e1", role: "textfield" }]; }
		async axChildren(ref) { return ref === "e10" ? [{ ref: "e1", role: "textfield", title: "Field" }] : []; }
		async axNode(ref) { return { ref, role: "textfield", enabled: true, value }; }
		async axPerform(ref, action) { calls.push(["press", ref, action]); }
		async axSetValue(ref, wanted) { calls.push(["write", ref, wanted]); value = wanted; }
	}
	useNative({ DesktopSession: GeckoSession });
	try {
		const invoke = (name, args) => callTool(name, args, {});
		await invoke("ax_find", { target: "1" });
		const result = await invoke("ax_find", { target: "2", within: "e10", title: "Field" });
		assert.equal(JSON.parse(result.content[0].text)[0].ref, "e1");
		for (foreground of ["2", undefined]) {
			await assert.rejects(invoke("element_press", { ref: "e1" }), /accessibility press can bring its window to the foreground.*Ask the user to bring id 1 .* before retrying\.$/);
			await assert.rejects(invoke("element_set_value", { ref: "e1", value: "new" }), /accessibility value write can bring its window to the foreground.*Ask the user to bring id 1 .* before retrying\.$/);
		}
		assert.deepEqual(calls, []);
		assert.equal(value, "before");

		foreground = "1";
		ownerPid = 6;
		await assert.rejects(invoke("element_press", { ref: "e1" }), /Gecko element's window could not be identified/);
		await assert.rejects(invoke("element_set_value", { ref: "e1", value: "new" }), /Gecko element's window could not be identified/);
		assert.deepEqual(calls, []);
		ownerPid = 5;
		await invoke("element_press", { ref: "e1" });
		await invoke("element_set_value", { ref: "e1", value: "new" });
		assert.deepEqual(calls, [["press", "e1", "press"], ["write", "e1", "new"]]);
	} finally {
		await shutdown(10);
	}
});

test("#63 cancelling during the Chromium settle interval stops before the write", async () => {
	const requestId = "cancel-chromium-settle";
	let writes = 0;
	let cancelTimer;
	class ChromiumFieldSession extends Session {
		cancel() {}
		async axAttributes() {
			return [["FrameworkId", "STRING(Chrome)"], ["RuntimeId", "ARRAY(42, 1, 2)"]];
		}
		async axNode() {
			cancelTimer ??= setTimeout(() => cancelRequest(requestId), 30);
			return { ref: "e1", role: "textfield", value: "before", enabled: true };
		}
		async axSetValue() { writes++; }
	}
	useNative({ DesktopSession: ChromiumFieldSession });
	try {
		await assert.rejects(callTool("element_set_value", { ref: "e1", value: "before" }, { requestId }), {
			message: "Cancelled: element_set_value was cancelled before writing. Nothing was sent.",
		});
		assert.equal(writes, 0);
	} finally {
		clearTimeout(cancelTimer);
		await shutdown(10);
	}
});
