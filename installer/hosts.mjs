import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
	claudeInheritedBinding, claudeInheritedTag, claudeOptionEnv, claudeOptionTag, isConfigured, resolveSetting, settingEnvNames, settingSpecs, settingsFile,
} from "../server/settings.mjs";
import { editConfig, readConfig } from "./config-text.mjs";
import { json, physicalPath, readText } from "./files.mjs";
import { claudeLauncher } from "./launcher.mjs";

const description = "Inspect and act on desktop windows with paotui. Read before using desktop tools.";
const codexMarket = "paotui-local";
const codexPlugin = `paotui@${codexMarket}`;
const codexComputer = ["computer-use@openai-bundled", "unified-computer-use@openai-bundled"];
const ompRules = ["prefer-paotui", "screenshots-last", "takeover-proof"];
const executables = { claude: ["claude"], agy: ["agy", "antigravity"], codex: ["codex"], omp: ["omp"], opencode: ["opencode2", "opencode"], hermes: ["hermes"] };
const firstFile = (...files) => files.find(existsSync) ?? files[0];
const skill = guidance => `---\nname: paotui\ndescription: ${description}\n---\n\n${guidance}`;
const put = (keys, value) => [keys, value];
const add = (keys, value) => [keys, value, "add"];
const del = keys => [keys, undefined, "delete"];

export function configRoots(env, home) {
	const claude = path.resolve(env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"));
	const agy = path.resolve(env.AGY_CONFIG_DIR || path.join(env.GEMINI_CLI_HOME || home, ".gemini", "config"));
	const codex = path.resolve(env.CODEX_HOME || path.join(home, ".codex"));
	const ompBase = path.join(home, env.PI_CONFIG_DIR || ".omp");
	const profile = (env.OMP_PROFILE ?? env.PI_PROFILE ?? "").trim();
	if (profile && /[/\\]|^\.{1,2}$/.test(profile)) throw new Error("OMP_PROFILE must name a profile, not a path");
	const ompProfile = profile && profile !== "default" ? path.join(ompBase, "profiles", profile) : ompBase;
	const omp = ompProfile !== ompBase ? path.join(ompProfile, "agent") : path.resolve(env.PI_CODING_AGENT_DIR || path.join(ompBase, "agent"));
	const opencode = path.resolve(env.OPENCODE_CONFIG_DIR || path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "opencode"));
	const opencodeFile = physicalPath(path.resolve(env.OPENCODE_CONFIG ||
		firstFile(path.join(opencode, "opencode.jsonc"), path.join(opencode, "opencode.json"))));
	const local = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
	const hermesDefault = path.join(local, `hermes${env.HERMES_DATA_DIR_SUFFIX ?? ""}`);
	const hermes = path.resolve(env.HERMES_HOME || hermesDefault);
	return {
		claude: { dir: claude, anchor: claude, file: path.join(env.CLAUDE_CONFIG_DIR ? claude : home, ".claude.json") },
		agy: { dir: agy, anchor: agy, file: path.join(agy, "mcp_config.json"),
			data: path.resolve(env.GEMINI_CLI_HOME || home, ".gemini", "antigravity-cli", "plugin_data", "paotui") },
		codex: { dir: codex, anchor: codex, file: path.join(codex, "config.toml") },
		omp: { dir: omp, anchor: physicalPath(omp), file: path.join(omp, "mcp.json"), plugins: physicalPath(path.join(ompProfile, "plugins")) },
		opencode: { dir: opencode, anchor: opencodeFile, file: opencodeFile },
		hermes: { dir: hermes, anchor: hermes, file: path.join(hermes, "config.yaml") },
	};
}

