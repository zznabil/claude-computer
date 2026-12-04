// Host detection, data directory and settings, shared by Claude Code and
// Antigravity (agy).
//
// An explicit Claude option wins unless its MCP registration supplies an
// override instead. Otherwise use PAOTUI_*, legacy COMPUTER_*, settings.json,
// then the default. Unexpanded placeholders and Claude reset values fall through.

import { readFileSync } from "node:fs";
import { claudeOptionEnv, isConfigured, settingSpecs, settingsFile } from "./settings.mjs";

const env = process.env;

/** Plugin version from package.json (kept equal to both plugin manifests by test). */
export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

/** Which host started the server. */
export const HOST = env.CLAUDE_PLUGIN_ROOT ? "claude-code" : env.PLUGIN_ROOT ? "antigravity" : "standalone";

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
function envSetting(name, e = env) {
	if (isConfigured(e[name])) return { name, value: e[name] };
	const old = name.replace(/^PAOTUI_/, "COMPUTER_");
	if (isConfigured(e[old])) return { name: old, value: e[old] };
	return undefined;
}

function pickSetting(key, parse, fallback) {
	const option = claudeOptionEnv(key);
	if (isConfigured(env[option])) {
		const value = parse(env[option]);
		if (value !== undefined) {
			sources[key] = `env ${option}`;
			return value;
		}
	}
	const found = envSetting(`PAOTUI_${key.toUpperCase()}`);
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

export const SETTINGS = Object.fromEntries(
	Object.entries(settingSpecs).map(([key, [parse, fallback]]) => [key, pickSetting(key, parse, fallback)]),
);
export const SETTING_SOURCES = sources;
