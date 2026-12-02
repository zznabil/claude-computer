export function windowListing(reply, limit) {
	let windows;
	try { windows = JSON.parse(reply.text); } catch {}
	if (reply.isError || !Array.isArray(windows) || windows.length >= limit ||
		windows.some(w => !/^\d+$/.test(w?.id) || !Number.isInteger(w.pid) || w.pid <= 0 || typeof w.title !== "string" || typeof w.app !== "string") ||
		new Set(windows.map(w => w.id)).size !== windows.length) {
		throw new Error("Observer window listing failed or was incomplete");
	}
	return windows;
}

export function ownNewWindow(before, after, matches) {
	if (before.length === 0) return;
	const old = new Set(before.map(w => w.id));
	const candidates = after.filter(matches);
	if (candidates.length > 1) throw new Error("Scratch window ownership is ambiguous");
	const [window] = candidates;
	if (window && !old.has(window.id)) return window;
}

export function failureAfterObservation({ note, calls, prior }) {
	if (calls === 0 && !prior?.ok) return { invalid: true, note };
	return { ...prior, invalid: false, ok: false, postActionFailure: true, note };
}

export const seededTitle = index => `Calibration row ${index} with a unique detailed label for accessibility frame encoding and readback`;

export function classifyAxLookup(reply, node, { title, role, ref }) {
	if (reply.isError || !node) return "lookupError";
	return node.ref === ref && node.role === role && node.title === title ? "resolved" : "mismatch";
}