export function isInstalled(name, config, env) {
	if (existsSync(config.dir) || existsSync(config.file)) return true;
	const extensions = (env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
	return (env.PATH || env.Path || "").split(path.delimiter).filter(Boolean).some(dir =>
		executables[name].some(command => extensions.some(ext =>
			statSync(path.join(dir.replace(/^"|"$/g, ""), command + ext), { throwIfNoEntry: false })?.isFile())));
}

const stdio = ctx => ({ command: ctx.node, args: [ctx.launcher] });
const stdioFields = (server, ctx) => Object.entries(stdio(ctx)).map(([key, value]) => put([...server, key], value));
const dropFields = (server, existing, ...keys) => keys.filter(key => Object.hasOwn(existing, key)).map(key => del([...server, key]));
const paotuiServer = ["mcpServers", "paotui"];
const claudeStdio = (existing, ctx, keys = paotuiServer) => [
	...stdioFields(keys, ctx),
	...(Object.hasOwn(existing, "type") ? [put([...keys, "type"], "stdio")] : []),
	...dropFields(keys, existing, "url", "headers", "headersHelper", "oauth"),
];
const claudeLegacy = "paotui@paotui";
const claudeSkills = "paotui@skills-dir";
const claudePreferences = [claudeLegacy, claudeSkills].map(id => ["enabledPlugins", id]);
const claudeEnabled = text => readConfig("json", text).enabledPlugins;
const claudeManifest = dir => path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
const claudeOptionsOf = (config, id) => config.pluginConfigs?.[id]?.options;
const claudeOptionPath = (id, key) => ["pluginConfigs", id, "options", key];
const claudeSavedOption = "saved";
const hasLiveClaudeOptions = manifest => manifest?.userConfig?.takeover?.options?.includes(claudeSavedOption);
const claudeResetNumber = -1;
const hasIsolatedClaudeOptions = manifest => manifest?.userConfig?.max_width?.min === claudeResetNumber;

function claudeMarketplacePlugin(plan, dir, data) {
	const plugins = path.join(dir, "plugins");
	const registered = plan.value(path.join(plugins, "installed_plugins.json"), "json").plugins?.[claudeLegacy];
	const install = Array.isArray(registered) ? registered.find(entry => entry.scope === "user") : registered;
	if (!install?.installPath) return;
	let root = install.installPath;
	const market = plan.value(path.join(plugins, "known_marketplaces.json"), "json").paotui;
	// Directory marketplaces load their local source rather than the cache.
	if (market?.source?.source === "directory") {
		const location = market.installLocation;
		const index = plan.value(path.join(location, ".claude-plugin", "marketplace.json"), "json");
		const source = index.plugins?.find(entry => entry.name === "paotui")?.source;
		if (typeof source === "string") root = path.resolve(location, source);
	}
	const mcpFrom = entry => entry?.mcpServers ?? entry;
	const manifest = plan.value(path.join(root, ".claude-plugin", "plugin.json"), "json");
	const definitions = Array.isArray(manifest.mcpServers) ? manifest.mcpServers : [manifest.mcpServers];
	let server = mcpFrom(plan.value(path.join(root, ".mcp.json"), "json")).paotui;
	for (const definition of definitions) {
		const config = typeof definition === "string" ? plan.value(path.resolve(root, definition), "json") : definition;
		server = mcpFrom(config)?.paotui ?? server;
	}
	if (server?.env) server = { ...server, env: Object.fromEntries(Object.entries(server.env).map(([name, value]) => [
		name, value.replaceAll("${CLAUDE_PLUGIN_ROOT}", root).replaceAll("${CLAUDE_PLUGIN_DATA}", data),
	])) };
	return { server, userConfig: manifest.userConfig, root };
}

function claudeLegacyAdoption(plan, settings) {
	const history = plan.history.get(settings);
	if (!history) return;
	const transferred = ({ enabledPlugins: flags }) => typeof flags?.[claudeLegacy] === "boolean" &&
		(flags[claudeSkills] === undefined || flags[claudeLegacy] === false && flags[claudeSkills] === false);
	let original = readConfig("json", history.before);
	if (!transferred(original) && history.backup) {
		// Earlier versions rebased both flags into the same undo snapshot.
		original = readConfig("json", readText(history.backup));
	}
	if (transferred(original)) return { history, original };
}

function claudeRetiredLegacy(adoption, legacy) {
	return legacy === false && adoption && claudeEnabled(adoption.history.after)?.[claudeLegacy] === false;
}

const bothClaudeDisabled = adoption => adoption?.original.enabledPlugins[claudeSkills] === false;
const claudeRegistration = (config, keys = paotuiServer) => keys.length === 1 ? config.paotui : config.mcpServers?.paotui;
const claudeEnvPath = (name, keys) => [...keys, "env", name];

function claudeServerAt(file, config, keys = paotuiServer) {
	return { file, keys, server: claudeRegistration(config, keys) };
}

function claudeLocalServer(plan, manifestPath, original = false) {
	const file = path.resolve(path.dirname(manifestPath), "..", ".mcp.json");
	const history = original && plan.history.get(file);
	const config = history ? readConfig("json", history.before) : plan.value(file, "json");
	return claudeServerAt(file, config, config.mcpServers === undefined ? ["paotui"] : paotuiServer);
}

function claudeGeneratedDuplicate(inline, local, history, command) {
	if (inline.server === undefined || local.server === undefined) return false;
	// History proves who added the inline entry, not who wrote the local one.
	if (history && claudeRegistration(readConfig("json", history.before)) === undefined &&
		claudeRegistration(readConfig("json", history.after)) !== undefined) return true;
	throw new Error(`${inline.file} and ${local.file}: both declare paotui; remove the duplicate registration and rerun ${command}`);
}

function claudeEnvEdits(env, previous) {
	const edits = [];
	for (const [key, [parse]] of Object.entries(settingSpecs)) {
		const literal = value => isConfigured(value) && parse(value) !== undefined;
		for (const name of settingEnvNames(key)) {
			const value = env?.[name], before = previous?.[name];
			if (value === before) continue;
			if (literal(value)) edits.push([key, name, value]);
			else if (literal(before) && (value === undefined || value === claudeInheritedBinding(name))) edits.push([key, name, undefined]);
		}
	}
	return edits;
}

function rebaseClaudeEnv(plan, { file, keys, server }) {
	const history = plan.history.get(file);
	if (!history || !server?.env) return [];
	const env = server.env;
	const installed = claudeRegistration(readConfig("json", history.after), keys)?.env;
	const edits = claudeEnvEdits(env, installed);
	const changes = edits.map(([, name]) => env[name] === undefined ? del(claudeEnvPath(name, keys)) : put(claudeEnvPath(name, keys), env[name]));
	// All other edits remain subject to the registration overlap check.
	if (changes.length) plan.history.set(file, { ...history, after: editConfig("json", history.after, changes) });
	return edits;
}

const claudeOptionExpression = (value, schema, options) => value
	.replace(/\$\{user_config\.([^}]+)\}/g, (placeholder, key) => String(schema?.[key] ? options?.[key] ?? schema[key].default ?? placeholder : placeholder));

function claudeResolvedEnv(registration, schema, options, inherited) {
	const env = { ...inherited };
	for (const [name, value] of Object.entries(registration?.env ?? {})) {
		env[name] = claudeOptionExpression(value, schema, options)
			.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (placeholder, key, fallback) =>
				Object.hasOwn(inherited, key) ? inherited[key] || fallback || placeholder : unknownClaudeInput);
	}
	return env;
}

const claudeEnvRefusal = (file, key) => new Error(
	`${file}: uninstall cannot preserve the later paotui '${key}' MCP override; undo the later MCP environment edits and rerun uninstall`,
);
const claudeOptionRefusal = (file, key) => new Error(
	`${file}: uninstall cannot preserve the effective paotui '${key}' setting in the restored Claude plugin; configure a value the original plugin supports and rerun uninstall`,
);
// Uninstall runs outside Claude. Neither the installer's environment nor an
// earlier Claude process tells us what the next launch will inherit.
const unknownClaudeInput = "\0";
const claudeUnknownEnv = Object.fromEntries(
	[...Object.keys(settingSpecs).flatMap(settingEnvNames), "PAOTUI_DATA_DIR", "PLUGIN_DATA"].map(name => [name, unknownClaudeInput]),
);

const claudePathEnv = ["PAOTUI_DATA_DIR", "CLAUDE_PLUGIN_DATA", "PLUGIN_DATA", "PAOTUI_NATIVE_FILE"];

function checkClaudeAdoption(server, { launcher }, file, root) {
	if (!server) return;
	const dialect = claudeLauncher(server, launcher, root);
	const env = server.env ?? {};
	// Do not activate generated bindings an earlier runtime ignored, or
	// replace a standalone runtime's effective native addon override.
	const tagged = Object.entries(env).some(([name, value]) =>
		typeof value === "string" && (name.startsWith("PAOTUI_CLAUDE_OPTION_") && value.startsWith(claudeOptionTag) ||
			/^(PAOTUI|COMPUTER)_/.test(name) && value.startsWith(claudeInheritedTag)));
	if (tagged && dialect !== "shared" && dialect !== "current")
		throw new Error(`${file}: install cannot verify these generated paotui environment bindings; replace them with the intended explicit values and rerun install`);
	if (/\S/.test(env.PAOTUI_NATIVE_FILE ?? "") && dialect !== "shared" && dialect !== "legacy")
		throw new Error(`${file}: install would override the native addon selected by PAOTUI_NATIVE_FILE; remove that MCP environment override and rerun install`);
	return dialect;
}

