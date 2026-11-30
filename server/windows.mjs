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

/**
 * The open windows by app, for a window id that matched nothing: the focused window's app first, then by name.
 * Titled windows come first in each app. Idea from oh-my-pi's computer tool (window-miss.ts).
 */
export function describeWindowMiss(windows) {
	if (!windows?.length) return "No windows are open.";
	const byApp = new Map();
	for (const w of windows) {
		const app = w.app || "unknown app";
		if (!byApp.has(app)) byApp.set(app, []);
		byApp.get(app).push(w);
	}
	const focused = windows.find(w => w.focused)?.app || undefined;
	const apps = [...byApp.keys()].sort((a, b) => Number(b === focused) - Number(a === focused) || a.localeCompare(b));
	const cut = t => (t.length > MISS_TITLE ? t.slice(0, MISS_TITLE - 1) + "…" : t);
	const lines = apps.slice(0, MISS_APPS).map(app => {
		const group = [...byApp.get(app)].sort((a, b) => Number(!String(a.title ?? "").trim()) - Number(!String(b.title ?? "").trim()));
		const shown = group.slice(0, MISS_PER_APP).map(w => `${w.id} ${JSON.stringify(cut(String(w.title ?? "")))}`);
		if (group.length > MISS_PER_APP) shown.push(`${group.length - MISS_PER_APP} more`);
		return `- ${app}: ${shown.join(", ")}`;
	});
	const rest = apps.slice(MISS_APPS);
	if (rest.length) {
		const count = rest.reduce((n, app) => n + byApp.get(app).length, 0);
		lines.push(`- ${rest.length} more ${rest.length === 1 ? "app" : "apps"} with ${count} windows`);
	}
	return `Open windows (id "title") by app:\n${lines.join("\n")}\nUse one of these ids as target, or list_windows for all.`;
}
