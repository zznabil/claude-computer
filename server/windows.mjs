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
