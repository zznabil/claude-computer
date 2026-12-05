import path from "node:path";
import { isConfigured, settingSpecs, settingsFile } from "../server/settings.mjs";
import { json } from "./files.mjs";

export function collectSettings(sources, env, home, overrides, configFile) {
	const previous = { ...env, ...overrides };
	for (const key of ["PAOTUI_DATA_DIR", "CLAUDE_PLUGIN_DATA", "PLUGIN_DATA"]) {
		const dir = previous[key];
		if (typeof dir !== "string" || !dir.trim()) continue;
		if (!isConfigured(dir) || !path.isAbsolute(dir) || dir.includes("{env:")) {
			throw new Error(`${configFile}: set ${key} to its absolute data directory and rerun install`);
		}
		break;
	}
	sources.add(settingsFile(previous, home));
}

function readSettings(plan, file) {
	const text = plan.file(file).before.text;
	if (text === null) return {};
	try {
		const values = JSON.parse(text);
		if (!values || typeof values !== "object" || Array.isArray(values)) throw new Error("Expected a settings object");
		return values;
	} catch (error) {
		throw new Error(`${file}: repair this paotui settings file and rerun install (${error.message})`, { cause: error });
	}
}

export function migrateSettings(plan, target, sources) {
	if (!sources.size) return;
	const shared = readSettings(plan, target);
	const seen = new Map();
	let changed = false;
	// Only copy settings the server uses, never arbitrary contents from old data directories.
	for (const file of [target, ...sources]) {
		const values = file === target ? shared : readSettings(plan, file);
		for (const [key, [parse]] of Object.entries(settingSpecs)) {
			const value = parse(String(values[key]));
			if (value === undefined) continue;
			const prior = seen.get(key);
			if (prior && prior.value !== value) {
				throw new Error(`Conflicting paotui setting '${key}' in ${prior.file} and ${file}; align this setting in both files and rerun install`);
			}
			if (prior) continue;
			seen.set(key, { value, file });
			if (file !== target) {
				shared[key] = value;
				changed = true;
			}
		}
	}
	if (changed) plan.text(target, json(shared));
}
