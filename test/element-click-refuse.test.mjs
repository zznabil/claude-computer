import assert from "node:assert/strict";
import { test } from "node:test";

process.env.PAOTUI_TAKEOVER = "refuse";
const { callTool, shutdown, useNative } = await import("../server/tools.mjs");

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

test("#50 the refuse setting explains a covered WPF click when takeover is omitted", async () => {
	const refusal = "BackgroundUnavailable: window 1 (HwndWrapper[Scratch.exe;;fixture]) drops background mouse_click events: " +
		"WPF ignores posted pointer and text input, and posted keys unless it owns the foreground; no input was sent";
	const clicks = [];
	class WpfSession extends Session {
		async axAttributes() { return [["FrameworkId", "STRING(WPF)"]]; }
		async axNode() { return { enabled: true }; }
		async listWindows() {
			return [{ id: "2", title: "Scratch note", app: "Notepad", pid: 42, focused: true }, { id: "1", focused: false }];
		}
		async axClick(ref, opts) {
			clicks.push([ref, opts]);
			throw new Error(refusal);
		}
	}
	useNative({ DesktopSession: WpfSession });
	try {
		await assert.rejects(callTool("element_click", { ref: "e1" }, { requestId: 1 }), {
			message: `${refusal}. The plugin's takeover setting is "refuse". ` +
				'Foreground is currently held by id 2 "Scratch note" (Notepad, pid 42). Ask the user to bring the target window to the foreground.',
		});
		assert.deepEqual(clicks, [["e1", {}]]);
	} finally {
		await shutdown(10);
	}
});
