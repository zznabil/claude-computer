// What an action did to the window list: used to report dialogs a call opened.

/** The window list, or undefined when it cannot be read within ms. */
export function snapshotWindows(session, ms = 1000) {
	let timer;
	return Promise.race([
		Promise.resolve().then(() => session.listWindows()),
		new Promise(resolve => {
			timer = setTimeout(resolve, ms);
		}),
	])
		.catch(() => undefined)
		.finally(() => clearTimeout(timer));
}

/** Windows in `after` that `before` lacked; with a pid, only that process's. */
export function openedSince(before, after, pid) {
	if (!before || !after) return [];
	const known = new Set(before.map(w => w.id));
	return after.filter(w => !known.has(w.id) && (pid === undefined || w.pid === pid));
}

export const describeWindow = w => `id ${w.id} ${JSON.stringify(w.title ?? "")} (${w.app || "unknown app"}, pid ${w.pid ?? "unknown"})`;
export const describeOpened = opened => opened.map(describeWindow).join("; ");

const MISS_APPS = 12;
const MISS_PER_APP = 3;
const MISS_TITLE = 80;

/** The app name a window groups under. */
const appOf = w => w.app || "unknown app";

/** Lock note for a window list read while the session is locked: most windows are hidden then. */
const LOCK_NOTE = "The screen is locked, so the window list may be incomplete; unlock or reconnect the session, then retry.";

/**
 * The open windows by app, for a window id that matched nothing: the focused window's app first, then by name.
 * In each app the focused window comes first, then titled ones. With `locked`, it says the list may be incomplete.
 * Idea from oh-my-pi's computer tool (window-miss.ts).
 */
export function describeWindowMiss(windows, { locked = false } = {}) {
	if (!windows?.length) return locked ? `No windows are listed. ${LOCK_NOTE}` : "No windows are open.";
	const byApp = new Map();
	for (const w of windows) {
		const app = appOf(w);
		if (!byApp.has(app)) byApp.set(app, []);
		byApp.get(app).push(w);
	}
	const hit = windows.find(w => w.focused);
	const focused = hit ? appOf(hit) : undefined;
	const apps = [...byApp.keys()].sort((a, b) => Number(b === focused) - Number(a === focused) || a.localeCompare(b));
	const cut = t => (t.length > MISS_TITLE ? t.slice(0, MISS_TITLE - 1) + "…" : t);
	// Focused window first, then titled ones.
	const rank = w => (w.focused ? 0 : String(w.title ?? "").trim() ? 1 : 2);
	const lines = apps.slice(0, MISS_APPS).map(app => {
		const group = [...byApp.get(app)].sort((a, b) => rank(a) - rank(b));
		const shown = group.slice(0, MISS_PER_APP).map(w => `${w.id} ${JSON.stringify(cut(String(w.title ?? "")))}`);
		if (group.length > MISS_PER_APP) shown.push(`${group.length - MISS_PER_APP} more`);
		return `- ${app}: ${shown.join(", ")}`;
	});
	const rest = apps.slice(MISS_APPS);
	if (rest.length) {
		const count = rest.reduce((n, app) => n + byApp.get(app).length, 0);
		lines.push(`- ${rest.length} more ${rest.length === 1 ? "app" : "apps"} with ${count} ${count === 1 ? "window" : "windows"}`);
	}
	const head = locked ? `${LOCK_NOTE}\n` : "";
	return `${head}Open windows (id "title") by app:\n${lines.join("\n")}\nUse one of these ids as target, or list_windows for all.`;
}
