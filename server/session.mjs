// Native desktop sessions and their recovery.
//
// Each DesktopSession runs every request on one native worker thread. A UI
// Automation call that never returns blocks that thread for good: cancel()
// cannot interrupt it and close() times out. So a stuck session is abandoned and
// the next call opens a fresh one. Stateless reads (window, display and
// application listings) use a second session, so they never wait behind a UIA
// call or an input call.

import { loadNative } from "./native.mjs";

/** Sessions with one key share the physical-Escape count, so recycling never loses a stop. */
const ESCAPE_KEY = `claude-computer-${process.pid}`;

let native;
const live = { main: undefined, probe: undefined };
const listeners = [];
let log = () => {};

export function setSessionLogger(fn) {
	log = fn;
}

/** Test hook: use a stand-in for the native addon. */
export function useNative(addon) {
	native = addon;
}

export async function getNative() {
	native ??= (await loadNative(log)).native;
	return native;
}

/** The "main" session holds screenshot frames and element refs; "probe" serves stateless reads. */
export async function getSession(kind, runMs) {
	await getNative();
	live[kind] ??= new native.DesktopSession({ escapeStopKey: ESCAPE_KEY });
	live[kind].setRunDeadline(runMs);
	return live[kind];
}

/** The open session of a kind, if any, without creating one. */
export const peekSession = kind => live[kind];

/** Called when the main session is dropped, to forget state tied to it. */
export function onMainDropped(fn) {
	listeners.push(fn);
}

/**
 * Drop a session now and close it without waiting for a stuck worker.
 * Resolves to undefined once closed, or to why it did not close within ms.
 */
export function dropSession(kind, ms = 2500) {
	const session = live[kind];
	if (!session) return Promise.resolve(undefined);
	live[kind] = undefined;
	if (kind === "main") for (const fn of listeners) fn();
	let timer;
	const closed = (async () => {
		session.cancel();
		await session.close();
	})().then(
		() => undefined,
		error => error?.message ?? String(error),
	);
	const late = new Promise(resolve => {
		timer = setTimeout(() => resolve(`it did not close within ${ms} ms`), ms);
		timer.unref();
	});
	return Promise.race([closed, late]).then(why => {
		clearTimeout(timer);
		if (why) log(`abandoned ${kind} desktop session: ${why}`);
		return why;
	});
}
