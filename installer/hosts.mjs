import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { json } from "./files.mjs";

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
const remove = (keys, value) => [keys, value, "remove"];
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
	const opencodeFile = env.OPENCODE_CONFIG ? path.resolve(env.OPENCODE_CONFIG) : firstFile(path.join(opencode, "opencode.jsonc"), path.join(opencode, "opencode.json"));
	const local = env.LOCALAPPDATA || path.join(home, "AppData", "Local");
	const hermesDefault = path.join(local, `hermes${env.HERMES_DATA_DIR_SUFFIX ?? ""}`);
	const hermes = path.resolve(env.HERMES_HOME || hermesDefault);
	return {
		claude: { dir: claude, anchor: claude, file: path.join(env.CLAUDE_CONFIG_DIR ? claude : home, ".claude.json") },
		agy: { dir: agy, anchor: agy, file: path.join(agy, "mcp_config.json") },
		codex: { dir: codex, anchor: codex, file: path.join(codex, "config.toml") },
		omp: { dir: omp, anchor: omp, file: path.join(omp, "mcp.json"), plugins: path.join(ompProfile, "plugins") },
		opencode: { dir: opencode, anchor: env.OPENCODE_CONFIG ? opencodeFile : opencode, file: opencodeFile },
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
		...manifest(ctx), private: true, type: "module", exports: "./index.js",
	}));
	plan.text(path.join(open, "index.js"), readFileSync(path.join(ctx.source, "installer", "opencode.js"), "utf8"));
}

export function preparePackages(ctx) {
	ctx.ompFiles = ompPackageFiles(ctx);
}

const unsupported = exclusive => exclusive ? ["No built-in desktop toolset toggle for this host"] : [];
const toggle = (key, already) => `${already ? "Already disabled" : "Disabled"}: ${key}`;

