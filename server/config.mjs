// Host detection, data directory and settings, shared by Claude Code and
// Antigravity (agy).
//
// Managed Claude options distinguish literal MCP overrides from inherited
// environment values. resolveSetting also handles the ordinary host settings.

import { readFileSync } from "node:fs";
import { resolveSetting, settingSpecs, settingsFile } from "./settings.mjs";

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

const pickSetting = key => {
	const { value, source } = resolveSetting(key, env, file);
	sources[key] = source === "file" ? SETTINGS_FILE : source;
	return value;
};

export const SETTINGS = Object.fromEntries(Object.keys(settingSpecs).map(key => [key, pickSetting(key)]));
export const SETTING_SOURCES = sources;