function claudeRuntimeValues({ server, userConfig, root, data }, options, home, dialect, sharedSettings) {
	const env = claudeResolvedEnv(server, userConfig, options, { ...claudeUnknownEnv, CLAUDE_PLUGIN_ROOT: root, CLAUDE_PLUGIN_DATA: data });
	if (dialect === "legacy") delete env.PAOTUI_DATA_DIR;
	let saved;
	const fallback = key => {
		const dataSource = [env.PAOTUI_DATA_DIR, env.CLAUDE_PLUGIN_DATA, env.PLUGIN_DATA].find(isConfigured);
		if (dialect !== "shared" && dataSource?.includes(unknownClaudeInput)) return unknownClaudeInput;
		saved ??= JSON.parse(readText(dialect === "shared" ? sharedSettings : settingsFile(env, home)) ?? "{}") ?? {};
		return resolveSetting(key, {}, saved).value;
	};
	return {
		fallback,
		value(key) {
			const [name, alias] = settingEnvNames(key);
			const option = claudeOptionEnv(key);
			let input = env;
			if (dialect === "legacy") {
				// The old server selects a configured canonical name before
				// parsing it, and treats inherited tags as ordinary invalid values.
				const selected = isConfigured(env[name]) ? env[name] : env[alias];
				input = selected?.startsWith(claudeInheritedTag) ? {} : { [name]: selected };
			} else if (!dialect && (env[option]?.startsWith(claudeOptionTag) ||
				[name, alias].some(slot => env[slot]?.startsWith(claudeInheritedTag)))) return unknownClaudeInput;
			const resolved = resolveSetting(key, input, undefined, unknownClaudeInput);
			return resolved.source === "file" ? fallback(key) : resolved.value;
		},
	};
}

function claudeBinding(registration, options, name) {
	const value = registration.server?.env?.[name];
	return value === undefined ? value : claudeOptionExpression(value, registration.userConfig, options)
		.replace(/\$\{(CLAUDE_PLUGIN_ROOT|CLAUDE_PLUGIN_DATA)(?::-([^}]*))?\}/g, (placeholder, key, fallback) =>
			(key === "CLAUDE_PLUGIN_ROOT" ? registration.root : registration.data) || fallback || placeholder);
}

function claudeTransfer({ options, source, home, sharedSettings }) {
	const launcher = path.resolve(sharedSettings, "..", "..", "launch.mjs");
	const dialects = new Map();
	const dialect = ({ server, root }) => {
		if (!dialects.has(server)) dialects.set(server, claudeLauncher(server, launcher, root));
		return dialects.get(server);
	};
	const from = dialect(source);
	const live = claudeRuntimeValues(source, options, home, from, sharedSettings);
	const destination = (target, targetOptions) => claudeRuntimeValues(target, targetOptions, home, dialect(target), sharedSettings);
	return {
		desired: live.value,
		canRelocate(target) {
			if (from !== "shared") return false;
			const to = dialect(target);
			return to === "shared" || to === "legacy" && claudePathEnv.every(name => target.server.env?.[name] === undefined);
		},
		canCheckAll(target) {
			const to = dialect(target);
			return from === "shared" && (to === "shared" || to === "legacy" ||
				to === "current" && path.isAbsolute(claudeBinding(target, undefined, "PAOTUI_DATA_DIR") ?? ""));
		},
		sameInheritance(target, targetOptions, key) {
			const names = settingEnvNames(key);
			const option = claudeOptionEnv(key);
			const sourceOption = claudeBinding(source, options, option);
			const targetOption = claudeBinding(target, targetOptions, option);
			if (!names.every(name => claudeBinding(source, options, name) === claudeBinding(target, targetOptions, name))) return false;
			const to = dialect(target);
			if (from === "shared" && to === "shared") return sourceOption === targetOption;
			// Across runtime dialects, only ordinary bindings with the same
			// fallback prove equivalence for an unknown inherited value.
			if (!from || !to || isConfigured(sourceOption) || isConfigured(targetOption) ||
				names.some(name => claudeBinding(source, options, name)?.startsWith(claudeInheritedTag))) return false;
			const fallback = live.fallback(key);
			return fallback !== unknownClaudeInput && fallback === destination(target, targetOptions).fallback(key);
		},
		destination(target, targetOptions, key) {
			return destination(target, targetOptions).value(key);
		},
	};
}

const claudeRelocationRefusal = (inline, local, command, keys) => new Error(
	`${inline.file} and ${local.file}: cannot safely retire the inline paotui registration${keys?.size ? ` for ${[...keys].map(key => `'${key}'`).join(", ")}` : ""}; keep the intended policy in .mcp.json, remove the inline paotui entry and rerun ${command}`,
);

function checkClaudeRelocation(inline, local, { transfer, options, later, active, command }) {
	if (active && !transfer.canRelocate(local)) throw claudeRelocationRefusal(inline, local, command);
	const conflicts = new Set();
	const localEnv = local.server.env;
	for (const [key, , value] of claudeEnvEdits(inline.server.env)) {
		const parse = settingSpecs[key][0];
		if (!settingEnvNames(key).some(name => isConfigured(localEnv?.[name]) && parse(localEnv[name]) === parse(value))) conflicts.add(key);
	}
	for (const [key, name, value] of later) {
		if (value === undefined && isConfigured(localEnv?.[name]) && settingSpecs[key][0](localEnv[name]) !== undefined) conflicts.add(key);
	}
	if (active) for (const key of Object.keys(settingSpecs)) {
		const desired = transfer.desired(key);
		if (desired === unknownClaudeInput
			? !transfer.sameInheritance(local, options, key)
			: desired !== transfer.destination(local, options, key)) conflicts.add(key);
	}
	if (conflicts.size) throw claudeRelocationRefusal(inline, local, command, conflicts);
}

function claudeSupportsOption(schema, key, value) {
	const option = schema?.[key];
	return option?.type === typeof value && (option.options === undefined || option.options.includes(value)) &&
		(option.min === undefined || option.min <= value) && (option.max === undefined || option.max >= value);
}

function checkClaudePreferences(settings, legacy, skills, command) {
	if (typeof legacy === "boolean" && typeof skills === "boolean" && (legacy || skills)) {
		throw new Error(
			`${settings}: ${claudeLegacy} and ${claudeSkills} have conflicting preferences for the same plugin name; remove the unwanted preference and rerun ${command}`,
		);
	}
}

