import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./scorecard-excel.ps1", import.meta.url));
const run = promisify(execFile);
export const EXCEL_OPEN_DIALOG_TIMEOUT_MS = 30_000;

export async function excelCommand(mode, args) {
	const { stdout } = await run("powershell.exe", ["-NoProfile", "-STA", "-File", script, "-Mode", mode, ...args],
		{ windowsHide: true, timeout: mode === "OpenDialog" ? EXCEL_OPEN_DIALOG_TIMEOUT_MS : 10_000, encoding: "utf8" });
	return JSON.parse(stdout);
}

export function excelOwnership({ id, title, inspect, closeDialog, closeWorkbook, wait, sleep }) {
	const tracked = new Map();
	let stopped, unavailable;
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
	const snapshot = async (expected, checkBook = false) => {
		if (stopped) return false;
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
	return {
		ensure: () => snapshot(),
		reason: () => stopped ?? unavailable,
		async expectDialog(title, owner = id) {
			const before = await snapshot(undefined, owner === id);
			return before && { title, owner, proxy: before.proxy, before: new Set(before.windows.map(w => w.id)) };
		},
		waitDialog: (expected, ms, failed = () => false) => expected && wait(async () => {
			const state = await snapshot(expected);
			const dialog = state?.windows.find(w => tracked.has(w.id) && !expected.before.has(w.id));
			return dialog ?? (!state || failed() ? { stopped: true } : undefined);
		}, ms).then(w => w?.stopped ? undefined : w),
		async closeExtras() {
			try {
				for (let i = 0; i < 4; i++) {
					if (!await snapshot()) return false;
					if (!tracked.size) return true;
					// Reobserve the child closing before requesting its parent's close.
					const allowed = [...tracked.values()];
					await closeDialog(allowed.at(-1).id, allowed);
					await sleep(300);
				}
				return !!await snapshot() && (tracked.size === 0 || stop("Tracked Excel dialog stayed open"));
			} catch (error) {
				return stop(error);
			}
		},
		async cleanup() {
			if (!await this.closeExtras()) return { status: "left-open", reason: stopped };
			try {
				return await closeWorkbook();
			} catch (error) {
				stop(error);
				return { status: "left-open", reason: stopped };
			}
		},
	};
}
