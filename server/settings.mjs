import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const isConfigured = value => typeof value === "string" && value.trim() !== "" && !/\$\{[^}]*\}/.test(value);
export const claudeOptionEnv = key => `PAOTUI_CLAUDE_OPTION_${key.toUpperCase()}`;

export function dataDir(env = process.env, home = os.homedir()) {
	for (const key of ["PAOTUI_DATA_DIR", "CLAUDE_PLUGIN_DATA", "PLUGIN_DATA"]) {
		if (isConfigured(env[key])) return env[key];
	}
	return path.join(home, ".cache", "paotui");
}

export function settingsFile(env = process.env, home = os.homedir()) {
	const current = path.join(dataDir(env, home), "settings.json");
	if (isConfigured(env.PAOTUI_DATA_DIR) || existsSync(current)) return current;
	let legacy;
	if (isConfigured(env.CLAUDE_PLUGIN_DATA)) legacy = path.join(path.dirname(env.CLAUDE_PLUGIN_DATA), "computer-claude-computer");
	else if (isConfigured(env.PLUGIN_DATA)) legacy = path.join(path.dirname(env.PLUGIN_DATA), "computer");
	else legacy = path.join(home, ".cache", "claude-computer");
	const previous = path.join(legacy, "settings.json");
	return existsSync(previous) ? previous : current;
}

const takeover = value => value === "prefer" || value === "fallback" || value === "refuse" ? value : undefined;
const positive = value => {
	const number = Number(value);
	return Number.isFinite(number) && number > 0 ? number : undefined;
};
const imageMaxEdge = value => {
	const number = Number(value);
	return Number.isSafeInteger(number) && number >= 0 ? number : undefined;
};

export const settingSpecs = {
	takeover: [takeover, "prefer"],
	max_width: [positive, 1366],
	max_height: [positive, 768],
	image_max_edge: [imageMaxEdge, 0],
	call_timeout_ms: [positive, 120000],
	ax_timeout_ms: [positive, 30000],
	install_timeout_ms: [positive, 600000],
};
