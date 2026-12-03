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