export function restoreClaudePreferences(plan, { dir }, { home, sharedSettings }) {
	const settings = path.join(dir, "settings.json");
	const manifestPath = claudeManifest(dir);
	const manifestHistory = plan.history.get(manifestPath);
	if (!manifestHistory) return;
	const manifest = plan.value(manifestPath, "json");
	const inline = claudeServerAt(manifestPath, manifest);
	const local = claudeLocalServer(plan, manifestPath);
	const relocating = claudeGeneratedDuplicate(inline, local, manifestHistory, "uninstall");
	const live = inline.server === undefined ? local : inline;
	const registration = live.server;
	const originalManifest = readConfig("json", manifestHistory.before);
	const originalInline = claudeServerAt(manifestPath, originalManifest);
	const originalSkills = originalInline.server === undefined && manifestHistory.before !== null
		? claudeLocalServer(plan, manifestPath, true) : originalInline;
	const adoption = claudeLegacyAdoption(plan, settings);
	const both = bothClaudeDisabled(adoption);
	const returningToLegacy = Boolean(adoption && !(both && originalSkills.server));
	const config = plan.value(settings, "json");
	const flags = config.enabledPlugins;
	const legacy = flags?.[claudeLegacy], skills = flags?.[claudeSkills];
	const retired = skills !== undefined && claudeRetiredLegacy(adoption, legacy);
	if (adoption && !retired) checkClaudePreferences(settings, legacy, skills, "uninstall");
	const enabled = !retired && typeof legacy === "boolean" ? legacy : skills !== false && registration !== undefined;
	const changes = !adoption ? [] : both && (originalSkills.server || !enabled)
		? [enabled ? del(claudePreferences[0]) : put(claudePreferences[0], false), put(claudePreferences[1], enabled)]
		: [put(claudePreferences[0], enabled), del(claudePreferences[1])];
	const later = rebaseClaudeEnv(plan, live);
	const root = path.dirname(path.dirname(manifestPath));
	const skillData = path.join(dir, "plugins", "data", "paotui-skills-dir");
	const original = adoption?.original ?? {};
	const history = adoption?.history;
	const installed = history ? readConfig("json", history.after) : {};
	const targetId = returningToLegacy ? claudeLegacy : claudeSkills;
	const targetData = path.join(dir, "plugins", "data", targetId.replace("@", "-"));
	const destination = returningToLegacy
		? { ...claudeMarketplacePlugin(plan, dir, targetData), data: targetData }
		: { ...originalSkills, userConfig: originalManifest.userConfig, root, data: targetData };
	const restoring = returningToLegacy || destination.server;
	const options = claudeOptionsOf(config, claudeSkills);
	const transfer = (restoring || relocating) && claudeTransfer({
		options, home, sharedSettings, source: { server: registration, userConfig: manifest.userConfig, root, data: skillData },
	});
	const retainingLocal = relocating && !returningToLegacy;
	if (retainingLocal) {
		const restored = destination.file === local.file ? destination : { ...local, userConfig: originalManifest.userConfig, root, data: targetData };
		if (typeof restored.server?.command !== "string" || restored.server.url !== undefined) throw claudeRelocationRefusal(inline, local, "uninstall");
		checkClaudeRelocation(inline, restored, { transfer, options, later, active: enabled, command: "uninstall" });
	}
	// A fresh installation has no registration to receive live overrides.
	const envChanges = restoring ? restoreClaudeSettings(changes, {
		transfer, manifest, original, installed, config, destination, targetId, manifestPath, settings, returningToLegacy, enabled,
		inheritLegacy: both && enabled,
		edits: retainingLocal ? [] : claudeEnvEdits(registration?.env, returningToLegacy || destination.file === live.file ? destination.server?.env : undefined)
			.filter(([, , value]) => !returningToLegacy || !both || value !== undefined),
	}) : [];
	if (retainingLocal && envChanges.length) throw claudeRelocationRefusal(inline, local, "uninstall");
	if (envChanges.length) {
		const snapshot = plan.history.get(destination.file);
		if (snapshot) {
			plan.history.set(destination.file, { ...snapshot, before: editConfig("json", snapshot.before, envChanges) });
		} else {
			plan.config(destination.file, "json", envChanges);
		}
	}
	if (!changes.length) return;
	const entry = plan.file(settings);
	if (history && entry.before.text === history.after && changes.length === 2 &&
		changes.every(([keys, value]) => original.enabledPlugins[keys[1]] === value)) return;
	plan.config(settings, "json", changes);
	// Undo only the managed preferences and option changes.
	if (history) plan.history.set(settings, { ...history, before: entry.after, after: entry.before.text });
}

function claudePluginChanges(plan, settings, manifest, plugins, adoption) {
	const legacy = plugins?.[claudeLegacy];
	const skills = plugins?.[claudeSkills];
	if (claudeRetiredLegacy(adoption, legacy)) {
		const { history } = adoption;
		const observed = skills === undefined ? del(claudePreferences[1]) : put(claudePreferences[1], skills);
		const after = editConfig("json", history.after, [observed]);
		plan.history.set(settings, { ...history, after });
		return [del(claudePreferences[0]), put(claudePreferences[1], skills ?? false)];
	}
	checkClaudePreferences(settings, legacy, skills, "install");
	if (legacy === false && skills === false) return [del(claudePreferences[0])];
	if (skills !== undefined || plan.history.has(settings) || plan.history.has(manifest)) return [];
	if (typeof legacy === "boolean") return [del(claudePreferences[0]), put(claudePreferences[1], legacy)];
	return plan.file(manifest).before.text === null ? [put(claudePreferences[1], true)] : [];
}

function claudeOption(options, key) {
	const raw = options?.[key];
	const value = typeof raw === "number" ? String(raw) : raw;
	if (isConfigured(value)) return settingSpecs[key]?.[0](value);
}

