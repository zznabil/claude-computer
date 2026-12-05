import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { diff3Merge, diffIndices } from "node-diff3";
import { configComments, editConfig, readConfig, yamlListMembers } from "./config-text.mjs";

export const json = value => `${JSON.stringify(value, null, 2)}\n`;
export const keyFor = value => createHash("sha256").update(value).digest("hex").slice(0, 24);

export function physicalPath(file) {
	try {
		return realpathSync.native(file);
	} catch (error) {
		const parent = path.dirname(file);
		if (error.code !== "ENOENT" || parent === file) throw error;
		return path.join(physicalPath(parent), path.basename(file));
	}
}

export function directoryIdentity(directory) {
	const stat = lstatSync(directory, { bigint: true, throwIfNoEntry: false });
	if (stat?.isDirectory()) return `${stat.dev}:${stat.ino}`;
}

function fileAt(file) {
	try {
		const stat = lstatSync(file);
		if (!stat.isFile()) throw new Error(`Not a regular file: ${file}`);
		return { text: readFileSync(file, "utf8"), mode: stat.mode & 0o777 };
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		return { text: null, mode: 0o600 };
	}
}

export function readText(file) {
	return fileAt(file).text;
}

function writeAtomic(file, text, mode = 0o600) {
	if (text === null) {
		rmSync(file);
		return;
	}
	mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const temp = `${file}.paotui-${randomUUID()}.tmp`;
	try {
		writeFileSync(temp, text, { flag: "wx", mode });
		renameSync(temp, file);
	} finally {
		rmSync(temp, { force: true });
	}
}

const lines = text => text?.match(/[^\n]*\n|[^\n]+/g) ?? [];

function mergeAdjacent(a, base, b) {
	// diff3 treats edits that meet at a line boundary as overlapping. Keep
	// neighbouring edits separate before considering a character-level merge.
	const edits = [...diffIndices(base, a), ...diffIndices(base, b)]
		.sort((x, y) => x.buffer1[0] - y.buffer1[0] || x.buffer1[1] - y.buffer1[1]);
	const result = [];
	let offset = 0;
	let insertion = -1;
	for (const { buffer1: [start, length], buffer2Content } of edits) {
		if (start < offset || !length && start === insertion) return null;
		if (!length) insertion = start;
		while (offset < start) result.push(base[offset++]);
		for (const line of buffer2Content) result.push(line);
		offset += length;
	}
	while (offset < base.length) result.push(base[offset++]);
	return result;
}

const isMapping = value => value !== null && typeof value === "object" && !Array.isArray(value);

const own = (value, key) => value && Object.hasOwn(value, key) ? value[key] : undefined;
const registrations = [
	["paotui"],
	["mcpServers", "paotui"], ["mcp_servers", "paotui"],
	["mcp", "paotui"], ["mcp", "servers", "paotui"],
];

function registrationOverlap(before, after, current) {
	for (const keys of registrations) {
		const old = keys.reduce(own, before), installed = keys.reduce(own, after), live = keys.reduce(own, current);
		// Removing the transport can invalidate a field added to the registration later.
		if (!isDeepStrictEqual(old, installed) && !isDeepStrictEqual(live, installed) && !isDeepStrictEqual(live, old)) {
			return keys.join(".");
		}
	}
}

function undoMembership(before, after, current, keys, changes) {
	// Host writers add or remove one member at each list path.
	const added = after.length > before.length;
	const [longer, shorter] = added ? [after, before] : [before, after];
	if (longer.length !== shorter.length + 1) return false;
	let index = shorter.findIndex((value, i) => !isDeepStrictEqual(value, longer[i]));
	if (index === -1) index = shorter.length;
	for (let i = index; i < shorter.length; i++) {
		if (!isDeepStrictEqual(shorter[i], longer[i + 1])) return false;
	}
	const value = longer[index];
	const count = list => list.reduce((n, item) => n + Number(isDeepStrictEqual(item, value)), 0);
	const present = count(current);
	if (present === count(before)) return true;
	if (present !== count(after)) return false;
	if (added) changes.push([keys, value, "remove"]);
	else {
		// Restore the removed member before its next surviving neighbour.
		let next = -1;
		for (let i = index + 1; i < before.length && next < 0; i++) {
			next = current.findIndex(item => isDeepStrictEqual(item, before[i]));
		}
		changes.push([keys, value, "add", next < 0 ? current.length : next]);
	}
	return true;
}

