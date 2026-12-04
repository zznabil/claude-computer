import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { diff3Merge, diffIndices } from "node-diff3";
import { editConfig, readConfig } from "./config-text.mjs";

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

function undo(file, current, history) {
	if (current === history.after) return history.before;
	if (current === history.before || current === null) return current;
	// Merge the inverse of our change, not a wholesale replacement with an old
	// config. If the user edited the same lines, keep their file and the backup.
	const original = history.format === "yaml" ? history.before?.replaceAll("\r\n", "\n") : history.before;
	const merged = diff3Merge(lines(current), lines(history.after), lines(original));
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
		if (chars.some(part => part.conflict)) throw new Error(`${file}: changes overlap paotui's edits; compare with the backup in ${history.backup}`);
		result.push(chars.flatMap(part => part.ok).join(""));
	}
	// A restored last line may not have had a terminator before the user
	// appended more lines (for example, a YAML footer comment).
	const restored = result.map((line, i) =>
		i + 1 < result.length && line && !line.endsWith("\n") ? `${line}\n` : line).join("");
	if (restored === "" && history.before === null) return null;
	if (history.format) readConfig(history.format, restored);
	return restored;
}

export class FilePlan {
	constructor(stateFile, backupDir) {
		this.stateFile = stateFile;
		this.backupDir = backupDir;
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

	config(file, format, changes) {
		const entry = this.file(file);
		try {
			entry.after = editConfig(format, entry.after, changes);
			entry.format = format;
		} catch (error) {
			throw new Error(`${file}: ${error.message}`, { cause: error });
		}
	}

	value(file, format) {
		try {
			return readConfig(format, this.file(file).after);
		} catch (error) {
			throw new Error(`${file}: ${error.message}`, { cause: error });
		}
	}

	finish(uninstall = false) {
		if (uninstall) {
			for (const [file, history] of this.history) {
				const entry = this.file(file);
				entry.after = undo(file, entry.before.text, history);
			}
			if (this.history.size) this.text(this.stateFile, null);
		} else if (this.stateFile) {
			let updated = false;
			for (const entry of this.files.values()) {
				if (entry.before.text === entry.after) continue;
				const previous = this.history.get(entry.file);
				const before = previous ? undo(entry.file, entry.before.text, previous) : entry.before.text;
				const backup = this.backupFor(entry.file);
				this.history.set(entry.file, { before, after: entry.after, format: entry.format, backup: previous?.backup ?? backup });
				updated = true;
			}
			if (updated) this.text(this.stateFile, json([...this.history]));
		}
		return [...this.files.values()].filter(entry => entry.before.text !== entry.after).map(entry => ({
			...entry,
			backup: this.backupDir && entry.file !== this.stateFile ? this.backupFor(entry.file) : null,
		}));
	}

	backupFor(file) {
		return path.join(this.backupDir, `${keyFor(file)}-${path.basename(file)}.bak`);
	}
}

export function applyFiles(entries) {
	const applied = [];
	const backupPaths = new Set();
	try {
		for (const { file, before, backup } of entries) {
			if (readText(file) !== before.text) throw new Error(`${file} changed while planning the install; run the command again`);
			if (backup && before.text !== null) {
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
		if (problems.length) throw new Error(`${error.message}; rollback failed: ${problems.join("; ")}; backups: ${[...backupPaths].join(", ")}`, { cause: error });
		throw error;
	}
	return backupPaths;
}
