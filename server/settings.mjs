import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const isConfigured = value => typeof value === "string" && value.trim() !== "" && !/\$\{[^}]*\}/.test(value);
export const claudeOptionEnv = key => `PAOTUI_CLAUDE_OPTION_${key.toUpperCase()}`;
export const claudeInheritedTag = "paotui:inherited:";
export const claudeOptionTag = "paotui:option:";
export const settingEnvNames = key => [`PAOTUI_${key.toUpperCase()}`, `COMPUTER_${key.toUpperCase()}`];
export const claudeInheritedBinding = name => `${claudeInheritedTag}\${${name}:-unset}`;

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

export function resolveSetting(key, env, file, unknown) {
	const [parse, fallback] = settingSpecs[key];
	const [name, legacy] = settingEnvNames(key);
	const option = claudeOptionEnv(key);
	const fromEnv = (name, raw) => {
		if (unknown && raw?.includes(unknown)) return { value: unknown, source: `env ${name}` };
		const value = isConfigured(raw) ? parse(raw) : undefined;
		if (value !== undefined) return { value, source: `env ${name}` };
	};
	const rawOption = env[option];
	const taggedOption = rawOption?.startsWith(claudeOptionTag);
	const inherited = env[name]?.startsWith(claudeInheritedTag);
	const inheritedLegacy = env[legacy]?.startsWith(claudeInheritedTag);
	let configured;
	if (taggedOption || inherited || inheritedLegacy) {
		// Claude expands the inherited bindings before applying the manifest
		// environment. A literal replacing one of them has no inherited tag.
		configured = (!inherited ? fromEnv(name, env[name]) : undefined)
			?? (!inheritedLegacy ? fromEnv(legacy, env[legacy]) : undefined)
			?? fromEnv(option, taggedOption ? rawOption.slice(claudeOptionTag.length) : rawOption)
			?? (inherited ? fromEnv(name, env[name].slice(claudeInheritedTag.length)) : undefined)
			?? (inheritedLegacy ? fromEnv(legacy, env[legacy].slice(claudeInheritedTag.length)) : undefined);
	} else {
		// Updating another host can advance the shared launcher before Claude's
		// manifest is upgraded. Keep the earlier untagged option precedence.
		const selected = isConfigured(env[name]) ? name : legacy;
		configured = fromEnv(option, rawOption) ?? fromEnv(selected, env[selected]);
	}
	if (configured) return configured;
	if (unknown && file === undefined) return { value: unknown, source: "file" };
	const value = file[key] === undefined ? undefined : parse(String(file[key]));
	return value === undefined ? { value: fallback, source: "default" } : { value, source: "file" };
}
