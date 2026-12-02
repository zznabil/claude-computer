import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./scorecard-excel.ps1", import.meta.url));
const run = promisify(execFile);
export const EXCEL_OPEN_DIALOG_TIMEOUT_MS = 30_000;
const DIALOG_OBSERVATION_MS = 5000;

export async function excelCommand(mode, args) {
	const { stdout } = await run("powershell.exe", ["-NoProfile", "-STA", "-File", script, "-Mode", mode, ...args],
		{ windowsHide: true, timeout: mode === "OpenDialog" ? EXCEL_OPEN_DIALOG_TIMEOUT_MS : 10_000, encoding: "utf8" });
	return JSON.parse(stdout);
}

export function excelOwnership({ id, title, inspect, closeDialog, closeWorkbook, wait, sleep }) {
	const tracked = new Map();
	let stopped, unavailable, pending;
	const dispatches = [];
	const stop = error => {
		stopped ??= error?.message ?? String(error);
		return false;
	};
	const matches = (a, b) => a && ["id", "owner", "kind", "thread", "title"].every(key => a[key] === b[key]) &&
		a.owners.join(",") === b.owners.join(",");
	const verify = ({ windows, proxy }, expected) => {
		if (!windows.some(w => w.id === id && w.title === title && w.kind === "XLMAIN" && w.owner === "0"))
			throw new Error("Scratch workbook HWND is missing or changed");
		for (const key of tracked.keys()) {
			if (!windows.some(w => w.id === key)) tracked.delete(key);
		}
		let found;
		for (const w of windows) {
			if (w.id === id || matches(tracked.get(w.id), w)) continue;
			const sameProxy = proxy && proxy === expected?.proxy && w.owners.includes(proxy);
			if (found || !expected || w.kind === "XLMAIN" || !expected.title.test(w.title) ||
				expected.before.has(w.id) || (!sameProxy && !w.owners.includes(expected.owner)))
				throw new Error(`Unknown Excel window in scratch process (HWND ${w.id}, class ${w.kind}, owner ${w.owner})`);
			found = { ...w, ...(sameProxy ? { proxy } : {}) };
		}
		if (found) tracked.set(found.id, found);
		return { windows, proxy };
	};
	const snapshot = async (expected, checkBook = false, recovering = false) => {
		if (stopped && !recovering) return false;
		try {
			const inspected = verify(await inspect(checkBook), expected);
			unavailable = undefined;
			return inspected;
		} catch (error) {
			if (checkBook && error.message === "Excel COM could not verify the active workbook window") {
				unavailable = error.message;
				return false;
			}
			return stop(error);
		}
	};
	const observeDialog = (expected, ms, recovering = false) => wait(async () => {
		const state = await snapshot(expected, false, recovering);
		return state?.windows.find(w => tracked.has(w.id) && !expected.before.has(w.id)) ??
			(!state ? { stopped: true } : undefined);
	}, ms).then(w => w?.stopped ? undefined : w);
	const closeTracked = async (recovering = false) => {
		try {
			for (let i = 0; i < 4; i++) {
				if (!await snapshot(undefined, false, recovering)) return false;
				if (!tracked.size) return true;
				const allowed = [...tracked.values()];
				await closeDialog(allowed.at(-1).id, allowed);
				await sleep(300);
			}
			return !!await snapshot(undefined, false, recovering) && (tracked.size === 0 || stop("Tracked Excel dialog stayed open"));
		} catch (error) {
			return stop(error);
		}
	};
	const closeDirectDialogs = async () => {
		for (const dialog of [...tracked.values()].reverse()) {
			if (!dialog.owners.includes(id)) continue;
			try { await closeDialog(dialog.id, [dialog], true); } catch { /* Keep the original safety failure. */ }
		}
	};
	const reconcilePending = async () => {
		const { expected, event, started } = pending;
		const budget = Math.max(0, started + EXCEL_OPEN_DIALOG_TIMEOUT_MS + 10_000 - Date.now());
		const dialog = budget > 0 ? await observeDialog(expected, budget, true) : undefined;
		event.reconciledAt = new Date().toISOString();
		event.reconciledDialog = dialog?.id ?? null;
		if (!dialog && !event.completedAt) return;
		pending = undefined;
	};
	return {
		ensure: () => snapshot(),
		reason: () => stopped ?? unavailable,
		async expectDialog(title, owner = id) {
			const before = await snapshot(undefined, owner === id);
			return before && { title, owner, proxy: before.proxy, before: new Set(before.windows.map(w => w.id)) };
		},
		waitDialog: (expected, ms) => expected && observeDialog(expected, ms),
		async dispatchDialog(expected, dispatch) {
			if (!expected || stopped) return;
			const event = { title: expected.title.source, owner: expected.owner, proxy: expected.proxy, dispatchedAt: new Date().toISOString() };
			dispatches.push(event);
			pending = { expected, event, started: Date.now() };
			void dispatch().then(() => {
				event.completedAt = new Date().toISOString();
			}, error => {
				event.rejectedAt = new Date().toISOString();
				event.dispatchError = error.killed ? "COM helper timed out" : String(error.message).split("\n")[0].slice(0, 240);
			});
			const dialog = await observeDialog(expected, DIALOG_OBSERVATION_MS);
			if (dialog) {
				event.observedAt = new Date().toISOString();
				pending = undefined;
				return dialog;
			}
			stop(`Excel dialog dispatch uncertain for ${event.title}; stopped further Excel actions`);
			event.stoppedAt = new Date().toISOString();
			await reconcilePending();
		},
		closeExtras: closeTracked,
		async cleanup() {
			if (stopped && dispatches.at(-1)?.reconciledAt === undefined) {
				await closeDirectDialogs();
				return { status: "left-open", reason: stopped };
			}
			if (!await closeTracked(true) || pending) {
				await closeDirectDialogs();
				return { status: "left-open", reason: stopped, dispatches };
			}
			try {
				return { ...await closeWorkbook(), ...(dispatches.length ? { dispatches } : {}) };
			} catch (error) {
				return { status: "left-open", reason: error.message, dispatches };
			}
		},
	};
}