function restoreClaudeSettings(changes, {
	transfer, manifest, original, installed, config, destination, targetId, edits, manifestPath, settings,
	returningToLegacy, inheritLegacy, enabled,
}) {
	const current = claudeOptionsOf(config, claudeSkills);
	const after = claudeOptionsOf(installed, claudeSkills);
	const before = claudeOptionsOf(original, claudeSkills);
	const target = claudeOptionsOf(config, targetId);
	const envChanges = [];
	const unverified = [];
	const edited = new Set(edits.map(([key]) => key));
	const stdio = typeof destination.server?.command === "string" && destination.server.url === undefined;
	const canEditEnv = stdio && !returningToLegacy;
	const envPath = name => claudeEnvPath(name, destination.keys);
	if (edits.length && !returningToLegacy) {
		if (!canEditEnv) throw claudeEnvRefusal(destination.file, edits[0][0]);
		const env = { ...destination.server.env };
		destination.server = { ...destination.server, env };
		for (const [, name, value] of edits) {
			if (value === undefined) {
				delete env[name];
				envChanges.push(del(envPath(name)));
			} else {
				env[name] = value;
				envChanges.push(put(envPath(name), value));
			}
		}
	}
	const options = manifest.userConfig ?? {};
	const allSettings = enabled && transfer.canCheckAll(destination);
	for (const key of Object.keys(settingSpecs)) {
		const value = current?.[key];
		const changed = (returningToLegacy || inheritLegacy) && value !== after?.[key];
		const inherited = inheritLegacy && claudeOption({ [key]: options[key]?.default }, key) !== undefined;
		let option = returningToLegacy && changed ? claudeOption(current, key) : target?.[key];
		const valid = option === undefined || !destination.userConfig?.[key] ||
			claudeSupportsOption(destination.userConfig, key, option);
		const configured = !returningToLegacy && value !== undefined;
		const active = enabled && destination.server !== undefined && (allSettings || Object.hasOwn(options, key));
		const editedEnv = edited.has(key);
		if (changed || inherited || active || !valid || editedEnv) {
			const refusal = () => editedEnv ? claudeEnvRefusal(destination.file ?? manifestPath, key) : claudeOptionRefusal(settings, key);
			if (returningToLegacy && !stdio) throw refusal();
			const desired = transfer.desired(key);
			const optionsWith = proposed => proposed === target?.[key] ? target : { ...target, [key]: proposed };
			const valueWith = proposed => transfer.destination(destination, optionsWith(proposed), key);
			if (desired === unknownClaudeInput) {
				if (!valid || !transfer.sameInheritance(destination, optionsWith(option), key)) unverified.push(key);
			} else if (!valid || valueWith(option) !== desired) {
				if (!stdio) throw refusal();
				const supported = claudeSupportsOption(destination.userConfig, key, desired);
				const [name, alias] = settingEnvNames(key);
				const removed = edits.some(([, slot, literal]) => slot === name && literal === undefined);
				const addedAlias = edits.some(([, slot, literal]) => slot === alias && literal !== undefined);
				// A later literal does not replace the original identity's
				// saved option if that identity can only honour one of them.
				const moveOption = returningToLegacy || inherited || changed || removed || configured && !editedEnv;
				const unbound = destination.server.env?.[name] === undefined;
				if (supported && moveOption && option !== desired && valueWith(desired) === desired) {
					option = desired;
				} else if (!valid && valueWith(undefined) === desired) {
					option = undefined;
				} else if (canEditEnv && unbound && supported && (removed || (configured || inherited) && !editedEnv)) {
					// Preserve the option without pinning it as a literal.
					const binding = `\${user_config.${key}}`;
					(destination.server.env ??= {})[name] = binding;
					envChanges.push(put(envPath(name), binding));
					option = desired;
				} else if (canEditEnv && unbound && valid && !removed && (addedAlias || inherited || changed || configured)) {
					// The old runtime can prefer the canonical name from the
					// next Claude process over an alias or an unbound option.
					(destination.server.env ??= {})[name] = String(desired);
					envChanges.push(put(envPath(name), String(desired)));
				} else {
					throw refusal();
				}
				if (valueWith(option) !== desired) throw refusal();
			}
			const keys = claudeOptionPath(targetId, key);
			if (option !== target?.[key]) changes.push(option === undefined ? del(keys) : put(keys, option));
		}
		if (returningToLegacy && value !== before?.[key]) {
			const keys = claudeOptionPath(claudeSkills, key);
			changes.push(before?.[key] === undefined ? del(keys) : put(keys, before[key]));
		}
	}
	if (unverified.length) {
		const keys = unverified.map(key => `'${key}'`).join(", ");
		const action = unverified.every(key => Object.hasOwn(options, key)) ? "options" : "MCP environment values";
		throw new Error(`${settings}: uninstall cannot verify Claude's inherited ${keys} ${unverified.length === 1 ? "setting" : "settings"}; set explicit paotui ${action} for these settings and rerun uninstall`);
	}
	// Remove containers created by the transfer, but keep any unrelated keys.
	const replacement = config.pluginConfigs?.[claudeSkills];
	if (returningToLegacy && !before && current && Object.keys(current).every(key => Object.hasOwn(options, key))) {
		const keys = ["pluginConfigs", claudeSkills];
		changes.push(original.pluginConfigs?.[claudeSkills] || Object.keys(replacement).some(key => key !== "options")
			? del([...keys, "options"]) : del(keys));
	}
	return envChanges;
}

function claudeOptionChanges(changes, serverChanges, preferences, {
	settings, userConfig, user, legacyActive, skillsActive, adoption, history, installed, env, keys, importing, template, original,
}) {
	const inactive = !legacyActive && !skillsActive;
	// Before separating MCP overrides from options, installer-generated
	// values used the ordinary env names. Compare against the undo snapshot.
	const repairing = history && !importing && !hasIsolatedClaudeOptions(installed);
	const priorEnv = repairing && claudeRegistration(readConfig("json", history.before), keys)?.env;
	const installedEnv = repairing && claudeRegistration(readConfig("json", history.after), keys)?.env;
	const override = key => repairing && env?.[key] === installedEnv?.[key] ? priorEnv?.[key] : env?.[key];
	const managed = hasLiveClaudeOptions(installed);
	const legacyOptions = claudeOptionsOf(user, claudeLegacy);
	const skillsOptions = claudeOptionsOf(user, claudeSkills);
	const priorSkills = adoption && claudeOptionsOf(adoption.original, claudeSkills);
	const transferOption = (key, value) => {
		if (!legacyActive || managed || adoption && priorSkills?.[key] !== skillsOptions?.[key]) return;
		const optionPath = claudeOptionPath(claudeSkills, key);
		if (value !== undefined) preferences.push(put(optionPath, value));
		else if (skillsOptions?.[key] !== undefined) preferences.push(del(optionPath));
	};
	if (importing) for (const [key, spec] of Object.entries(original.userConfig ?? {})) {
		if (Object.hasOwn(userConfig, key)) continue;
		changes.push(put(["userConfig", key], spec));
		transferOption(key, legacyOptions?.[key]);
	}
	const dormant = [];
	for (const [key, spec] of Object.entries(userConfig)) {
		const legacy = claudeOption(legacyOptions, key);
		const skills = claudeOption(skillsOptions, key);
		if (inactive && legacy !== undefined && skills !== undefined && legacy !== skills) {
			throw new Error(
				`${settings}: conflicting paotui option '${key}' for ${claudeLegacy} and ${claudeSkills}; align this option for both identities and rerun install`,
			);
		}
		const names = settingEnvNames(key);
		const optionName = claudeOptionEnv(key);
		const old = original.userConfig?.[key];
		const binding = template[names[0]];
		const bound = old && (override(optionName)?.includes(binding) || names.some(name => override(name)?.includes(binding)));
		// The ordinary runtime chooses the canonical name before it considers a
		// legacy alias. Tagging either side would let the alias beat the host.
		const optionEnv = override(optionName);
		const ordinary = optionEnv === "" || optionEnv === undefined && override(names[1]) !== undefined &&
			!names.some(name => override(name)?.startsWith(claudeInheritedTag));
		const configured = legacyActive ? legacy : skills;
		if (!ordinary && !managed && !inactive && original.exists && configured !== undefined && !bound) {
			const literal = names.some(name => {
				const value = override(name);
				return isConfigured(value) && settingSpecs[key][0](value) !== undefined;
			});
			if (!literal) dormant.push(key);
		}
		transferOption(key, legacy);
		// Claude also expands defaults. A reset must stay within the CLI's
		// validation bounds but not replace an inherited or saved setting.
		const numeric = spec.type === "number";
		const fallback = numeric ? claudeResetNumber : claudeSavedOption;
		const boundDefault = bound ? claudeOption({ [key]: old.default }, key) : undefined;
		const inherited = inactive && legacy !== undefined ? legacy
			: skillsActive && managed ? installed.userConfig[key]?.default : boundDefault;
		changes.push(put(["userConfig", key], {
			...spec, default: inherited ?? fallback,
			...(numeric && { min: claudeResetNumber, description: `${spec.description} Use -1 to use the inherited or shared setting.` }),
			...(spec.options ? { options: [claudeSavedOption, ...spec.options] } : {}),
		}));
		if (ordinary) {
			// Record that the alias uses ordinary precedence, even if it is
			// removed later; do not replace either user-authored binding.
			if (optionEnv === undefined) serverChanges.push(put(claudeEnvPath(optionName, keys), ""));
			continue;
		}
		for (const name of names) {
			const value = override(name);
			if (value === undefined || value === template[name]) serverChanges.push(put(claudeEnvPath(name, keys), claudeInheritedBinding(name)));
		}
		serverChanges.push(put(claudeEnvPath(optionName, keys), `${claudeOptionTag}${binding}`));
	}
	if (dormant.length) {
		const id = legacyActive ? claudeLegacy : claudeSkills;
		throw new Error(`${settings}: install would activate unused paotui options ${dormant.map(key => `'${key}'`).join(", ")}; remove these saved options for ${id} and rerun install`);
	}
}

