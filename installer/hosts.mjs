import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isConfigured, settingSpecs } from "../server/settings.mjs";
import { editConfig, readConfig } from "./config-text.mjs";
import { json, physicalPath, readText } from "./files.mjs";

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
const claudeStdio = (existing, ctx) => [
	...stdioFields(paotuiServer, ctx),
	...(Object.hasOwn(existing, "type") ? [put([...paotuiServer, "type"], "stdio")] : []),
	...dropFields(paotuiServer, existing, "url", "headers", "headersHelper", "oauth"),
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

function claudeLegacyAdoption(plan, settings) {
	const history = plan.history.get(settings);
	if (!history) return;
	const transferred = config => typeof config.enabledPlugins?.[claudeLegacy] === "boolean" &&
		config.enabledPlugins[claudeSkills] === undefined;
	let original = readConfig("json", history.before);
	if (!transferred(original) && history.backup) {
		// Earlier versions rebased both flags into the same undo snapshot.
		original = readConfig("json", readText(history.backup));
	}
	if (transferred(original)) return { history, original };
}

function claudeRetiredLegacy(history, legacy) {
	return legacy === false && history &&
		claudeEnabled(history.before)?.[claudeLegacy] === true &&
		claudeEnabled(history.after)?.[claudeLegacy] === false;
}

function checkClaudePreferences(settings, legacy, skills, command) {
	if (typeof legacy === "boolean" && typeof skills === "boolean" && (legacy || skills)) {
		throw new Error(
			`${settings}: ${claudeLegacy} and ${claudeSkills} have conflicting preferences for the same plugin name; remove the unwanted preference and rerun ${command}`,
		);
	}
}

export function restoreClaudePreferences(plan, { dir }) {
	const settings = path.join(dir, "settings.json");
	const adoption = claudeLegacyAdoption(plan, settings);
	if (!adoption) return;
	const { history } = adoption;
	const config = plan.value(settings, "json");
	const live = config.enabledPlugins;
	const legacy = live?.[claudeLegacy];
	const skills = live?.[claudeSkills];
	const retired = claudeRetiredLegacy(history, legacy);
	if (!retired) checkClaudePreferences(settings, legacy, skills, "uninstall");
	// Skills-directory plugins are enabled by default when present. A legacy
	// key blocks that default unless it is the installer's old retirement flag.
	const enabled = !retired && typeof legacy === "boolean" ? legacy
		: skills !== false && plan.value(claudeManifest(dir), "json").mcpServers?.paotui !== undefined;
	const entry = plan.file(settings);
	const original = claudeEnabled(history.before);
	if (entry.before.text === history.after && original?.[claudeLegacy] === enabled && original[claudeSkills] === undefined) return;
	const changes = [put(claudePreferences[0], enabled), del(claudePreferences[1])];
	const installedManifest = plan.history.get(claudeManifest(dir));
	const manifest = installedManifest && readConfig("json", installedManifest.after);
	if (hasLiveClaudeOptions(manifest)) {
		restoreClaudeOptions(changes, adoption.original, readConfig("json", history.after), config, manifest.userConfig);
	}
	plan.config(settings, "json", changes);
	// Undo only the managed preferences and options, not unrelated live text.
	plan.history.set(settings, { ...history, before: entry.after, after: entry.before.text });
}

function claudePluginChanges(plan, settings, manifest, plugins) {
	const legacy = plugins?.[claudeLegacy];
	const skills = plugins?.[claudeSkills];
	const previous = plan.history.get(settings);
	// An explicit legacy key reserves the plugin name in Claude, even when
	// false. Clear it only when the installer owns it or transfers its access.
	if (typeof skills === "boolean" && claudeRetiredLegacy(previous, legacy)) {
		const after = editConfig("json", previous.after, [put(claudePreferences[1], skills)]);
		plan.history.set(settings, { ...previous, after });
		return [del(claudePreferences[0])];
	}
	checkClaudePreferences(settings, legacy, skills, "install");
	if (skills !== undefined || previous || plan.history.has(manifest)) return [];
	if (legacy === true) return [del(claudePreferences[0]), put(claudePreferences[1], true)];
	if (legacy === false) return [put(claudePreferences[1], false)];
	return plan.file(manifest).before.text === null ? [put(claudePreferences[1], true)] : [];
}

function claudeOption(options, key) {
	const raw = options?.[key];
	const value = typeof raw === "number" ? String(raw) : raw;
	if (isConfigured(value)) return settingSpecs[key]?.[0](value);
}

function restoreClaudeOptions(changes, original, installed, live, userConfig) {
	const before = claudeOptionsOf(original, claudeSkills);
	const after = claudeOptionsOf(installed, claudeSkills);
	const current = claudeOptionsOf(live, claudeSkills);
	for (const key of Object.keys(userConfig)) {
		const value = current?.[key];
		if (value !== after?.[key]) {
			const option = claudeOption(current, key);
			const keys = claudeOptionPath(claudeLegacy, key);
			changes.push(option === undefined ? del(keys) : put(keys, option));
		}
		if (value !== before?.[key]) {
			const keys = claudeOptionPath(claudeSkills, key);
			changes.push(before?.[key] === undefined ? del(keys) : put(keys, before[key]));
		}
	}
	// Remove containers created by the transfer, but keep any unrelated keys.
	const replacement = live.pluginConfigs?.[claudeSkills];
	if (!before && current && Object.keys(current).every(key => Object.hasOwn(userConfig, key))) {
		const keys = ["pluginConfigs", claudeSkills];
		changes.push(original.pluginConfigs?.[claudeSkills] || Object.keys(replacement).some(key => key !== "options")
			? del([...keys, "options"]) : del(keys));
	}
}

function claudeOptionChanges(changes, preferences, { settings, userConfig, user, legacyActive, skillsActive, adoption, history, existing, template }) {
	const inactive = !legacyActive && !skillsActive;
	const originalEnv = history && readConfig("json", history.before).mcpServers?.paotui?.env;
	const installed = history && readConfig("json", history.after);
	const installedEnv = installed?.mcpServers?.paotui?.env;
	const managed = hasLiveClaudeOptions(installed);
	const legacyOptions = claudeOptionsOf(user, claudeLegacy);
	const skillsOptions = claudeOptionsOf(user, claudeSkills);
	const priorSkills = adoption && claudeOptionsOf(adoption.original, claudeSkills);
	for (const [key, spec] of Object.entries(userConfig)) {
		const legacy = claudeOption(legacyOptions, key);
		const skills = claudeOption(skillsOptions, key);
		if (inactive && legacy !== undefined && skills !== undefined && legacy !== skills) {
			throw new Error(
				`${settings}: conflicting paotui option '${key}' for ${claudeLegacy} and ${claudeSkills}; align this option for both identities and rerun install`,
			);
		}
		if (legacyActive && !managed && (!adoption || priorSkills?.[key] === skillsOptions?.[key])) {
			const keys = claudeOptionPath(claudeSkills, key);
			if (legacy !== undefined) preferences.push(put(keys, legacy));
			else if (skillsOptions?.[key] !== undefined) preferences.push(del(keys));
		}
		// Claude expands schema defaults too. An unset option must defer to
		// the shared settings file rather than mask it with a built-in default.
		const fallback = spec.type === "number" ? -1 : claudeSavedOption;
		const inherited = inactive ? legacy : skillsActive && managed ? installed.userConfig[key]?.default : undefined;
		changes.push(put(["userConfig", key], {
			...spec, default: inherited ?? fallback,
			...(spec.options ? { options: [claudeSavedOption, ...spec.options] } : {}),
		}));
		const name = `PAOTUI_${key.toUpperCase()}`;
		const oldName = `COMPUTER_${key.toUpperCase()}`;
		const env = existing?.env;
		// Older installers froze options as literals. Use the original MCP
		// environment to distinguish those literals from genuine overrides.
		const override = key => history && env?.[key] === installedEnv?.[key] ? originalEnv?.[key] : env?.[key];
		const configured = override(name);
		const keys = [...paotuiServer, "env", name];
		if (configured !== undefined && configured !== template[name]) continue;
		if (configured === undefined && override(oldName) !== undefined) {
			if (env?.[name] !== undefined) changes.push(del(keys));
		} else {
			changes.push(put(keys, template[name]));
		}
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
		const bundled = plan.value(manifestPath, "json").mcpServers;
		const existing = bundled?.paotui;
		const rules = path.join(dir, "rules", "paotui.md");
		if (direct !== undefined) {
			const mcp = path.join(plugin, ".mcp.json");
			const separate = plan.value(mcp, "json");
			if (existing !== undefined || typeof bundled === "string" || Array.isArray(bundled)) {
				throw conflictingRegistration(file, manifestPath);
			}
			if ((separate.mcpServers ?? separate).paotui !== undefined) throw conflictingRegistration(file, mcp);
			const enabled = Object.entries(user.enabledPlugins ?? {}).find(([key, value]) =>
				value === true && key.startsWith("paotui@") && key !== claudeSkills);
			if (enabled) throw conflictingRegistration(file, `${enabled[0]} in ${settings}`);
			ctx.collectSettings?.(direct?.env, file);
			plan.config(file, "json", claudeStdio(direct ?? {}, ctx));
			plan.text(rules, ctx.guidance);
			plan.text(path.join(plugin, "SKILL.md"), skill(ctx.guidance));
			return unsupported(exclusive);
		}

		const preferences = claudePluginChanges(plan, settings, manifestPath, user.enabledPlugins);
		const { icon, userConfig, mcpServers, ...claude } = JSON.parse(readFileSync(path.join(ctx.source, ".claude-plugin", "plugin.json"), "utf8"));
		const legacyPreference = user.enabledPlugins?.[claudeLegacy];
		const skillsPreference = user.enabledPlugins?.[claudeSkills];
		const adoption = claudeLegacyAdoption(plan, settings);
		const legacyAdopted = legacyPreference !== undefined || adoption;
		// A completed legacy transfer already selected the option source,
		// even if Claude now reports the replacement as active or disabled.
		const legacyActive = legacyPreference === true || adoption?.original.enabledPlugins[claudeLegacy] === true;
		const skillsActive = !legacyActive && legacyPreference === undefined &&
			(skillsPreference === true || skillsPreference === undefined && existing !== undefined);
		const manifestChanges = [
			...Object.entries(claude).map(([key, value]) => put([key], value)),
			...claudeStdio(existing ?? {}, ctx),
		];
		claudeOptionChanges(manifestChanges, preferences, {
			settings, userConfig, user, legacyActive, skillsActive, adoption,
			history: plan.history.get(manifestPath), existing, template: mcpServers.paotui.env,
		});
		if (!legacyActive && !existing) ctx.collectSettings?.(undefined, file);
		const data = path.join(dir, "plugins", "data");
		if (legacyActive || !skillsActive && (legacyAdopted || !existing && skillsPreference === undefined)) {
			ctx.collectSettings?.({ CLAUDE_PLUGIN_DATA: path.join(data, "paotui-paotui") }, settings);
		}
		if (!legacyActive && (existing || skillsPreference !== undefined || user.pluginConfigs?.[claudeSkills])) {
			ctx.collectSettings?.({ CLAUDE_PLUGIN_DATA: path.join(data, "paotui-skills-dir"), ...existing?.env }, settings);
		}
		plan.config(manifestPath, "json", manifestChanges);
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