function configInverse(format, before, after, current, keys, changes) {
	if (isDeepStrictEqual(before, after) || isDeepStrictEqual(before, current)) return;
	const added = before === undefined;
	const wasEmpty = added || format === "yaml" && before === null;
	const registration = registrations.some(path => path.length === keys.length && path.every((key, i) => key === keys[i]));
	if (isMapping(after) && isMapping(current) && (isMapping(before) || wasEmpty && !registration)) {
		for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after)])) {
			const overlap = configInverse(format, own(before, key), own(after, key), own(current, key), [...keys, key], changes);
			if (overlap) return overlap;
		}
		if (wasEmpty) changes.push([keys, before, added ? "prune" : "restore-form"]);
		return;
	}
	if (Array.isArray(after) && Array.isArray(current)) {
		const scalar = format === "yaml" && typeof before === "string";
		const originalMembers = Array.isArray(before) ? before : wasEmpty ? [] : scalar ? yamlListMembers(before) : undefined;
		if (originalMembers && undoMembership(originalMembers, after, current, keys, changes)) {
			if (wasEmpty || scalar) changes.push([keys, before, added ? "prune" : "restore-form"]);
			return;
		}
	}
	if (!isDeepStrictEqual(after, current)) return keys.join(".");
	changes.push([keys, before, added ? "delete" : "set"]);
}

function keepsComments(format, text, required) {
	if (!required.length) return true;
	let match = 0;
	for (const comment of configComments(format, text)) {
		if (comment === required[match] && ++match === required.length) return true;
	}
	return false;
}

function rebaseBooleans(current, history, paths, yamlVersion) {
	const { format, before, after } = history;
	if (!paths || !format || current === null || current === after) return history;
	const original = readConfig(format, before, yamlVersion);
	const installed = readConfig(format, after, yamlVersion);
	const live = readConfig(format, current, yamlVersion);
	const beforeChanges = [], afterChanges = [];
	for (const keys of paths) {
		const parents = keys.slice(0, -1);
		const flag = keys.at(-1);
		const previous = parents.reduce(own, installed);
		const now = parents.reduce(own, live);
		if (!isMapping(previous) || !isMapping(now)) continue;
		const old = own(previous, flag), value = own(now, flag);
		if (value === old || value !== undefined && typeof value !== "boolean" || old !== undefined && typeof old !== "boolean") continue;
		// The live flag is user-owned. Keep it on a pre-existing registration,
		// but don't leave an orphan flag when removing a newly installed server.
		const change = [keys, value, value === undefined ? "delete" : "set"];
		afterChanges.push(change);
		if (isMapping(parents.reduce(own, original))) beforeChanges.push(change);
	}
	if (!afterChanges.length) return history;
	return {
		...history,
		before: beforeChanges.length ? editConfig(format, before, beforeChanges, yamlVersion) : before,
		after: editConfig(format, after, afterChanges, yamlVersion),
	};
}

function overlappingEdit(file, history, key) {
	const { backup, before, format } = history;
	const recovery = backup && lstatSync(backup, { throwIfNoEntry: false })?.isFile()
		? `restore the original value of the overlapping edit and retry; backup in ${backup}`
		: before === null && format ? "remove paotui's entries from this file and retry"
			: before === null ? "move this file aside and retry"
				: "restore paotui's installed settings in this file and retry";
	return new Error(`${file}: changes overlap paotui's edits${key ? ` at ${key}` : ""}; ${recovery}`);
}