const conflictingRegistration = (file, plugin) => new Error(
	`${file}: direct paotui and ${plugin} use different MCP permission namespaces; remove the unwanted registration and rerun install`,
);
const manifest = ctx => ({ name: "paotui", version: ctx.version, description });
const marketRoot = ctx => path.join(ctx.root, "packages", "codex");
const ompPackage = ctx => path.join(ctx.root, "packages", "omp", "paotui");
const opencodePackage = ctx => path.join(ctx.root, "packages", "opencode", "paotui");

function codexPackage(plan, dir, ctx) {
	plan.text(path.join(dir, ".codex-plugin", "plugin.json"), json({ ...manifest(ctx), skills: "./skills/" }));
	plan.text(path.join(dir, "skills", "paotui", "SKILL.md"), skill(ctx.guidance));
}

function ompPackageFiles(ctx) {
	return [
		["package.json", json({ ...manifest(ctx), private: true, omp: {} })],
		[path.join("skills", "paotui", "SKILL.md"), skill(ctx.guidance)],
		...ompRules.map(rule => {
			const file = `${rule}.md`;
			return [path.join("rules", file), readFileSync(path.join(ctx.source, "installer", "omp-rules", file), "utf8").replaceAll("\r\n", "\n")];
		}),
	];
}

export function sharedPackages(plan, ctx) {
	plan.text(path.join(ctx.root, "rules", "AGENTS.md"), ctx.guidance);
	const market = marketRoot(ctx);
	plan.text(path.join(market, ".agents", "plugins", "marketplace.json"), json({
		name: codexMarket,
		interface: { displayName: "paotui local" },
		plugins: [{ name: "paotui", source: { source: "local", path: "./plugins/paotui" }, policy: { installation: "AVAILABLE", authentication: "ON_INSTALL" }, category: "Productivity" }],
	}));
	codexPackage(plan, path.join(market, "plugins", "paotui"), ctx);
	for (const [file, text] of ctx.ompFiles) plan.text(path.join(ompPackage(ctx), file), text);
	const open = opencodePackage(ctx);
	plan.text(path.join(open, "package.json"), json({
		// Older V1 versions load the package root as a function.
		// Newer V1 and V2 select the server entry.
		...manifest(ctx), private: true, type: "module", main: "./index.js",
		exports: { ".": "./index.js", "./server": "./server.js" },
	}));
	for (const file of ["index.js", "server.js"]) {
		plan.text(path.join(open, file), readFileSync(path.join(ctx.source, "installer", "opencode", file), "utf8"));
	}
}

export function preparePackages(ctx) {
	ctx.ompFiles = ompPackageFiles(ctx);
}

export function writeOmpStore(plan, plugins, ctx) {
	const link = path.relative(plugins, ompPackage(ctx)).replaceAll("\\", "/");
	plan.config(path.join(plugins, "package.json"), "json", [put(["dependencies", "paotui"], `file:${link}`)]);
	for (const [name, text] of ctx.ompFiles) plan.text(path.join(plugins, "node_modules", "paotui", name), text);
}

const legacyOpenCodeServer = server => server?.type === "local" || server?.type === "remote" || typeof server?.enabled === "boolean";

function openCodeServerPath(config) {
	const mcp = config.mcp ?? {};
	const native = Object.hasOwn(mcp, "servers") && !legacyOpenCodeServer(mcp.servers);
	if (native && mcp.servers?.paotui !== undefined) return ["mcp", "servers", "paotui"];
	if (Object.hasOwn(mcp, "paotui")) return ["mcp", "paotui"];
	// A clean config uses the shape understood by both versions. Retain
	// the shape of an existing collection, including a mixed V2 config.
	return native || !Object.values(mcp).some(legacyOpenCodeServer) && config.plugins !== undefined
		? ["mcp", "servers", "paotui"] : ["mcp", "paotui"];
}

const unsupported = exclusive => exclusive ? ["No built-in desktop toolset toggle for this host"] : [];
const toggle = (key, already) => `${already ? "Already disabled" : "Disabled"}: ${key}`;
function requireAvailable(exclusive, disabled, file) {
	if (exclusive && disabled) throw new Error(`${file}: paotui is disabled; rerun install without --exclusive`);
}

