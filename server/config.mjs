// Host detection, data directory and settings, shared by Claude Code and
// Antigravity (agy).
//
// Settings precedence, per key: environment variable (PAOTUI_*, or the
// legacy COMPUTER_* name), then
// `settings.json` in the plugin data directory, then the default. An env value
// that is empty or still an unexpanded `${...}` placeholder counts as unset.

import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const env = process.env;

/** Plugin version from package.json (kept equal to both plugin manifests by test). */
export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

/** Which host started the server. */
export const HOST = env.CLAUDE_PLUGIN_ROOT ? "claude-code" : env.PLUGIN_ROOT ? "antigravity" : "standalone";

const set = v => typeof v === "string" && v.trim() !== "" && !/\$\{[^}]*\}/.test(v);

/** Managed installations share a data directory; standalone plugins retain their host-specific data. */
export function dataDir(e = env) {
	if (set(e.PAOTUI_DATA_DIR)) return e.PAOTUI_DATA_DIR;
	if (set(e.CLAUDE_PLUGIN_DATA)) return e.CLAUDE_PLUGIN_DATA;
	if (set(e.PLUGIN_DATA)) return e.PLUGIN_DATA;
	return path.join(os.homedir(), ".cache", "paotui");
}

/**
 * Where the plugin kept its data before the rename from `computer` (repo
 * claude-computer): the same host's folder under the old plugin id.
 */
export function legacyDataDir(e = env) {
	if (set(e.CLAUDE_PLUGIN_DATA)) return path.join(path.dirname(e.CLAUDE_PLUGIN_DATA), "computer-claude-computer");
	if (set(e.PLUGIN_DATA)) return path.join(path.dirname(e.PLUGIN_DATA), "computer");
	return path.join(os.homedir(), ".cache", "claude-computer");
}

/** settings.json in the data folder; before the first one is written there, the one under the old plugin id. */
export function settingsFile(e = env) {
	const now = path.join(dataDir(e), "settings.json");
	if (set(e.PAOTUI_DATA_DIR)) return now;
	const old = path.join(legacyDataDir(e), "settings.json");
	return !existsSync(now) && existsSync(old) ? old : now;
}

export const SETTINGS_FILE = settingsFile();

function readSettingsFile() {
	try {
		const parsed = JSON.parse(readFileSync(SETTINGS_FILE, "utf8"));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
	} catch (error) {
		if (error?.code !== "ENOENT") process.stderr.write(`[paotui] ignoring ${SETTINGS_FILE}: ${error.message}\n`);
		return {};
	}
}

const file = readSettingsFile();
const sources = {};

/** An env setting by its name (PAOTUI_X), else by its pre-rename name (COMPUTER_X). */
export function envSetting(name, e = env) {
	if (set(e[name])) return { name, value: e[name] };
	const old = name.replace(/^PAOTUI_/, "COMPUTER_");
	if (set(e[old])) return { name: old, value: e[old] };
	return undefined;
}

function pickSetting(key, envName, parse, fallback) {
	const found = envSetting(envName);
	if (found) {
		const v = parse(found.value);
		if (v !== undefined) {
			sources[key] = `env ${found.name}`;
			return v;
		}
	}
	if (file[key] !== undefined) {
		const v = parse(String(file[key]));
		if (v !== undefined) {
			sources[key] = SETTINGS_FILE;
			return v;
		}
	}
	sources[key] = "default";
	return fallback;
}

const takeover = v => (v === "prefer" || v === "fallback" || v === "refuse" ? v : undefined);
const positive = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : undefined);
const imageMaxEdge = v => Number.isSafeInteger(Number(v)) && Number(v) >= 0 ? Number(v) : undefined;

export const SETTINGS = {
	takeover: pickSetting("takeover", "PAOTUI_TAKEOVER", takeover, "prefer"),
	max_width: pickSetting("max_width", "PAOTUI_MAX_WIDTH", positive, 1366),
	max_height: pickSetting("max_height", "PAOTUI_MAX_HEIGHT", positive, 768),
	image_max_edge: pickSetting("image_max_edge", "PAOTUI_IMAGE_MAX_EDGE", imageMaxEdge, 0),
	call_timeout_ms: pickSetting("call_timeout_ms", "PAOTUI_CALL_TIMEOUT_MS", positive, 120000),
	ax_timeout_ms: pickSetting("ax_timeout_ms", "PAOTUI_AX_TIMEOUT_MS", positive, 30000),
	install_timeout_ms: pickSetting("install_timeout_ms", "PAOTUI_INSTALL_TIMEOUT_MS", positive, 600000),
};
export const SETTING_SOURCES = sources;