function mergeText(current, { before, after }) {
	const merged = diff3Merge(lines(current), lines(after), lines(before));
	const result = [];
	for (const chunk of merged) {
		if (chunk.ok) {
			result.push(...chunk.ok);
			continue;
		}
		const { a, o, b } = chunk.conflict;
		const adjacent = mergeAdjacent(a, o, b);
		if (adjacent) {
			result.push(...adjacent);
			continue;
		}
		// Inline JSONC and TOML can hold several independent settings on one line.
		const chars = diff3Merge(a.join("").split(""), o.join("").split(""), b.join("").split(""));
		if (chars.some(part => part.conflict)) return;
		result.push(chars.flatMap(part => part.ok).join(""));
	}
	// A restored last line may not have had a terminator before the user
	// appended more lines (for example, a YAML footer comment).
	const nl = current.includes("\r\n") ? "\r\n" : "\n";
	return result.map((line, i) =>
		i + 1 < result.length && line && !line.endsWith("\n") ? `${line}${nl}` : line).join("");
}

function undo(file, current, history, yamlVersion) {
	const { format, before, after } = history;
	if (current === after) return before;
	if (current === before || current === null) return current;
	if (!format) {
		const merged = mergeText(current, history);
		if (merged === undefined) throw overlappingEdit(file, history);
		return merged === "" && before === null ? null : merged;
	}

	const original = readConfig(format, before, yamlVersion);
	const installed = readConfig(format, after, yamlVersion);
	const live = readConfig(format, current, yamlVersion);
	const registration = registrationOverlap(original, installed, live);
	if (registration) throw overlappingEdit(file, history, registration);

	if (format === "toml") {
		const merged = mergeText(current, history);
		if (merged === undefined) throw overlappingEdit(file, history);
		readConfig(format, merged);
		return merged === "" && before === null ? null : merged;
	}

	const changes = [];
	const overlap = configInverse(format, original, installed, live, [], changes);
	if (overlap) throw overlappingEdit(file, history, overlap);
	if (!changes.length) return current;
	let restored;
	try {
		restored = editConfig(format, current, changes, yamlVersion);
	} catch (error) {
		throw new Error(`${file}: ${error.message}`, { cause: error });
	}
	const comments = configComments(format, current);
	if (before !== null) {
		// Reuse the original spelling and layout only if the textual merge
		// agrees with the scoped inverse and keeps every current comment.
		const merged = mergeText(current, history);
		if (merged !== undefined && keepsComments(format, merged, comments)) {
			try {
				if (isDeepStrictEqual(readConfig(format, merged, yamlVersion), readConfig(format, restored, yamlVersion))) return merged;
			} catch {
				// A textual merge can be invalid even when the edits do not overlap.
			}
		}
	}
	if (!keepsComments(format, restored, comments)) throw overlappingEdit(file, history);
	return restored;
}

export class FilePlan {
	constructor(stateFile, backupDir, yamlVersion) {
		this.stateFile = stateFile;
		this.backupDir = backupDir;
		this.yamlVersion = yamlVersion;
		const previous = stateFile && readText(stateFile);
		this.history = new Map(previous ? JSON.parse(previous) : []);
		this.files = new Map();
	}

	file(file) {
		let entry = this.files.get(file);
		if (!entry) {
			const before = fileAt(file);
			entry = { file, before, after: before.text };
			this.files.set(file, entry);
		}
		return entry;
	}

	text(file, text) {
		this.file(file).after = text;
	}

	config(file, format, changes, userBooleans) {
		const entry = this.file(file);
		try {
			entry.after = editConfig(format, entry.after, changes, this.yamlVersion);
			entry.format = format;
			entry.userBooleans = userBooleans;
		} catch (error) {
			throw new Error(`${file}: ${error.message}`, { cause: error });
		}
	}

	value(file, format) {
		try {
			return readConfig(format, this.file(file).after, this.yamlVersion);
		} catch (error) {
			throw new Error(`${file}: ${error.message}`, { cause: error });
		}
	}