export const hostWriters = {
	claude(plan, { dir, file }, ctx, exclusive) {
		const plugin = path.join(dir, "skills", "paotui");
		const original = JSON.parse(readFileSync(path.join(ctx.source, ".claude-plugin", "plugin.json"), "utf8"));
		const { icon, ...claude } = original;
		claude.mcpServers.paotui = { ...claude.mcpServers.paotui, ...stdio(ctx) };
		plan.text(path.join(plugin, ".claude-plugin", "plugin.json"), json(claude));
		plan.text(path.join(plugin, "skills", "paotui", "SKILL.md"), skill(ctx.guidance));
		plan.text(path.join(dir, "rules", "paotui.md"), ctx.guidance);
		const settings = path.join(dir, "settings.json");
		const enabled = plan.value(settings, "json").enabledPlugins;
		const changes = [put(["enabledPlugins", "paotui@skills-dir"], true)];
		if (enabled?.["paotui@paotui"] === true) changes.push(put(["enabledPlugins", "paotui@paotui"], false));
		plan.config(settings, "json", changes);
		if (Object.hasOwn(plan.value(file, "json").mcpServers ?? {}, "paotui")) plan.config(file, "json", [del(["mcpServers", "paotui"])]);
		return unsupported(exclusive);
	},

	agy(plan, { dir, file }, ctx, exclusive) {
		const plugin = path.join(dir, "plugins", "paotui");
		const original = JSON.parse(readFileSync(path.join(ctx.source, "plugin.json"), "utf8"));
		const { logo, disabled, ...agy } = original;
		plan.text(path.join(plugin, "plugin.json"), json(agy));
		plan.config(path.join(plugin, "mcp_config.json"), "json", [put(["mcpServers", "paotui"], stdio(ctx))]);
		plan.text(path.join(plugin, "rules", "AGENTS.md"), ctx.guidance);
		if (Object.hasOwn(plan.value(file, "json").mcpServers ?? {}, "paotui")) plan.config(file, "json", [del(["mcpServers", "paotui"])]);
		return unsupported(exclusive);
	},

	codex(plan, { dir, file }, ctx, exclusive) {
		// Codex loads plugin skills from its local marketplace cache. Its MCP list
		// reads the user config, so keep the server there (not duplicated in the plugin).
		codexPackage(plan, path.join(dir, "plugins", "cache", codexMarket, "paotui", ctx.version), ctx);
		const config = plan.value(file, "toml");
		const server = ["mcp_servers", "paotui"];
		const changes = [
			put([...server, "command"], ctx.node), put([...server, "args"], [ctx.launcher]), put([...server, "enabled"], true),
			put(["marketplaces", codexMarket, "source_type"], "local"), put(["marketplaces", codexMarket, "source"], marketRoot(ctx)),
			put(["plugins", codexPlugin, "enabled"], true),
		];
		for (const key of ["url", "bearer_token_env_var", "http_headers", "env_http_headers"]) {
			if (Object.hasOwn(config.mcp_servers?.paotui ?? {}, key)) changes.push(del([...server, key]));
		}
		if (exclusive) for (const plugin of codexComputer) changes.push(put(["plugins", plugin, "enabled"], false));
		plan.config(file, "toml", changes);
		return exclusive ? codexComputer.map(id => toggle(id, config.plugins?.[id]?.enabled === false)) : [];
	},

	omp(plan, { dir, file, plugins }, ctx, exclusive) {
		const server = ["mcpServers", "paotui"];
		plan.config(file, "json", [put(server, { type: "stdio", ...stdio(ctx) }), remove(["disabledServers"], "paotui")]);
		const link = path.relative(plugins, ompPackage(ctx)).replaceAll("\\", "/");
		plan.config(path.join(plugins, "package.json"), "json", [put(["dependencies", "paotui"], `file:${link}`)]);
		for (const [name, text] of ctx.ompFiles) plan.text(path.join(plugins, "node_modules", "paotui", name), text);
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
		if (config.plugin || config.mcp && Object.values(config.mcp).some(server => server?.type === "local" || server?.type === "remote")) {
			throw new Error(`${file}: migrate this OpenCode 1.x config to OpenCode 2.x before installing`);
		}
		plan.config(file, "json", [
			put(["mcp", "servers", "paotui"], { type: "local", command: [ctx.node, ctx.launcher] }),
			add(["plugins"], pathToFileURL(opencodePackage(ctx)).href),
		]);
		return unsupported(exclusive);
	},

	hermes(plan, { dir, file }, ctx, exclusive) {
		const plugin = path.join(dir, "plugins", "paotui");
		plan.text(path.join(plugin, "plugin.yaml"), `name: paotui\nversion: ${JSON.stringify(ctx.version)}\ndescription: ${JSON.stringify(description)}\n`);
		plan.text(path.join(plugin, "__init__.py"), readFileSync(path.join(ctx.source, "installer", "hermes.py"), "utf8"));
		plan.text(path.join(plugin, "skills", "paotui", "SKILL.md"), skill(ctx.guidance));
		const config = plan.value(file, "yaml");
		const server = ["mcp_servers", "paotui"];
		const changes = [
			put([...server, "command"], ctx.node), put([...server, "args"], [ctx.launcher]), put([...server, "enabled"], true),
			add(["plugins", "enabled"], "paotui"), remove(["plugins", "disabled"], "paotui"),
		];
		// Hermes dispatches URL before command. Do not silently leave the old remote server active.
		if (Object.hasOwn(config.mcp_servers?.paotui ?? {}, "url")) changes.push(del([...server, "url"]));
		if (exclusive) changes.push(add(["agent", "disabled_toolsets"], "computer_use"));
		plan.config(file, "yaml", changes);
		const disabled = config.agent?.disabled_toolsets;
		return exclusive ? [toggle("computer_use (all platforms)", (Array.isArray(disabled) ? disabled : String(disabled ?? "").split(",").map(item => item.trim())).includes("computer_use"))] : [];
	},
};