export const hostWriters = {
	claude(plan, { dir, file }, ctx, exclusive) {
		const plugin = path.join(dir, "skills", "paotui");
		const manifestPath = claudeManifest(dir);
		const settings = path.join(dir, "settings.json");
		const user = plan.value(settings, "json");
		const direct = plan.value(file, "json").mcpServers?.paotui;
		const currentManifest = plan.value(manifestPath, "json");
		const bundled = currentManifest.mcpServers;
		const inline = claudeServerAt(manifestPath, currentManifest);
		const local = claudeLocalServer(plan, manifestPath);
		const rules = path.join(dir, "rules", "paotui.md");
		if (direct !== undefined) {
			if (inline.server !== undefined || typeof bundled === "string" || Array.isArray(bundled)) {
				throw conflictingRegistration(file, manifestPath);
			}
			if (local.server !== undefined) throw conflictingRegistration(file, local.file);
			const enabled = Object.entries(user.enabledPlugins ?? {}).find(([key, value]) =>
				value === true && key.startsWith("paotui@") && key !== claudeSkills);
			if (enabled) throw conflictingRegistration(file, `${enabled[0]} in ${settings}`);
			const dialect = checkClaudeAdoption(direct, ctx, file);
			if (dialect !== "shared") ctx.collectSettings?.(dialect === "legacy" ? { ...direct.env, PAOTUI_DATA_DIR: undefined } : direct?.env, file);
			plan.config(file, "json", claudeStdio(direct ?? {}, ctx));
			plan.text(rules, ctx.guidance);
			plan.text(path.join(plugin, "SKILL.md"), skill(ctx.guidance));
			return unsupported(exclusive);
		}

		const prior = plan.history.get(manifestPath);
		const relocating = claudeGeneratedDuplicate(inline, local, prior, "install");
		const location = local.server === undefined ? inline : local;
		const { file: serverFile, keys, server: existing } = location;
		const serverHistory = plan.history.get(serverFile);
		const later = rebaseClaudeEnv(plan, relocating ? inline : location);

		const adoption = claudeLegacyAdoption(plan, settings);
		const preferences = claudePluginChanges(plan, settings, manifestPath, user.enabledPlugins, adoption);
		const { icon, userConfig, mcpServers, ...claude } = JSON.parse(readFileSync(path.join(ctx.source, ".claude-plugin", "plugin.json"), "utf8"));
		const legacyPreference = user.enabledPlugins?.[claudeLegacy];
		const skillsPreference = user.enabledPlugins?.[claudeSkills];
		const legacyAdopted = legacyPreference !== undefined || adoption;
		// A completed legacy transfer already selected the option source,
		// even if Claude now reports the replacement as active or disabled.
		const legacyActive = legacyPreference === true || adoption?.original.enabledPlugins[claudeLegacy] === true;
		const skillsActive = !legacyActive && legacyPreference === undefined &&
			(skillsPreference === true || skillsPreference === undefined && existing !== undefined);
		const installed = prior && readConfig("json", prior.after);
		const both = bothClaudeDisabled(adoption) || legacyPreference === false && skillsPreference === false;
		const importing = !hasIsolatedClaudeOptions(installed) && !both &&
			(adoption || typeof legacyPreference === "boolean" && skillsPreference === undefined);
		const data = path.join(dir, "plugins", "data");
		const marketplaceData = path.join(data, "paotui-paotui");
		if (relocating && importing) throw claudeRelocationRefusal(inline, local, "install");
		const imported = importing ? claudeMarketplacePlugin(plan, dir, marketplaceData) : undefined;
		const originalServer = importing ? imported?.server : existing;
		const dialect = relocating ? "shared" : checkClaudeAdoption(originalServer, ctx, importing ? settings : serverFile, imported?.root ?? plugin);
		const registration = originalServer ?? {};
		if (importing && later.length) {
			const env = { ...registration.env };
			for (const [, name, value] of later) {
				if (value === undefined) delete env[name];
				else env[name] = value;
			}
			registration.env = env;
		}
		const manifestChanges = Object.entries(claude).map(([key, value]) => put([key], value));
		const separate = serverFile !== manifestPath;
		const serverChanges = separate ? [] : manifestChanges;
		if (relocating) {
			const original = readConfig("json", prior.before);
			manifestChanges.push(del(Object.keys(bundled).length === 1 && original.mcpServers === undefined
				? ["mcpServers"] : paotuiServer));
		}
		if (importing) serverChanges.push(put(keys, registration));
		serverChanges.push(...claudeStdio(registration, ctx, keys));
		claudeOptionChanges(manifestChanges, serverChanges, preferences, {
			settings, userConfig, user, legacyActive, skillsActive, adoption, history: serverHistory, installed,
			env: registration.env, keys, importing, template: mcpServers.paotui.env,
			original: { exists: originalServer !== undefined, userConfig: importing ? imported?.userConfig : currentManifest.userConfig },
		});
		if (!legacyActive && !existing) ctx.collectSettings?.(undefined, file);
		if (dialect !== "shared" && (legacyActive || !skillsActive && (legacyAdopted || !existing && skillsPreference === undefined))) {
			ctx.collectSettings?.({ CLAUDE_PLUGIN_DATA: marketplaceData, ...(importing ? registration.env : undefined),
				...(dialect === "legacy" && { PAOTUI_DATA_DIR: undefined }) }, settings);
		}
		if (dialect !== "shared" && !legacyActive && (existing || skillsPreference !== undefined || user.pluginConfigs?.[claudeSkills])) {
			ctx.collectSettings?.({ CLAUDE_PLUGIN_DATA: path.join(data, "paotui-skills-dir"), ...existing?.env,
				...(dialect === "legacy" && { PAOTUI_DATA_DIR: undefined }) }, settings);
		}
		plan.config(manifestPath, "json", manifestChanges);
		if (separate) plan.config(serverFile, "json", serverChanges);
		if (relocating) {
			const source = { ...inline, userConfig: currentManifest.userConfig, root: plugin, data: path.join(data, "paotui-skills-dir") };
			const configured = plan.value(manifestPath, "json");
			const options = claudeOptionsOf(user, claudeSkills);
			const transfer = claudeTransfer({ options, source, sharedSettings: path.join(ctx.root, "data", "settings.json") });
			const target = { ...local, userConfig: configured.userConfig, root: source.root, data: source.data };
			checkClaudeRelocation(inline, target, { transfer, options, later, active: skillsActive || legacyActive, command: "install" });
			// Equal runtime values do not authorise edits to an untracked file.
			const entry = plan.file(serverFile);
			if (entry.after !== entry.before.text) throw claudeRelocationRefusal(inline, local, "install");
		}
		plan.text(path.join(plugin, "skills", "paotui", "SKILL.md"), skill(ctx.guidance));
		plan.text(rules, ctx.guidance);
		// Keep the original legacy identity in the undo snapshot; return
		// live preferences and option edits to it only on uninstall.
		if (preferences.length || !legacyAdopted && plan.history.has(settings)) {
			plan.config(settings, "json", preferences, legacyAdopted ? undefined : claudePreferences);
		}
		return unsupported(exclusive);
	},

	agy(plan, { dir, file, data }, ctx, exclusive) {
		const plugin = path.join(dir, "plugins", "paotui");
		const mcp = path.join(plugin, "mcp_config.json");
		const direct = plan.value(file, "json").mcpServers?.paotui;
		const bundled = plan.value(mcp, "json").mcpServers?.paotui;
		if (direct !== undefined && bundled !== undefined) throw conflictingRegistration(file, mcp);
		const existing = direct ?? bundled ?? {};
		const changes = [
			...stdioFields(paotuiServer, ctx),
			...dropFields(paotuiServer, existing, "type", "serverUrl", "url", "httpUrl", "headers", "authProviderType", "oauth"),
		];
		ctx.collectSettings?.(direct?.env, file);
		if (direct === undefined) ctx.collectSettings?.({ PLUGIN_DATA: data, ...bundled?.env }, mcp);
		plan.config(direct === undefined ? mcp : file, "json", changes, [[...paotuiServer, "disabled"]]);
		const { logo, disabled, ...agy } = JSON.parse(readFileSync(path.join(ctx.source, "plugin.json"), "utf8"));
		plan.config(path.join(plugin, "plugin.json"), "json", Object.entries(agy).map(([key, value]) => put([key], value)));
		plan.text(path.join(plugin, "rules", "AGENTS.md"), ctx.guidance);
		return unsupported(exclusive);
	},

	codex(plan, { dir, file }, ctx, exclusive) {
		// Codex loads plugin skills from its local marketplace cache. Its MCP list
		// reads the user config, so keep the server there (not duplicated in the plugin).
		codexPackage(plan, path.join(dir, "plugins", "cache", codexMarket, "paotui", ctx.version), ctx);
		const config = plan.value(file, "toml");
		const server = ["mcp_servers", "paotui"];
		const existing = config.mcp_servers?.paotui ?? {};
		requireAvailable(exclusive, existing.enabled === false, file);
		ctx.collectSettings?.(existing.env, file);
		const changes = [
			...stdioFields(server, ctx),
			put(["marketplaces", codexMarket, "source_type"], "local"), put(["marketplaces", codexMarket, "source"], marketRoot(ctx)),
		];
		changes.push(...dropFields(server, existing, "url", "bearer_token_env_var", "http_headers", "env_http_headers"));
		const pluginEnabled = ["plugins", codexPlugin, "enabled"];
		if (config.plugins?.[codexPlugin]?.enabled === undefined && !plan.history.has(file)) changes.push(put(pluginEnabled, true));
		if (exclusive) for (const plugin of codexComputer) changes.push(put(["plugins", plugin, "enabled"], false));
		plan.config(file, "toml", changes, [[...server, "enabled"], pluginEnabled]);
		return exclusive ? codexComputer.map(id => toggle(id, config.plugins?.[id]?.enabled === false)) : [];
	},

	omp(plan, { dir, file }, ctx, exclusive) {
		const server = paotuiServer;
		const mcp = plan.value(file, "json");
		const existing = mcp.mcpServers?.paotui ?? {};
		requireAvailable(exclusive, existing.enabled === false || mcp.disabledServers?.includes("paotui"), file);
		ctx.collectSettings?.(existing.env, file);
		const changes = [
			put([...server, "type"], "stdio"), ...stdioFields(server, ctx),
			...dropFields(server, existing, "url", "headers", "auth", "oauth"),
		];
		plan.config(file, "json", changes, [[...server, "enabled"]]);
		if (!exclusive) return [];
		const yaml = firstFile(path.join(dir, "config.yml"), path.join(dir, "config.yaml"));
		const settings = path.join(dir, "settings.json");
		const fileFormat = !existsSync(yaml) && existsSync(settings) ? "json" : "yaml";
		const configFile = fileFormat === "yaml" ? yaml : settings;
		const config = plan.value(configFile, fileFormat);
		plan.config(configFile, fileFormat, [put(["computer", "enabled"], false)]);
		return [toggle("computer.enabled", config.computer?.enabled === false)];
	},

	opencode(plan, { file }, ctx, exclusive) {
		const config = plan.value(file, "json");
		const server = openCodeServerPath(config);
		const existing = server.reduce((value, key) => value?.[key], config) ?? {};
		const legacy = server.length === 2;
		requireAvailable(exclusive, existing.enabled === false || existing.disabled === true, file);
		const plugins = config.plugins !== undefined || config.plugin === undefined && !legacy ? "plugins" : "plugin";
		ctx.collectSettings?.(existing.environment, file);
		const changes = [
			put([...server, "type"], "local"),
			put([...server, "command"], [ctx.node, ctx.launcher]),
			...dropFields(server, existing, "url", "headers", "oauth"),
			add([plugins], pathToFileURL(opencodePackage(ctx)).href),
		];
		plan.config(file, "json", changes, [[...server, "enabled"], [...server, "disabled"]]);
		return unsupported(exclusive);
	},

	hermes(plan, { dir, file }, ctx, exclusive) {
		const plugin = path.join(dir, "plugins", "paotui");
		plan.text(path.join(plugin, "plugin.yaml"), `name: paotui\nversion: ${JSON.stringify(ctx.version)}\ndescription: ${JSON.stringify(description)}\n`);
		plan.text(path.join(plugin, "__init__.py"), readFileSync(path.join(ctx.source, "installer", "hermes.py"), "utf8"));
		plan.text(path.join(plugin, "skills", "paotui", "SKILL.md"), skill(ctx.guidance));
		const config = plan.value(file, "yaml");
		const server = ["mcp_servers", "paotui"];
		const existing = config.mcp_servers?.paotui ?? {};
		requireAvailable(exclusive, existing.enabled === false, file);
		ctx.collectSettings?.(existing.env, file);
		const changes = stdioFields(server, ctx);
		if (!config.plugins?.disabled?.includes("paotui") && !plan.history.has(file)) changes.push(add(["plugins", "enabled"], "paotui"));
		// Hermes dispatches URL before command. Do not silently leave the old remote server active.
		if (Object.hasOwn(existing, "url")) changes.push(del([...server, "url"]));
		if (exclusive) changes.push(add(["agent", "disabled_toolsets"], "computer_use"));
		plan.config(file, "yaml", changes, [[...server, "enabled"]]);
		const disabled = config.agent?.disabled_toolsets;
		return exclusive ? [toggle("computer_use (all platforms)", (Array.isArray(disabled) ? disabled : String(disabled ?? "").split(",").map(item => item.trim())).includes("computer_use"))] : [];
	},
};