	finish(uninstall = false) {
		if (uninstall) {
			for (const [file, history] of this.history) {
				const entry = this.file(file);
				entry.after = undo(file, entry.before.text, history, this.yamlVersion);
			}
			if (this.history.size) this.text(this.stateFile, null);
		} else if (this.stateFile) {
			let updated = this.historyChanged;
			for (const entry of this.files.values()) {
				const previous = this.history.get(entry.file);
				const changed = entry.before.text !== entry.after;
				if (!changed && (!previous || !entry.userBooleans)) continue;
				const adopted = previous && rebaseBooleans(entry.before.text, previous, entry.userBooleans, this.yamlVersion);
				const before = adopted ? undo(entry.file, entry.before.text, adopted, this.yamlVersion) : entry.before.text;
				const backup = previous ? previous.backup : entry.before.text !== null ? this.backupFor(entry.file) : undefined;
				if (!changed && adopted === previous) continue;
				this.history.set(entry.file, { before, after: entry.after, format: entry.format, backup, directory: previous?.directory });
				updated = true;
			}
			if (updated) {
				const state = this.file(this.stateFile);
				state.after = json([...this.history]);
				if (this.directoryClaim) state.claim = { ...this.directoryClaim, history: this.history };
			}
		}
		// Applying a claim fills in the new identity, so its provisional state bytes may still match.
		return [...this.files.values()].filter(entry => entry.claim || entry.before.text !== entry.after).map(entry => ({
			...entry,
			backup: this.backupDir && entry.file !== this.stateFile && entry.before.text !== null ? this.backupFor(entry.file) : null,
		}));
	}

	backupFor(file) {
		return path.join(this.backupDir, `${keyFor(file)}-${path.basename(file)}.bak`);
	}
}

function pruneDirectories({ paths, identity }) {
	const root = paths.at(-1);
	if (directoryIdentity(root) !== identity) return;
	const resolved = physicalPath(root);
	for (const directory of paths) {
		const relative = path.relative(resolved, physicalPath(directory));
		if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) continue;
		try {
			rmdirSync(directory);
		} catch (error) {
			if (!["ENOENT", "ENOTEMPTY", "ENOTDIR", "EEXIST"].includes(error.code)) throw error;
		}
	}
}

export function applyFiles(entries) {
	const applied = [];
	const backupPaths = new Set();
	const created = [];
	try {
		for (const entry of entries) {
			if (!entry.claim) continue;
			const { paths, file, history } = entry.claim;
			const directory = paths.at(-1);
			mkdirSync(path.dirname(directory), { recursive: true, mode: 0o700 });
			// Only record ownership after an exclusive create, never after adopting an existing directory.
			mkdirSync(directory, { mode: 0o700 });
			const identity = directoryIdentity(directory);
			created.push({ paths, identity });
			history.get(file).directory = identity;
			entry.after = json([...history]);
		}
		for (const { file, before, backup } of entries) {
			if (readText(file) !== before.text) throw new Error(`${file} changed while planning the install; run the command again`);
			if (backup) {
				mkdirSync(path.dirname(backup), { recursive: true, mode: 0o700 });
				writeFileSync(backup, before.text, { flag: "wx", mode: 0o600 });
				backupPaths.add(path.dirname(backup));
			}
		}
		for (const entry of entries) {
			if (readText(entry.file) !== entry.before.text) throw new Error(`${entry.file} changed during installation; run the command again`);
			writeAtomic(entry.file, entry.after, entry.before.mode);
			applied.push(entry);
		}
		for (const { prune } of entries) if (prune) pruneDirectories(prune);
	} catch (error) {
		const problems = [];
		for (const { file, before, after } of applied.reverse()) {
			try {
				if (readText(file) !== after) throw new Error(`${file} changed during rollback`);
				writeAtomic(file, before.text, before.mode);
			} catch (rollbackError) {
				problems.push(rollbackError.message);
			}
		}
		for (const directory of created.reverse()) {
			try {
				pruneDirectories(directory);
			} catch (rollbackError) {
				problems.push(rollbackError.message);
			}
		}
		if (problems.length) {
			const backups = backupPaths.size ? `; backups: ${[...backupPaths].join(", ")}` : "";
			throw new Error(`${error.message}; rollback failed: ${problems.join("; ")}${backups}`, { cause: error });
		}
		throw error;
	}
	return backupPaths;
}
