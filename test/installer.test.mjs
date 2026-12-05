import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const checkout = path.resolve(process.env.PAOTUI_TEST_BUNDLE || fileURLToPath(new URL("../", import.meta.url)));
const { editConfig, readConfig } = await import(pathToFileURL(path.join(checkout, "installer/config-text.mjs")));
const { configRoots } = await import(pathToFileURL(path.join(checkout, "installer/hosts.mjs")));
const { run } = await import(pathToFileURL(path.join(checkout, "installer/install.mjs")));
const read = file => readFileSync(file, "utf8");
const write = (file, text) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};
const parse = (file, format = "json") => {
	const value = readConfig(format, read(file));
	return format === "json" ? JSON.parse(JSON.stringify(value)) : value;
};
const win = text => text.replaceAll("\n", "\r\n");

function scratch(t) {
	const temp = mkdtempSync(path.join(os.tmpdir(), "paotui installer "));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const home = path.join(temp, "Scratch Home");
	const env = {
		HOME: home, USERPROFILE: home,
		APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"),
		GEMINI_CLI_HOME: home, AGY_CONFIG_DIR: path.join(home, ".gemini", "config"),
		CLAUDE_CONFIG_DIR: path.join(home, ".claude"), CODEX_HOME: path.join(home, ".codex"),
		PI_CONFIG_DIR: ".omp", PI_CODING_AGENT_DIR: path.join(home, ".omp", "agent"),
		XDG_CONFIG_HOME: path.join(home, ".config"), XDG_DATA_HOME: path.join(home, "Share"), XDG_CACHE_HOME: path.join(home, "Cache"),
		OPENCODE_CONFIG_DIR: path.join(home, ".config", "opencode"), HERMES_HOME: path.join(home, "Hermes"),
		TEMP: temp, TMP: temp, PATH: path.join(temp, "bin"), PATHEXT: ".EXE;.CMD",
		npm_config_offline: "true",
	};
	const root = path.join(env.LOCALAPPDATA, "paotui");
	const launcher = path.join(root, "launch.mjs");
	const configs = configRoots(env, home);
	const invoke = (args, source) => {
		const output = [];
		run(args, { env, source, log: line => output.push(line) });
		return output;
	};
	return { temp, env, root, launcher, configs, invoke };
}

function fixtureConfigs(configs) {
	const { claude, agy, codex, omp, opencode, hermes } = configs;
	return new Map([
		[path.join(claude.dir, "settings.json"), '{"enabledPlugins":{"paotui@paotui":true,"review@local":true}}\n'],
		[claude.file, '{"mcpServers":{"review":{"command":"keep"}}}\n'],
		[agy.file, '{"mcpServers":{"review":{"command":"keep"}}}\n'],
		[path.join(agy.dir, "plugins", "paotui", "plugin.json"), '{"name":"paotui","version":"0.1.0","disabled":true}\n'],
		[codex.file, win('# Codex fixture\nmodel = "old-model" # preserve this line\n\n[mcp_servers.paotui]\nurl = "http://127.0.0.1:9" # old endpoint\n\n[plugins."computer-use@openai-bundled"]\nenabled = true # keep toggle comment\n\n[plugins."unified-computer-use@openai-bundled"]\nenabled = false\n')],
		[omp.file, '{"mcpServers":{"paotui":{"type":"http","url":"http://127.0.0.1:9","headers":{"X-Fixture":"old-remote"},"timeout":44000}},"disabledServers":["keep"]}\n'],
		[path.join(omp.dir, "config.yml"), win('# OMP settings\ncomputer:\n    enabled: true  # preserve toggle indent\n    maxWidth: 1200\n')],
		[opencode.file, '{\n\t// Keep OpenCode comments and tabs.\n\t"model":"old-model",\n\t"mcp": {"servers": {"paotui":{"type":"remote","url":"http://127.0.0.1:9","oauth":false,"timeout":{"catalog":45000}}}},\n}\n'],
		[hermes.file, win('# Hermes settings\nagent:\n  disabled_toolsets: ["image_gen"] # keep flow style\nplugins:\n  enabled: ["other"]\n  disabled: ["paotui", "later"]\nmcp_servers:\n  paotui:\n    url: "http://127.0.0.1:9" # old endpoint\n')],
	]);
}

function serverCommands(configs) {
	const { claude, agy, codex, omp, opencode, hermes } = configs;
	const claudeServer = parse(path.join(claude.dir, "skills", "paotui", ".claude-plugin", "plugin.json")).mcpServers.paotui;
	const agyServer = parse(path.join(agy.dir, "plugins", "paotui", "mcp_config.json")).mcpServers.paotui;
	const open = parse(opencode.file).mcp.servers.paotui.command;
	return [claudeServer, agyServer, parse(codex.file, "toml").mcp_servers.paotui, parse(omp.file).mcpServers.paotui,
		{ command: open[0], args: open.slice(1) }, parse(hermes.file, "yaml").mcp_servers.paotui].map(server => [server.command, ...server.args]);
}

const initialise = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "installer-test", version: "1" } } };

function probeServer(command, args, env, ...requests) {
	const child = spawnSync(command, args, {
		env: { ...env, SystemRoot: process.env.SystemRoot, CLAUDE_PLUGIN_DATA: path.join(env.HOME, "host data") },
		input: [initialise, ...requests].map(JSON.stringify).join("\n") + "\n",
		encoding: "utf8", timeout: 10000, windowsHide: true,
	});
	assert.ifError(child.error);
	assert.equal(child.status, 0, child.stderr);
	return child.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
}

function probeVersion(launcher, env) {
	return probeServer(process.execPath, [launcher], env)[0].result.serverInfo.version;
}

function probeClaudeSettings(manifest, settings, env, mcpFile) {
	const plugin = parse(manifest);
	const { userConfig } = plugin;
	const registrations = mcpFile ? parse(mcpFile) : plugin;
	const server = (registrations.mcpServers ?? registrations).paotui;
	const options = parse(settings).pluginConfigs?.["paotui@skills-dir"]?.options;
	const resolved = Object.fromEntries(Object.entries(server.env ?? {}).map(([name, value]) => [
		name, value.replace(/\$\{user_config\.([^}]+)\}|\$\{(\w+)(?::-([^}]*))?\}/g,
			(placeholder, key, inherited, fallback) => key ? String(options?.[key] ?? userConfig?.[key]?.default ?? placeholder) : env[inherited] || fallback || placeholder),
	]));
	const replies = probeServer(server.command, server.args, { ...env, ...resolved },
		{ jsonrpc: "2.0", method: "notifications/initialized" },
		{ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "capabilities", arguments: {} } });
	return JSON.parse(replies.find(reply => reply.id === 2).result.content[0].text).settings;
}

function registerClaudeMarketplace(dir, manifest) {
	const registry = path.join(dir, "plugins", "installed_plugins.json");
	const cache = path.join(dir, "plugins", "cache", "paotui", "paotui", "0.11.1");
	const file = path.join(cache, ".claude-plugin", "plugin.json");
	write(file, manifest);
	write(registry, JSON.stringify({ version: 2, plugins: { "paotui@paotui": [{ scope: "user", installPath: cache }] } }));
	return file;
}

function newerSource(temp, version) {
	const source = path.join(temp, "New Release");
	for (const name of ["server", "rules", "installer", "package.json", "plugin.json", ".claude-plugin"]) {
		cpSync(path.join(checkout, name), path.join(source, name), { recursive: true });
	}
	for (const name of ["package.json", "plugin.json", ".claude-plugin/plugin.json"]) {
		const file = path.join(source, name);
		write(file, JSON.stringify({ ...JSON.parse(read(file)), version }));
	}
	return source;
}

test("shared installer wires six hosts, upgrades one launcher and restores only managed edits", t => {
	const { temp, env, root, launcher, configs, invoke } = scratch(t);
	const { claude, agy, codex, omp, opencode, hermes } = configs;
	const originals = fixtureConfigs(configs);
	for (const [file, text] of originals) write(file, text);

	const output = invoke(["install", "--all", "--exclusive"]);
	const command = [process.execPath, launcher];
	assert.deepEqual(serverCommands(configs), Array(6).fill(command));
	assert.deepEqual(JSON.parse(read(claude.file)).mcpServers, { review: { command: "keep" } });
	assert.deepEqual(JSON.parse(read(agy.file)).mcpServers, { review: { command: "keep" } });
	assert.deepEqual(parse(path.join(claude.dir, "settings.json")).enabledPlugins, { "review@local": true, "paotui@skills-dir": true });
	assert.equal(parse(path.join(agy.dir, "plugins", "paotui", "plugin.json")).disabled, true);
	const codexConfig = parse(codex.file, "toml");
	assert.equal(codexConfig.mcp_servers.paotui.url, undefined);
	assert.equal(codexConfig.plugins["paotui@paotui-local"].enabled, true);
	assert.equal(codexConfig.plugins["computer-use@openai-bundled"].enabled, false);
	assert.equal(codexConfig.plugins["unified-computer-use@openai-bundled"].enabled, false);
	assert.match(read(codex.file), /enabled = false # keep toggle comment\r\n/);
	assert.match(read(codex.file), /model = "old-model" # preserve this line\r\n/);
	const ompSettings = path.join(omp.dir, "config.yml");
	assert.equal(parse(ompSettings, "yaml").computer.enabled, false);
	assert.match(read(ompSettings), /\r\n {4}enabled: false  # preserve toggle indent\r\n/);
	assert.deepEqual(parse(omp.file).disabledServers, ["keep"]);
	const ompServer = parse(omp.file).mcpServers.paotui;
	assert.deepEqual(ompServer, { type: "stdio", command: process.execPath, args: [launcher], timeout: 44000 });
	assert.deepEqual(readdirSync(path.join(omp.plugins, "node_modules", "paotui", "rules")).sort(), ["prefer-paotui.md", "screenshots-last.md", "takeover-proof.md"]);
	assert.deepEqual(parse(opencode.file).plugins, [pathToFileURL(path.join(root, "packages", "opencode", "paotui")).href]);
	assert.deepEqual(parse(opencode.file).mcp.servers.paotui, { type: "local", command, timeout: { catalog: 45000 } });
	assert.match(read(opencode.file), /\t\/\/ Keep OpenCode comments and tabs\.\n\t"model":"old-model",/);
	const hermesConfig = parse(hermes.file, "yaml");
	assert.equal(hermesConfig.mcp_servers.paotui.url, undefined);
	assert.deepEqual(hermesConfig.plugins, { enabled: ["other"], disabled: ["paotui", "later"] });
	assert.deepEqual(hermesConfig.agent.disabled_toolsets, ["image_gen", "computer_use"]);
	assert.match(read(hermes.file), /\["image_gen", "computer_use"\] # keep flow style\r\n/);
	for (const message of ["Disabled: computer-use@openai-bundled", "Already disabled: unified-computer-use@openai-bundled", "Disabled: computer.enabled", "Disabled: computer_use (all platforms)"]) {
		assert.ok(output.includes(`  ${message}`));
	}
	const backups = output.filter(line => line.startsWith("Backup: ")).flatMap(line => {
		const dir = line.slice("Backup: ".length);
		assert.match(path.basename(path.dirname(dir)), /^\d{4}-\d\d-\d\dT/);
		return readdirSync(dir).map(file => read(path.join(dir, file)));
	});
	for (const [file, text] of originals) {
		if (file !== claude.file && file !== agy.file) assert.ok(backups.includes(text));
	}
	const reinstall = invoke(["install", "--all", "--exclusive"]);
	assert.equal(reinstall.filter(line => line.endsWith(": already configured")).length, 6, reinstall.join("\n"));
	assert.ok(!reinstall.some(line => line.startsWith("Backup:")));

	const version = JSON.parse(read(path.join(checkout, "package.json"))).version;
	assert.equal(probeVersion(launcher, env), version);
	const native = readdirSync(path.join(root, "native"));
	assert.equal(native.length, 1);
	const replacement = "99.0.0";
	invoke(["install", "codex"], newerSource(temp, replacement));
	assert.equal(probeVersion(launcher, env), replacement);
	assert.deepEqual(readdirSync(path.join(root, "native")), native);
	assert.deepEqual(serverCommands(configs), Array(6).fill(command));

	write(opencode.file, read(opencode.file).replace('"old-model"', '"new-model"'));
	write(hermes.file, `${read(hermes.file)}# Local note added after installation.\r\n`);
	for (const host of Object.keys(configs)) {
		assert.match(invoke(["uninstall", host])[0], /uninstalled; restored managed edits/);
		assert.match(invoke(["uninstall", host])[0], /no managed installation found/);
	}
	for (const [file, original] of originals) {
		const expected = file === opencode.file ? original.replace('"old-model"', '"new-model"')
			: file === hermes.file ? `${original}# Local note added after installation.\r\n` : original;
		assert.equal(read(file), expected, file);
	}
	assert.ok(!existsSync(path.join(claude.dir, "skills", "paotui", ".claude-plugin", "plugin.json")));
	assert.ok(!existsSync(path.join(omp.plugins, "node_modules", "paotui", "package.json")));
	assert.ok(existsSync(launcher), "uninstall must not remove the shared installation");
});

test("installer detects Windows command aliases and leaves unselected hosts alone", t => {
	const { env, configs, invoke } = scratch(t);
	write(path.join(env.PATH, "opencode2.cmd"), "@exit /b 0\n");
	assert.match(invoke(["install"])[0], /^opencode: installed/);
	assert.ok(existsSync(configs.opencode.file));
	for (const [host, config] of Object.entries(configs)) if (host !== "opencode") assert.ok(!existsSync(config.dir));
});

for (const type of ["stdio", "http"]) test(`Claude keeps direct ${type} registration and its existing permission namespace`, t => {
	const { configs, launcher, invoke, temp } = scratch(t);
	const { dir, file } = configs.claude;
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const rules = path.join(dir, "rules", "paotui.md");
	const skill = path.join(dir, "skills", "paotui", "SKILL.md");
	const settings = path.join(dir, "settings.json");
	const policy = { permissions: { deny: ["mcp__paotui__click"], allow: ["mcp__paotui__capabilities"] } };
	const policyText = win(JSON.stringify(policy, null, 2) + "\n");
	const options = { env: { PAOTUI_TAKEOVER: "refuse", CUSTOM_SETTING: "fixture" }, cwd: temp, timeout: 37000, alwaysLoad: true };
	const transport = type === "stdio" ? { command: "node", args: ["old.mjs"] } : {
		url: "http://127.0.0.1:9/mcp", headers: { "X-Fixture": "test only" },
		headersHelper: "fixture-not-executed", oauth: { clientId: "fixture-client" },
	};
	const unrelated = { command: "other" };
	const projects = { [temp]: { disabledMcpServers: ["paotui"] } };
	const original = win(JSON.stringify({ projects, mcpServers: { paotui: { type, ...transport, ...options }, unrelated } }, null, 2) + "\n");
	write(file, original);
	write(settings, policyText);
	invoke(["install", "claude"]);
	assert.deepEqual(parse(file), { projects, mcpServers: { paotui: { type: "stdio", ...options, command: process.execPath, args: [launcher] }, unrelated } });
	assert.equal(read(settings), policyText);
	assert.ok(!existsSync(manifest), "a plugin would put tools under a second namespace");
	assert.match(read(skill), /^---\nname: paotui\n/);
	assert.match(read(rules), /paotui/);
	const installed = read(file);
	assert.equal(invoke(["install", "claude"])[0], "claude: already configured");
	assert.equal(read(file), installed);
	invoke(["uninstall", "claude"]);
	assert.equal(read(file), original);
	assert.equal(read(settings), policyText);
	assert.ok(!existsSync(rules));
	assert.ok(!existsSync(skill));
});

for (const identity of ["paotui@paotui", "paotui@skills-dir"]) test(`Claude preserves ${identity} disablement and restrictions through adoption and upgrade`, t => {
	const { configs, env, launcher, root, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const policy = { deny: ["mcp__plugin_paotui_paotui__click"] };
	const saved = { takeover: "refuse", max_width: 777 };
	const options = { max_width: 811, max_height: 701 };
	const original = win(JSON.stringify({
		enabledPlugins: { [identity]: false, "unrelated@local": true }, permissions: policy,
		pluginConfigs: { [identity]: { options } },
	}, null, 2) + "\n");
	const data = path.join(dir, "plugins", "data", identity.replace("@", "-"), "settings.json");
	write(data, JSON.stringify(saved));
	if (identity === "paotui@skills-dir") {
		write(manifest, JSON.stringify({ name: "paotui", mcpServers: { paotui: {
			command: "old", env: { PAOTUI_MAX_WIDTH: "803" },
		} } }));
	}
	write(settings, original);
	invoke(["install", "claude"]);
	const installed = read(settings);
	assert.deepEqual(parse(settings), {
		enabledPlugins: { "unrelated@local": true, "paotui@skills-dir": false },
		permissions: policy,
		pluginConfigs: { [identity]: { options } },
	});
	const server = parse(manifest).mcpServers.paotui;
	assert.deepEqual(server.args, [launcher]);
	assert.deepEqual(parse(path.join(root, "data", "settings.json")), saved);
	const effective = probeClaudeSettings(manifest, settings, env);
	assert.deepEqual([effective.takeover, effective.max_width, effective.max_height],
		["refuse", identity === "paotui@skills-dir" ? 803 : 811, 701]);
	invoke(["install", "claude"], newerSource(temp, "99.0.0"));
	assert.equal(parse(manifest).version, "99.0.0");
	assert.equal(read(settings), installed);
	assert.deepEqual(probeClaudeSettings(manifest, settings, env), effective);
	assert.deepEqual(parse(data), saved);
	invoke(["uninstall", "claude"]);
	assert.equal(read(settings), original);
});

for (const active of ["paotui@paotui", "paotui@skills-dir"]) test(`Claude preserves ${active}'s options over dormant options and saved files`, t => {
	const { configs, env, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const legacy = "paotui@paotui";
	const skills = "paotui@skills-dir";
	const dormant = active === legacy ? skills : legacy;
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const activeData = path.join(dir, "plugins", "data", active.replace("@", "-"), "settings.json");
	const dormantData = path.join(dir, "plugins", "data", dormant.replace("@", "-"), "settings.json");
	const pluginConfigs = {
		[active]: { options: { takeover: "refuse", max_width: 777, image_max_edge: 0 } },
		[dormant]: { options: { takeover: "prefer", max_width: 999, max_height: 909, image_max_edge: 800 } },
	};
	const original = win(JSON.stringify({ enabledPlugins: { [active]: true }, pluginConfigs }, null, 2) + "\n");
	const oldManifest = win(JSON.stringify({ name: "paotui", mcpServers: { paotui: {
		command: "old", env: { PAOTUI_TAKEOVER: "prefer", COMPUTER_MAX_WIDTH: "999", CUSTOM_SETTING: "dormant" },
	} } }, null, 2) + "\n");
	if (active === legacy) {
		write(manifest, oldManifest);
		registerClaudeMarketplace(dir, read(path.join(checkout, ".claude-plugin", "plugin.json")));
	}
	write(settings, original);
	const saved = { takeover: "fallback", max_width: 888, max_height: 741, image_max_edge: 400 };
	write(activeData, JSON.stringify(saved));
	write(dormantData, '{"takeover":"prefer","max_height":899}\n');
	invoke(["install", "claude"]);
	const adoptedConfigs = { ...pluginConfigs, [skills]: pluginConfigs[active] };
	assert.deepEqual(parse(settings), { enabledPlugins: { [skills]: true }, pluginConfigs: adoptedConfigs });
	const effective = () => {
		if (active === legacy) assert.equal(parse(manifest).mcpServers.paotui.env.CUSTOM_SETTING, undefined);
		const { takeover, max_width, max_height, image_max_edge } = probeClaudeSettings(manifest, settings, env);
		return [takeover, max_width, max_height, image_max_edge];
	};
	const expected = ["refuse", 777, active === legacy ? 768 : 741, 0];
	assert.deepEqual(effective(), expected);
	assert.equal(invoke(["install", "claude"])[0], "claude: already configured");
	assert.deepEqual(effective(), expected);
	const upgraded = newerSource(temp, "99.0.0");
	invoke(["install", "claude"], upgraded);
	assert.equal(parse(manifest).version, "99.0.0");
	assert.deepEqual(effective(), expected);
	assert.deepEqual(parse(settings).pluginConfigs, adoptedConfigs);
	assert.deepEqual(parse(activeData), saved);
	assert.equal(read(dormantData), '{"takeover":"prefer","max_height":899}\n');
	if (active === legacy) {
		const keys = ["pluginConfigs", skills, "options"];
		write(settings, editConfig("json", read(settings), [
			[[...keys, "max_width"], 731], [[...keys, "max_height"], 741],
		]));
		assert.deepEqual(effective(), ["refuse", 731, 741, 0]);
		assert.equal(invoke(["install", "claude"], upgraded)[0], "claude: already configured");
	}
	invoke(["uninstall", "claude"]);
	if (active === legacy) {
		assert.deepEqual(parse(settings), {
			enabledPlugins: { [legacy]: true },
			pluginConfigs: { ...pluginConfigs, [legacy]: { options: { ...pluginConfigs[legacy].options, max_width: 731, max_height: 741 } } },
		});
		assert.equal(read(manifest), oldManifest);
	} else {
		assert.equal(read(settings), original);
		assert.ok(!existsSync(manifest));
	}
});

test("Claude reads changed skills options without reinstalling and keeps explicit environment overrides", t => {
	const { configs, env, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const id = "paotui@skills-dir";
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const model = parse(path.join(checkout, ".claude-plugin", "plugin.json"));
	const originalManifest = JSON.stringify({ name: "paotui", userConfig: { takeover: model.userConfig.takeover }, mcpServers: { paotui: {
		command: "old", env: {
			PAOTUI_TAKEOVER: "${user_config.takeover}", PAOTUI_MAX_WIDTH: "803", PAOTUI_MAX_HEIGHT: "805", PAOTUI_IMAGE_MAX_EDGE: "0",
		},
	} } }) + "\n";
	write(manifest, originalManifest);
	write(path.join(dir, "plugins", "data", "paotui-skills-dir", "settings.json"), '{"takeover":"fallback","max_width":888,"max_height":799}\n');
	const enabledPlugins = { [id]: true };
	const save = (options) => {
		const text = win(JSON.stringify({ enabledPlugins, pluginConfigs: { [id]: { options } } }, null, 2) + "\n");
		write(settings, text);
		return text;
	};
	const check = expected => {
		const { takeover, max_width, max_height } = probeClaudeSettings(manifest, settings, env);
		assert.deepEqual([takeover, max_width, max_height], [expected, 803, 805]);
	};
	save({ takeover: "prefer", max_width: 999, max_height: 900 });
	invoke(["install", "claude"]);
	check("prefer");
	const changed = save({ takeover: "refuse", max_width: 777, max_height: 700 });
	check("refuse");
	assert.equal(invoke(["install", "claude"])[0], "claude: already configured");
	invoke(["install", "claude"], newerSource(temp, "99.0.0"));
	assert.equal(read(settings), changed);
	check("refuse");
	save({ max_width: 777 });
	check("prefer");
	save({ takeover: "saved", max_width: 777 });
	check("fallback");
	const files = [settings, manifest];
	const bytes = files.map(read);
	assert.throws(() => invoke(["uninstall", "claude"]), /cannot verify Claude's inherited 'takeover'/);
	assert.deepEqual(files.map(read), bytes);
	check("fallback");
});

for (const prefix of ["PAOTUI", "COMPUTER"]) test(`Claude preserves inherited ${prefix} settings until an option overrides them`, t => {
	const { configs, env, invoke } = scratch(t);
	const { dir } = configs.claude;
	const id = "paotui@skills-dir";
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	write(path.join(dir, "plugins", "data", "paotui-skills-dir", "settings.json"),
		'{"takeover":"fallback","max_width":888,"max_height":701,"image_max_edge":660}\n');
	const save = options => write(settings, JSON.stringify({
		enabledPlugins: { [id]: true }, pluginConfigs: options && { [id]: { options } },
	}));
	const inherited = { ...env, [`${prefix}_TAKEOVER`]: "refuse", [`${prefix}_MAX_WIDTH`]: "777" };
	const check = (expected, launchEnv = inherited) => {
		const { takeover, max_width, max_height, image_max_edge } = probeClaudeSettings(manifest, settings, launchEnv);
		assert.deepEqual([takeover, max_width, max_height, image_max_edge], expected);
	};
	save();
	invoke(["install", "claude"]);
	check(["refuse", 777, 701, 660]);
	save({ takeover: "prefer", max_width: 999, max_height: 801, image_max_edge: 0 });
	check(["prefer", 999, 801, 0]);
	save({ takeover: "saved", max_width: -1, max_height: -1, image_max_edge: -1 });
	check(["refuse", 777, 701, 660]);
	check(["fallback", 888, 701, 660], env);
});

for (const prefix of ["PAOTUI", "COMPUTER"]) test(`Claude keeps later ${prefix} overrides across reinstall, upgrade and uninstall`, t => {
	const { configs, env, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const options = '{"enabledPlugins":{"paotui@skills-dir":true},"pluginConfigs":{"paotui@skills-dir":{"options":{"takeover":"prefer","max_width":999}}}}\n';
	const original = { name: "paotui", mcpServers: { paotui: { command: "original", env: {
		CUSTOM_SETTING: "keep", PAOTUI_MAX_HEIGHT: "768", PAOTUI_IMAGE_MAX_EDGE: "0",
	} }, sibling: { command: "other" } } };
	write(settings, '{"enabledPlugins":{"paotui@skills-dir":true}}\n');
	write(manifest, JSON.stringify(original) + "\n");
	invoke(["install", "claude"]);
	write(settings, options);
	const server = ["mcpServers", "paotui", "env"];
	const check = expected => {
		const { takeover, max_width } = probeClaudeSettings(manifest, settings, { ...env, PAOTUI_TAKEOVER: "fallback", PAOTUI_MAX_WIDTH: "888" });
		assert.deepEqual([takeover, max_width], expected);
	};
	check(["prefer", 999]);
	write(manifest, editConfig("json", read(manifest), [
		[[...server, `${prefix}_TAKEOVER`], "refuse"], [[...server, `${prefix}_MAX_WIDTH`], "705"],
	]));
	check(["refuse", 705]);
	invoke(["install", "claude"]);
	check(["refuse", 705]);
	invoke(["install", "claude"], newerSource(temp, "99.0.0"));
	assert.equal(parse(manifest).version, "99.0.0");
	check(["refuse", 705]);
	invoke(["uninstall", "claude"]);
	original.mcpServers.paotui.env[`${prefix}_TAKEOVER`] = "refuse";
	original.mcpServers.paotui.env[`${prefix}_MAX_WIDTH`] = "705";
	if (prefix === "COMPUTER") {
		// The old runtime prefers the canonical name from a future launch.
		original.mcpServers.paotui.env.PAOTUI_TAKEOVER = "refuse";
		original.mcpServers.paotui.env.PAOTUI_MAX_WIDTH = "705";
	}
	assert.deepEqual(parse(manifest), original);
	assert.equal(read(settings), options);
});

test("Claude refuses an uninstall that would mask a later legacy-name MCP override", t => {
	const { configs, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	write(settings, JSON.stringify({ enabledPlugins: { "paotui@skills-dir": true }, pluginConfigs: {
		"paotui@skills-dir": { options: { takeover: "prefer", max_width: 1366, max_height: 768, image_max_edge: 0 } },
	} }));
	write(manifest, read(path.join(checkout, ".claude-plugin", "plugin.json")));
	invoke(["install", "claude"]);
	const name = "COMPUTER_TAKEOVER";
	const key = ["mcpServers", "paotui", "env", name];
	const baseBinding = parse(manifest).mcpServers.paotui.env[name];
	write(manifest, editConfig("json", read(manifest), [[key, "refuse"]]));
	invoke(["install", "claude"], newerSource(temp, "99.0.0"));
	const [live, options] = [read(manifest), read(settings)];
	assert.throws(() => invoke(["uninstall", "claude"]), error =>
		error.message.includes(manifest) && error.message.includes("cannot preserve the later paotui 'takeover' MCP override"));
	assert.equal(read(manifest), live);
	assert.equal(read(settings), options);
	write(manifest, editConfig("json", live, [[key, baseBinding]]));
	invoke(["uninstall", "claude"]);
	assert.deepEqual(parse(manifest), parse(path.join(checkout, ".claude-plugin", "plugin.json")));
});

for (const reset of [true, false]) test(`Claude ${reset ? "refuses an uncertain reset before writing and accepts explicit options" : "transfers effective later MCP overrides to the original marketplace plugin"}`, t => {
	const { configs, env, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const legacy = "paotui@paotui";
	const skills = "paotui@skills-dir";
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const original = read(path.join(checkout, ".claude-plugin", "plugin.json"));
	const marketManifest = registerClaudeMarketplace(dir, original);
	const options = { takeover: "refuse", max_width: 777, max_height: 733, image_max_edge: 676 };
	const data = path.join(dir, "plugins", "data", "paotui-paotui", "settings.json");
	write(data, JSON.stringify(options));
	write(settings, JSON.stringify({ enabledPlugins: { [legacy]: true }, pluginConfigs: { [legacy]: { options } } }));
	invoke(["install", "claude"]);
	const edits = Object.keys(options).map(key => [["pluginConfigs", skills, "options", key], key === "takeover" ? "saved" : -1]);
	if (reset) {
		write(settings, editConfig("json", read(settings), edits));
	} else {
		const prefix = ["mcpServers", "paotui", "env"];
		write(manifest, editConfig("json", read(manifest), [
			[[...prefix, "COMPUTER_TAKEOVER"], "fallback"], [[...prefix, "PAOTUI_MAX_WIDTH"], "705"],
		]));
		options.takeover = "fallback";
		options.max_width = 705;
	}
	const check = () => {
		const actual = probeClaudeSettings(manifest, settings, env);
		for (const [key, value] of Object.entries(options)) assert.equal(actual[key], value);
	};
	check();
	invoke(["install", "claude"], newerSource(temp, "99.0.0"));
	check();
	if (reset) {
		const [live, prefs] = [read(manifest), read(settings)];
		assert.throws(() => invoke(["uninstall", "claude"]), error =>
			error.message.includes("cannot verify Claude's inherited") && error.message.includes("set explicit paotui options"));
		assert.equal(read(manifest), live);
		assert.equal(read(settings), prefs);
		write(settings, editConfig("json", prefs, Object.entries(options).map(([key, value]) => [["pluginConfigs", skills, "options", key], value])));
	}
	invoke(["uninstall", "claude"]);
	assert.deepEqual(parse(settings), { enabledPlugins: { [legacy]: true }, pluginConfigs: { [legacy]: { options } } });
	assert.equal(read(marketManifest), original);
	assert.ok(!existsSync(manifest));
});

for (const upgrade of [false, true]) test(`Claude does not restore deleted original MCP literals ${upgrade ? "after upgrade" : "after reinstall"}`, t => {
	const { configs, env, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const original = parse(path.join(checkout, ".claude-plugin", "plugin.json"));
	const envPath = ["mcpServers", "paotui", "env"];
	Object.assign(original.mcpServers.paotui.env, { PAOTUI_TAKEOVER: "prefer", PAOTUI_MAX_WIDTH: "999" });
	const policy = JSON.stringify({ enabledPlugins: { "paotui@skills-dir": true }, pluginConfigs: {
		"paotui@skills-dir": { options: { takeover: "refuse", max_width: 777, max_height: 768, image_max_edge: 0 } },
	} }) + "\n";
	write(manifest, JSON.stringify(original) + "\n");
	write(settings, policy);
	invoke(["install", "claude"]);
	const edits = ["PAOTUI_TAKEOVER", "PAOTUI_MAX_WIDTH"].map(name => [[...envPath, name], undefined, "delete"]);
	write(manifest, editConfig("json", read(manifest), edits));
	invoke(["install", "claude"], upgrade ? newerSource(temp, "99.0.0") : undefined);
	const live = probeClaudeSettings(manifest, settings, env);
	assert.deepEqual([live.takeover, live.max_width], ["refuse", 777]);
	invoke(["uninstall", "claude"]);
	const restored = parse(manifest);
	original.mcpServers.paotui.env.PAOTUI_TAKEOVER = "${user_config.takeover}";
	original.mcpServers.paotui.env.PAOTUI_MAX_WIDTH = "${user_config.max_width}";
	assert.deepEqual(restored, original);
	assert.equal(read(settings), policy);
});

test("Claude transfers options borrowed from a disabled marketplace plugin to the restored skills identity", t => {
	const { configs, env, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const legacy = "paotui@paotui", skills = "paotui@skills-dir";
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const original = read(path.join(checkout, ".claude-plugin", "plugin.json"));
	const options = { takeover: "refuse", max_width: 777, max_height: 731, image_max_edge: 600 };
	const policy = { enabledPlugins: { [legacy]: false, [skills]: false }, pluginConfigs: { [legacy]: { options } }, unrelated: true };
	write(manifest, original);
	write(settings, JSON.stringify(policy));
	const marketplace = registerClaudeMarketplace(dir, original);
	invoke(["install", "claude"]);
	assert.deepEqual(parse(settings).enabledPlugins, { [skills]: false });
	write(settings, editConfig("json", read(settings), [[["enabledPlugins", skills], true]]));
	invoke(["install", "claude"], newerSource(temp, "99.0.0"));
	const { takeover, max_width, max_height, image_max_edge } = probeClaudeSettings(manifest, settings, env);
	assert.deepEqual({ takeover, max_width, max_height, image_max_edge }, options);
	invoke(["uninstall", "claude"]);
	assert.deepEqual(parse(settings), { ...policy, enabledPlugins: { [skills]: true }, pluginConfigs: {
		...policy.pluginConfigs, [skills]: { options },
	} });
	assert.equal(read(manifest), original);
	assert.equal(read(marketplace), original);
});

for (const prefix of ["PAOTUI", "COMPUTER"]) test(`Claude refuses uninstall when future inherited ${prefix} settings cannot be established`, t => {
	const { configs, root, launcher, env, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const legacy = "paotui@paotui", skills = "paotui@skills-dir";
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const model = read(path.join(checkout, ".claude-plugin", "plugin.json"));
	const market = registerClaudeMarketplace(dir, model);
	write(settings, JSON.stringify({
		enabledPlugins: { [legacy]: true }, pluginConfigs: { [legacy]: { options: { takeover: "prefer", max_width: 999 } } },
	}));
	invoke(["install", "claude"]);
	const edits = options => Object.entries(options).map(([key, value]) => [["pluginConfigs", skills, "options", key], value]);
	write(settings, editConfig("json", read(settings), edits({ takeover: "saved", max_width: -1 })));
	const observe = (takeover, max_width) => probeClaudeSettings(manifest, settings, {
		...env, [`${prefix}_TAKEOVER`]: takeover, [`${prefix}_MAX_WIDTH`]: String(max_width),
	});
	assert.equal(observe("fallback", 801).takeover, "fallback");
	invoke(["install", "claude"], newerSource(temp, "99.0.0"));
	const state = path.join(root, "hosts", readdirSync(path.join(root, "hosts")).find(file => file.startsWith("claude-")));
	const files = [settings, manifest, market, launcher, state];
	const bytes = files.map(read);
	// The uninstall shell and the earlier Claude session cannot establish
	// the next native process's values.
	Object.assign(env, { [`${prefix}_TAKEOVER`]: "prefer", [`${prefix}_MAX_WIDTH`]: "999" });
	assert.throws(() => invoke(["uninstall", "claude"]), /cannot verify Claude's inherited 'takeover', 'max_width'/);
	assert.deepEqual(files.map(read), bytes);
	const current = observe("refuse", 777);
	assert.deepEqual([current.takeover, current.max_width], ["refuse", 777]);
	const options = { takeover: current.takeover, max_width: current.max_width, max_height: current.max_height, image_max_edge: current.image_max_edge };
	write(settings, editConfig("json", read(settings), edits(options)));
	invoke(["uninstall", "claude"]);
	assert.deepEqual(parse(settings).pluginConfigs, { [legacy]: { options } });
	assert.equal(read(market), model);
});

for (const prefix of ["PAOTUI", "COMPUTER"]) for (const upgrade of [false, true]) for (const separate of [false, true]) for (const mode of ["reset", "explicit", "removed", "untouched"]) {
	test(`Claude restores ${separate ? "plugin-local" : "inline"} ${mode} options with ${prefix} inheritance ${upgrade ? "after upgrade" : "directly"}`, t => {
		const { configs, env, root, launcher, invoke, temp } = scratch(t);
		const { dir } = configs.claude;
		const skills = "paotui@skills-dir";
		const settings = path.join(dir, "settings.json");
		const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
		const mcp = separate ? path.resolve(path.dirname(manifest), "..", ".mcp.json") : undefined;
		const rules = path.join(dir, "rules", "paotui.md");
		const original = parse(path.join(checkout, ".claude-plugin", "plugin.json"));
		original.mcpServers.paotui.command = process.execPath;
		original.mcpServers.paotui.args = [path.join(checkout, "server", "index.mjs")];
		const originalEnv = original.mcpServers.paotui.env;
		const keys = ["takeover", "max_width"];
		if (mode === "explicit") for (const key of keys) delete originalEnv[`PAOTUI_${key.toUpperCase()}`];
		const save = (takeover, max_width, explicit = false) => write(settings, JSON.stringify({
			enabledPlugins: { [skills]: true }, pluginConfigs: { [skills]: { options: {
				takeover, max_width, ...(explicit ? { max_height: 768, image_max_edge: 0 } : {}),
			} } },
		}));
		if (mcp) {
			write(mcp, JSON.stringify({ mcpServers: original.mcpServers }) + "\n");
			delete original.mcpServers;
		}
		write(manifest, JSON.stringify(original) + "\n");
		if (mode === "explicit" || mode === "untouched" || mode === "removed" && upgrade) save();
		else save("prefer", 999);
		const observe = (takeover, width) => {
			const result = probeClaudeSettings(manifest, settings, {
				...env,
				[`${prefix}_TAKEOVER`]: takeover, [`${prefix}_MAX_WIDTH`]: String(width),
			}, mcp);
			return [result.takeover, result.max_width];
		};
		invoke(["install", "claude"]);
		if (mode === "reset") {
			save("saved", -1);
			assert.deepEqual(observe("fallback", 811), ["fallback", 811]);
		} else if (mode === "removed") {
			save("fallback", 811);
			assert.deepEqual(observe("prefer", 999), ["fallback", 811]);
			save();
			assert.deepEqual(observe("fallback", 811), ["prefer", 1366]);
		} else if (mode === "explicit") {
			save("refuse", 777, true);
		}
		if (upgrade) invoke(["install", "claude"], newerSource(temp, "99.0.0"));
		if (mcp) assert.equal(parse(manifest).mcpServers?.paotui, undefined);
		if (mode === "reset") {
			const hostDir = path.join(root, "hosts");
			const state = path.join(hostDir, readdirSync(hostDir).find(file => file.startsWith("claude-")));
			const files = [settings, manifest, launcher, rules, state, ...(mcp ? [mcp] : [])];
			const before = files.map(read);
			assert.throws(() => invoke(["uninstall", "claude"]), /cannot verify Claude's inherited 'takeover', 'max_width'/);
			assert.deepEqual(files.map(read), before);
			assert.deepEqual(observe("refuse", 777), ["refuse", 777]);
			save("refuse", 777, true);
		}
		const expected = mode === "removed" || mode === "untouched" ? ["prefer", 1366] : ["refuse", 777];
		assert.deepEqual(observe("prefer", 999), expected);
		invoke(["uninstall", "claude"]);
		if (mcp) assert.equal(parse(manifest).mcpServers?.paotui, undefined);
		assert.deepEqual(observe("prefer", 999), expected);
		save("fallback", 811);
		assert.deepEqual(observe("prefer", 999), ["fallback", 811]);
	});
}

test("Claude can restore identical inherited bindings at the same shared launcher", t => {
	const { configs, env, root, invoke } = scratch(t);
	const skills = "paotui@skills-dir";
	const relative = path.join("skills", "paotui", ".claude-plugin", "plugin.json");
	write(path.join(root, "data", "settings.json"), JSON.stringify({ takeover: "fallback", max_width: 811 }));
	invoke(["install", "claude"]);
	const original = parse(path.join(configs.claude.dir, relative));
	original.description = "A pre-existing registration at the same shared launcher";
	const before = JSON.stringify(original) + "\n";
	const alternate = path.join(env.HOME, "Alternate Claude");
	const settings = path.join(alternate, "settings.json"), manifest = path.join(alternate, relative);
	env.CLAUDE_CONFIG_DIR = alternate;
	write(manifest, before);
	write(settings, JSON.stringify({ enabledPlugins: { [skills]: true } }));
	const observe = () => [env, ...["PAOTUI", "COMPUTER"].map(prefix => ({
		...env, [`${prefix}_TAKEOVER`]: "refuse", [`${prefix}_MAX_WIDTH`]: "777",
	}))].map(launch => {
		const { takeover, max_width } = probeClaudeSettings(manifest, settings, launch);
		return [takeover, max_width];
	});
	const expected = [["fallback", 811], ["refuse", 777], ["refuse", 777]];
	invoke(["install", "claude"]);
	assert.deepEqual(observe(), expected);
	invoke(["uninstall", "claude"]);
	assert.equal(read(manifest), before);
	assert.deepEqual(observe(), expected);
});

for (const priorInline of [false, true]) test(`Claude ${priorInline ? "retires an equivalent inline overlay without rewriting the local file" : "adopts plugin-local literals in place"}`, t => {
	const { configs, env, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const skills = "paotui@skills-dir";
	const plugin = path.join(dir, "skills", "paotui");
	const manifest = path.join(plugin, ".claude-plugin", "plugin.json");
	const mcp = path.join(plugin, ".mcp.json");
	const settings = path.join(dir, "settings.json");
	const original = parse(path.join(checkout, ".claude-plugin", "plugin.json"));
	const server = original.mcpServers.paotui;
	server.command = process.execPath;
	server.args = [path.join(checkout, "server", "index.mjs")];
	Object.assign(server.env, {
		PAOTUI_TAKEOVER: "refuse", PAOTUI_MAX_WIDTH: "777", PAOTUI_MAX_HEIGHT: "768", PAOTUI_IMAGE_MAX_EDGE: "0", SCOPED_FIXTURE: "keep",
	});
	delete original.mcpServers;
	const policy = { enabledPlugins: { [skills]: true }, pluginConfigs: { [skills]: {
		options: priorInline ? { takeover: "refuse", max_width: 777, max_height: 768, image_max_edge: 0 } : { takeover: "prefer", max_width: 999 },
	} } };
	write(manifest, JSON.stringify(original) + "\n");
	write(settings, JSON.stringify(policy));
	const sibling = { command: "fixture-sibling" };
	if (priorInline) {
		invoke(["install", "claude"]);
		Object.assign(server, parse(manifest).mcpServers.paotui);
		Object.assign(server.env, { PAOTUI_TAKEOVER: "refuse", SCOPED_FIXTURE: "keep" });
	}
	const fileText = "// Retain this file as written.\r\n" + win(JSON.stringify({ mcpServers: { paotui: server, sibling } }, null, 2) + "\n");
	const override = ["mcpServers", "paotui", "env", "PAOTUI_MAX_WIDTH"];
	write(mcp, fileText);
	const observe = () => {
		const { takeover, max_width } = probeClaudeSettings(manifest, settings, env, mcp);
		return [takeover, max_width];
	};
	assert.deepEqual(observe(), ["refuse", 777]);
	invoke(["install", "claude"], priorInline ? newerSource(temp, "99.0.0") : undefined);
	assert.equal(parse(manifest).mcpServers?.paotui, undefined);
	assert.deepEqual(observe(), ["refuse", 777]);
	if (priorInline) assert.equal(read(mcp), fileText);
	if (!priorInline) {
		write(mcp, editConfig("json", read(mcp), [[override, "705"]]));
		invoke(["install", "claude"], newerSource(temp, "99.0.0"));
		assert.deepEqual(observe(), ["refuse", 705]);
	}
	const comment = "// Keep a later comment in this MCP file.\r\n";
	write(mcp, comment + read(mcp));
	write(settings, editConfig("json", read(settings), [[["language"], "French"]]));
	invoke(["uninstall", "claude"]);
	assert.equal(parse(manifest).mcpServers?.paotui, undefined);
	assert.deepEqual(observe(), ["refuse", priorInline ? 777 : 705]);
	assert.deepEqual(parse(mcp).mcpServers.sibling, sibling);
	assert.equal(parse(mcp).mcpServers.paotui.env.SCOPED_FIXTURE, "keep");
	assert.ok(read(mcp).startsWith(comment));
	assert.deepEqual(parse(settings), { ...policy, language: "French" });
});

for (const field of ["command", "arguments", "transport", "environment"]) test(`Claude leaves a later local ${field} intact when the policy matches`, t => {
	const { configs, launcher, invoke, temp, root } = scratch(t);
	const { dir } = configs.claude;
	const id = "paotui@skills-dir";
	const plugin = path.join(dir, "skills", "paotui");
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(plugin, ".claude-plugin", "plugin.json");
	const mcp = path.join(plugin, ".mcp.json");
	const original = parse(path.join(checkout, ".claude-plugin", "plugin.json"));
	delete original.mcpServers;
	write(manifest, JSON.stringify(original) + "\n");
	write(settings, JSON.stringify({ enabledPlugins: { [id]: true }, pluginConfigs: { [id]: {
		options: { takeover: "refuse", max_width: 777, max_height: 731, image_max_edge: 800 },
	} } }));
	invoke(["install", "claude"]);
	const server = parse(manifest).mcpServers.paotui;
	if (field === "command") server.command = "node";
	if (field === "arguments") server.args = [...server.args, "fixture"];
	if (field === "transport") Object.assign(server, { type: "http", url: "http://127.0.0.1:9/mcp", headers: { "X-Fixture": "keep" } });
	if (field === "environment") server.env.PAOTUI_TAKEOVER = "${user_config.takeover}";
	write(mcp, "// Local comment.\n" + JSON.stringify({ paotui: server, sibling: { command: "other" } }) + "\n");
	const state = path.join(root, "hosts", readdirSync(path.join(root, "hosts")).find(file => file.startsWith("claude-")));
	const files = [settings, manifest, mcp, launcher, state, path.join(dir, "rules", "paotui.md"), path.join(plugin, "skills", "paotui", "SKILL.md")];
	const before = files.map(read);
	for (const source of [undefined, newerSource(temp, "99.0.0")]) {
		assert.throws(() => invoke(["install", "claude"], source), /cannot safely retire the inline paotui registration;/);
		assert.deepEqual(files.map(read), before);
	}
	if (field === "transport") {
		assert.throws(() => invoke(["uninstall", "claude"]), /cannot safely retire the inline paotui registration;/);
		assert.deepEqual(files.map(read), before);
	} else {
		invoke(["uninstall", "claude"]);
		assert.equal(read(mcp), before[2]);
		assert.equal(read(settings), before[0]);
		assert.equal(parse(manifest).mcpServers?.paotui, undefined);
	}
});

for (const prefix of ["PAOTUI", "COMPUTER"]) for (const action of ["reinstall", "upgrade", "uninstall"]) for (const reverse of [false, true]) {
	test(`Claude ${action} refuses ${reverse ? "relaxing the live" : "overwriting the local"} ${prefix} policy before writing`, t => {
		const { configs, env, root, launcher, invoke, temp } = scratch(t);
		const { dir } = configs.claude;
		const id = "paotui@skills-dir";
		const plugin = path.join(dir, "skills", "paotui");
		const settings = path.join(dir, "settings.json");
		const manifest = path.join(plugin, ".claude-plugin", "plugin.json");
		const mcp = path.join(plugin, ".mcp.json");
		const restrictive = { takeover: "refuse", max_width: 777, max_height: 731, image_max_edge: 600 };
		const permissive = { takeover: "fallback", max_width: 811, max_height: 799, image_max_edge: 800 };
		const [options, local] = reverse ? [restrictive, permissive] : [permissive, restrictive];
		write(manifest, '{"name":"paotui"}\n');
		write(settings, JSON.stringify({ enabledPlugins: { [id]: true }, pluginConfigs: { [id]: { options } }, language: "French" }));
		invoke(["install", "claude"]);
		if (!reverse) write(manifest, editConfig("json", read(manifest), Object.keys(options).map(key =>
			[["mcpServers", "paotui", "env", `${prefix}_${key.toUpperCase()}`], String(options[key])])));
		const envFor = opts => Object.fromEntries(Object.entries(opts).map(([key, value]) => [`PAOTUI_${key.toUpperCase()}`, String(value)]));
		const sibling = { command: "other" };
		write(mcp, "// Keep this comment.\n" + JSON.stringify({ mcpServers: {
			sibling, paotui: { command: process.execPath, args: [launcher], env: envFor(local) },
		} }) + "\n");
		const observe = file => {
			const { takeover, max_width, max_height, image_max_edge } = probeClaudeSettings(manifest, settings, env, file);
			return { takeover, max_width, max_height, image_max_edge };
		};
		assert.deepEqual(observe(), options);
		const state = path.join(root, "hosts", readdirSync(path.join(root, "hosts")).find(file => file.startsWith("claude-")));
		const files = [settings, manifest, mcp, launcher, state, path.join(dir, "rules", "paotui.md"), path.join(plugin, "skills", "paotui", "SKILL.md")];
		const before = files.map(read);
		const command = action === "uninstall" ? "uninstall" : "install";
		const source = action === "upgrade" ? newerSource(temp, "99.0.0") : undefined;
		assert.throws(() => invoke([command, "claude"], source), error =>
			error.message.includes(manifest) && error.message.includes(mcp) &&
			/cannot safely retire the inline paotui registration for 'takeover', 'max_width', 'max_height', 'image_max_edge'/.test(error.message));
		assert.deepEqual(files.map(read), before);
		assert.deepEqual(observe(), options);
		write(manifest, editConfig("json", read(manifest), [[["mcpServers", "paotui"], undefined, "delete"]]));
		invoke([command, "claude"], source);
		assert.deepEqual(observe(mcp), local);
		assert.equal(read(settings), before[0]);
		assert.ok(read(mcp).startsWith("// Keep this comment."));
		assert.deepEqual(parse(mcp).mcpServers.sibling, sibling);
		if (action === "uninstall") assert.equal(read(mcp), before[2]);
	});
}

const timeoutKeys = ["call_timeout_ms", "ax_timeout_ms", "install_timeout_ms"];
for (const prefix of ["PAOTUI", "COMPUTER"]) for (const action of ["reinstall", "upgrade", "uninstall"]) for (const reverse of [false, true]) {
	test(`Claude ${action} refuses ${prefix} timeout changes ${reverse ? "from" : "to"} the local registration`, t => {
		const { configs, env, root, launcher, invoke, temp } = scratch(t);
		const id = "paotui@skills-dir";
		const dir = configs.claude.dir, plugin = path.join(dir, "skills", "paotui");
		const settings = path.join(dir, "settings.json");
		const manifest = path.join(plugin, ".claude-plugin", "plugin.json"), mcp = path.join(plugin, ".mcp.json");
		const model = parse(path.join(checkout, ".claude-plugin", "plugin.json"));
		delete model.mcpServers;
		write(manifest, JSON.stringify(model));
		const options = { takeover: "refuse", max_width: 777, max_height: 768, image_max_edge: 0 };
		write(settings, JSON.stringify({ enabledPlugins: { [id]: true }, language: "French",
			pluginConfigs: { [id]: { options } },
		}));
		invoke(["install", "claude"]);
		const server = parse(manifest).mcpServers.paotui;
		const overrides = Object.fromEntries(timeoutKeys.map((key, index) => [`${prefix}_${key.toUpperCase()}`, String(99000 + index)]));
		if (reverse) write(manifest, editConfig("json", read(manifest), Object.entries(overrides).map(([name, value]) =>
			[["mcpServers", "paotui", "env", name], value])));
		else Object.assign(server.env, overrides);
		const registration = "// Keep this comment.\n" + JSON.stringify({ mcpServers: { paotui: server, sibling: { command: "keep" } } }) + "\n";
		write(mcp, registration);
		const observe = () => probeClaudeSettings(manifest, settings, env);
		const expected = { ...options, call_timeout_ms: 120000, ax_timeout_ms: 30000, install_timeout_ms: 600000 };
		if (reverse) for (const [index, key] of timeoutKeys.entries()) expected[key] = 99000 + index;
		const inspect = () => {
			const state = path.join(root, "hosts", readdirSync(path.join(root, "hosts")).find(file => file.startsWith("claude-")));
			return [settings, manifest, mcp, launcher, state, path.join(dir, "rules", "paotui.md"), path.join(plugin, "skills", "paotui", "SKILL.md")].map(read);
		};
		const before = inspect();
		const tree = readdirSync(root, { recursive: true }).sort();
		const installer = action === "uninstall" ? "uninstall" : "install";
		const source = action === "upgrade" ? newerSource(temp, "99.0.0") : undefined;
		assert.deepEqual(observe(), expected);
		assert.throws(() => invoke([installer, "claude"], source), /cannot safely retire the inline paotui registration for 'call_timeout_ms', 'ax_timeout_ms', 'install_timeout_ms'/);
		assert.deepEqual(inspect(), before);
		assert.deepEqual(readdirSync(root, { recursive: true }).sort(), tree);
		assert.deepEqual(observe(), expected);
	});
}

for (const separate of [false, true]) for (const bound of [false, true]) {
	test(`Claude keeps canonical inheritance ahead of ${bound ? "bound" : "literal"} legacy settings in ${separate ? ".mcp.json" : "the manifest"}`, t => {
		const { configs, env, invoke, temp } = scratch(t);
		const plugin = path.join(configs.claude.dir, "skills", "paotui");
		const manifest = path.join(plugin, ".claude-plugin", "plugin.json");
		const mcp = separate ? path.join(plugin, ".mcp.json") : undefined;
		const settings = path.join(configs.claude.dir, "settings.json");
		const model = parse(path.join(checkout, ".claude-plugin", "plugin.json"));
		const server = model.mcpServers.paotui;
		Object.assign(server, { command: process.execPath, args: [path.join(checkout, "server", "index.mjs")] });
		Object.assign(server.env, {
			COMPUTER_TAKEOVER: bound ? "${user_config.takeover}" : "fallback",
			COMPUTER_MAX_WIDTH: bound ? "${user_config.max_width}" : "811",
			PAOTUI_DATA_DIR: path.join(temp, "original data"),
		});
		delete server.env.PAOTUI_TAKEOVER;
		delete server.env.PAOTUI_MAX_WIDTH;
		if (mcp) {
			write(mcp, "// Keep this comment.\r\n" + JSON.stringify({ mcpServers: { paotui: server, sibling: { command: "keep" } } }) + "\n");
			delete model.mcpServers;
		}
		write(manifest, JSON.stringify(model) + "\n");
		write(settings, JSON.stringify({ enabledPlugins: { "paotui@skills-dir": true }, language: "French",
			pluginConfigs: { "paotui@skills-dir": { options: { takeover: "prefer", max_width: 999 } } },
		}));
		const observe = launch => {
			const { takeover, max_width } = probeClaudeSettings(manifest, settings, { ...env, ...launch }, mcp);
			return [takeover, max_width];
		};
		const check = () => {
			assert.deepEqual(observe({ PAOTUI_TAKEOVER: "refuse", PAOTUI_MAX_WIDTH: "777" }), ["refuse", 777]);
			assert.deepEqual(observe({}), bound ? ["prefer", 999] : ["fallback", 811]);
			assert.deepEqual(observe({ PAOTUI_TAKEOVER: "invalid", PAOTUI_MAX_WIDTH: "invalid" }), ["prefer", 1366]);
		};
		const files = [manifest, settings, ...(mcp ? [mcp] : [])];
		const before = files.map(read);
		check();
		invoke(["install", "claude"]);
		check();
		invoke(["install", "claude"]);
		invoke(["install", "claude"], newerSource(temp, "99.0.0"));
		check();
		invoke(["uninstall", "claude"]);
		assert.deepEqual(files.map(read), before);
		check();
	});
}

test("Claude refuses to select a standalone registration with a different addon and data directory", t => {
	const { configs, env, root, launcher, invoke, temp } = scratch(t);
	const plugin = path.join(configs.claude.dir, "skills", "paotui");
	const manifest = path.join(plugin, ".claude-plugin", "plugin.json"), mcp = path.join(plugin, ".mcp.json");
	const settings = path.join(configs.claude.dir, "settings.json");
	write(manifest, '{"name":"paotui"}\n');
	write(settings, JSON.stringify({ enabledPlugins: { "paotui@skills-dir": true },
		pluginConfigs: { "paotui@skills-dir": { options: { takeover: "refuse", max_width: 777 } } },
	}));
	invoke(["install", "claude"]);
	const server = parse(manifest).mcpServers.paotui;
	Object.assign(server, { args: [path.join(checkout, "server", "index.mjs")] });
	Object.assign(server.env, { PAOTUI_DATA_DIR: path.join(temp, "alternate data"), PAOTUI_NATIVE_FILE: path.join(temp, "alternate.node") });
	write(mcp, JSON.stringify({ mcpServers: { paotui: server, sibling: { command: "keep" } } }));
	const state = path.join(root, "hosts", readdirSync(path.join(root, "hosts")).find(name => name.startsWith("claude-")));
	const files = [settings, manifest, mcp, launcher, state];
	const before = files.map(read);
	for (const [action, source] of [["install", undefined], ["install", newerSource(temp, "99.0.0")], ["uninstall", undefined]]) {
		assert.throws(() => invoke([action, "claude"], source), /cannot safely retire the inline paotui registration/);
		assert.deepEqual(files.map(read), before);
	}
	const { takeover, max_width } = probeClaudeSettings(manifest, settings, env);
	assert.deepEqual([takeover, max_width], ["refuse", 777]);
});

test("Claude leaves an unresolved standalone addon override untouched", t => {
	const { configs, root, invoke } = scratch(t);
	const file = configs.claude.file;
	const direct = { mcpServers: { paotui: {
		command: process.execPath, args: [path.join(checkout, "server", "index.mjs")],
		env: { PAOTUI_NATIVE_FILE: "${PAOTUI_FIXTURE_NATIVE_FILE}", FIXTURE: "keep" },
	}, sibling: { command: "keep" } } };
	const original = JSON.stringify(direct, null, 2) + "\n";
	write(file, original);
	assert.throws(() => invoke(["install", "claude"]), /remove that MCP environment override and rerun install/);
	assert.equal(read(file), original);
	assert.deepEqual(readdirSync(root), []);
});

test("Claude keeps the shared addon and settings when retiring a matching launcher", t => {
	const { configs, env, root, invoke, temp } = scratch(t);
	const dir = configs.claude.dir, plugin = path.join(dir, "skills", "paotui");
	const manifest = path.join(plugin, ".claude-plugin", "plugin.json");
	const mcp = path.join(plugin, ".mcp.json"), settings = path.join(dir, "settings.json");
	const id = "paotui@skills-dir";
	const model = parse(path.join(checkout, ".claude-plugin", "plugin.json"));
	delete model.mcpServers;
	write(manifest, JSON.stringify(model));
	write(settings, JSON.stringify({ enabledPlugins: { [id]: true },
		pluginConfigs: { [id]: { options: { takeover: "refuse", max_width: 777, max_height: 768, image_max_edge: 0 } } },
	}));
	const shared = path.join(root, "data", "settings.json");
	write(shared, '{"call_timeout_ms":88000}\n');
	invoke(["install", "claude"]);
	const server = parse(manifest).mcpServers.paotui;
	const alternate = path.join(temp, "different data");
	write(path.join(alternate, "settings.json"), '{"call_timeout_ms":99000}\n');
	Object.assign(server.env, { PAOTUI_DATA_DIR: alternate, PAOTUI_NATIVE_FILE: path.join(temp, "not selected.node") });
	const original = "// Comment to retain.\n" + JSON.stringify({ mcpServers: { paotui: server, sibling: { command: "keep" } } }) + "\n";
	write(mcp, original);
	const check = file => assert.deepEqual(probeClaudeSettings(manifest, settings, env, file), {
		takeover: "refuse", max_width: 777, max_height: 768, image_max_edge: 0,
		call_timeout_ms: 88000, ax_timeout_ms: 30000, install_timeout_ms: 600000,
	});
	check();
	const upgrade = newerSource(temp, "99.0.0");
	const loader = path.join(upgrade, "server", "native.mjs");
	write(loader, read(loader) + "\n// The addon loader can change without changing the settings dialect.\n");
	invoke(["install", "claude"], upgrade);
	assert.equal(read(mcp), original);
	check(mcp);
	invoke(["uninstall", "claude"]);
	assert.equal(read(mcp), original);
	check(mcp);
});

for (const prefix of ["PAOTUI", "COMPUTER"]) for (const separate of [false, true]) for (const custom of [true, false]) {
	test(`Claude ${custom ? "preserves bound custom defaults" : "does not activate unused saved options"} with ${prefix} in ${separate ? ".mcp.json" : "the manifest"}`, t => {
		const { configs, env, root, invoke, temp } = scratch(t);
		const { dir } = configs.claude;
		const id = "paotui@skills-dir";
		const plugin = path.join(dir, "skills", "paotui");
		const settings = path.join(dir, "settings.json");
		const manifest = path.join(plugin, ".claude-plugin", "plugin.json");
		const mcp = separate ? path.join(plugin, ".mcp.json") : undefined;
		const model = parse(path.join(checkout, ".claude-plugin", "plugin.json"));
		const server = model.mcpServers.paotui;
		server.command = process.execPath;
		server.args = [path.join(checkout, "server", "index.mjs")];
		Object.assign(server.env, { PAOTUI_MAX_HEIGHT: "731", PAOTUI_IMAGE_MAX_EDGE: "800" });
		const values = { takeover: "refuse", max_width: 777 };
		for (const [key, value] of Object.entries(values)) {
			if (custom) model.userConfig[key].default = value;
			else delete server.env[`PAOTUI_${key.toUpperCase()}`];
		}
		Object.assign(env, { [`${prefix}_TAKEOVER`]: custom ? "prefer" : "refuse", [`${prefix}_MAX_WIDTH`]: custom ? "999" : "777" });
		if (mcp) {
			write(mcp, JSON.stringify({ mcpServers: model.mcpServers }) + "\n");
			delete model.mcpServers;
		}
		write(manifest, JSON.stringify(model) + "\n");
		const save = options => write(settings, JSON.stringify({
			enabledPlugins: { [id]: true }, language: "French", ...(options && { pluginConfigs: { [id]: { options } } }),
		}) + "\n");
		save(!custom && { takeover: "prefer", max_width: 999 });
		const observe = () => {
			const { takeover, max_width } = probeClaudeSettings(manifest, settings, env, mcp);
			return { takeover, max_width };
		};
		assert.deepEqual(observe(), values);
		const files = [manifest, ...(mcp ? [mcp] : []), settings];
		if (!custom) {
			const before = files.map(read);
			assert.throws(() => invoke(["install", "claude"]), /install would activate unused paotui options 'takeover', 'max_width'/);
			assert.deepEqual(files.map(read), before);
			assert.deepEqual(readdirSync(root), []);
			assert.deepEqual(observe(), values);
			save();
		}
		const before = files.map(read);
		invoke(["install", "claude"]);
		assert.deepEqual(observe(), values);
		invoke(["install", "claude"], newerSource(temp, "99.0.0"));
		assert.deepEqual(observe(), values);
		if (!custom) save(values);
		invoke(["uninstall", "claude"]);
		assert.deepEqual(observe(), values);
		assert.equal(parse(settings).language, "French");
		if (custom) assert.deepEqual(files.map(read), before);
	});
}

test("Claude does not restore unsupported skills reset values even when literals mask them", t => {
	const { configs, env, invoke } = scratch(t);
	const { dir } = configs.claude;
	const skills = "paotui@skills-dir";
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const original = parse(path.join(checkout, ".claude-plugin", "plugin.json"));
	Object.assign(original.mcpServers.paotui.env, {
		PAOTUI_TAKEOVER: "refuse", PAOTUI_MAX_WIDTH: "777", PAOTUI_MAX_HEIGHT: "768", PAOTUI_IMAGE_MAX_EDGE: "0",
	});
	const manifestText = JSON.stringify(original) + "\n";
	write(manifest, manifestText);
	write(settings, JSON.stringify({ enabledPlugins: { [skills]: true } }));
	invoke(["install", "claude"]);
	write(settings, JSON.stringify({
		enabledPlugins: { [skills]: true }, pluginConfigs: { [skills]: { options: { takeover: "saved", max_width: -1 } } },
	}));
	const { takeover, max_width } = probeClaudeSettings(manifest, settings, env);
	assert.deepEqual([takeover, max_width], ["refuse", 777]);
	invoke(["uninstall", "claude"]);
	assert.equal(read(manifest), manifestText);
	assert.deepEqual(parse(settings).pluginConfigs[skills].options, { takeover, max_width });
});

for (const enable of [false, true]) test(`Claude ${enable ? "keeps activated" : "does not pin disabled"} skills options`, t => {
	const { configs, env, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const skills = "paotui@skills-dir";
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const original = parse(path.join(checkout, ".claude-plugin", "plugin.json"));
	const server = original.mcpServers.paotui;
	server.command = process.execPath;
	server.args = [path.join(checkout, "server", "index.mjs")];
	for (const key of ["takeover", "max_height"]) {
		delete original.userConfig[key];
		delete server.env[`PAOTUI_${key.toUpperCase()}`];
	}
	Object.assign(server.env, { PAOTUI_MAX_WIDTH: "1366", PAOTUI_IMAGE_MAX_EDGE: "0" });
	const policy = { enabledPlugins: { [skills]: false }, pluginConfigs: { [skills]: {
		options: { takeover: "prefer", max_height: 701 },
	} } };
	const manifestText = JSON.stringify(original) + "\n";
	write(manifest, manifestText);
	write(settings, JSON.stringify(policy));
	const observe = () => {
		const { takeover, max_height } = probeClaudeSettings(manifest, settings, { ...env, PAOTUI_TAKEOVER: "prefer", PAOTUI_MAX_HEIGHT: "677" });
		return [takeover, max_height];
	};
	assert.deepEqual(observe(), ["prefer", 677]);
	invoke(["install", "claude"]);
	assert.deepEqual(parse(settings).enabledPlugins, { [skills]: false });
	if (!enable) {
		invoke(["install", "claude"], newerSource(temp, "99.0.0"));
		invoke(["uninstall", "claude"]);
		assert.deepEqual(parse(settings), policy);
		assert.equal(read(manifest), manifestText);
		return;
	}
	policy.enabledPlugins[skills] = true;
	policy.pluginConfigs[skills].options.takeover = "refuse";
	write(settings, JSON.stringify(policy));
	invoke(["install", "claude"], newerSource(temp, "99.0.0"));
	assert.deepEqual(observe(), ["refuse", 701]);
	invoke(["uninstall", "claude"]);
	assert.deepEqual(parse(settings), policy);
	assert.deepEqual(observe(), ["refuse", 701]);
});

test("Claude uninstalls fresh reset options without creating a rollback destination", t => {
	const { configs, root, invoke } = scratch(t);
	const { dir } = configs.claude;
	const skills = "paotui@skills-dir";
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	invoke(["install", "claude"]);
	write(settings, editConfig("json", read(settings), [[["pluginConfigs", skills, "options"], { takeover: "saved", max_width: -1 }]]));
	invoke(["uninstall", "claude"]);
	assert.ok(!existsSync(manifest));
	assert.equal(parse(settings).enabledPlugins?.[skills], undefined);
	assert.deepEqual(readdirSync(path.join(root, "hosts"), { recursive: true }), []);
});

for (const local of [false, true]) test(`Claude uses literal overrides from the active ${local ? "directory" : "cached"} marketplace plugin`, t => {
	const { configs, env, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const legacy = "paotui@paotui";
	const skills = "paotui@skills-dir";
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const registry = path.join(dir, "plugins", "installed_plugins.json");
	const cache = path.join(dir, "plugins", "cache", "paotui", "paotui", "0.11.1");
	const original = JSON.stringify({ enabledPlugins: { [legacy]: true }, pluginConfigs: {
		[legacy]: { options: { takeover: "prefer", max_width: 999 } },
	} }) + "\n";
	const registered = JSON.stringify({ version: 2, plugins: { [legacy]: [{ scope: "user", installPath: cache }] } }) + "\n";
	const dormant = JSON.stringify({ mcpServers: { paotui: {
		command: "old", env: { PAOTUI_TAKEOVER: "prefer", PAOTUI_MAX_WIDTH: "999" },
	} } }) + "\n";
	const literal = { PAOTUI_TAKEOVER: "refuse", [local ? "COMPUTER_MAX_WIDTH" : "PAOTUI_MAX_WIDTH"]: "701" };
	const plugin = env => JSON.stringify({ mcpServers: { paotui: {
		command: process.execPath, args: [path.join(checkout, "server", "index.mjs")], env: {
			PAOTUI_DATA_DIR: path.join(temp, "original data"), PAOTUI_MAX_HEIGHT: "768", PAOTUI_IMAGE_MAX_EDGE: "0", ...env,
		},
	} } });
	write(path.join(cache, ".claude-plugin", "plugin.json"), plugin(local ? { PAOTUI_TAKEOVER: "fallback" } : literal));
	if (local) {
		const marketplace = path.join(temp, "marketplace");
		write(path.join(dir, "plugins", "known_marketplaces.json"), JSON.stringify({
			paotui: { source: { source: "directory", path: marketplace }, installLocation: marketplace },
		}));
		write(path.join(marketplace, ".claude-plugin", "marketplace.json"), '{"plugins":[{"name":"paotui","source":"./plugin"}]}\n');
		write(path.join(marketplace, "plugin", ".mcp.json"), plugin(literal));
		write(manifest, dormant);
	}
	write(settings, original);
	write(registry, registered);
	invoke(["install", "claude"]);
	const check = () => {
		const { takeover, max_width } = probeClaudeSettings(manifest, settings, { ...env, PAOTUI_MAX_WIDTH: "777" });
		assert.deepEqual([takeover, max_width], ["refuse", local ? 777 : 701]);
	};
	check();
	write(settings, editConfig("json", read(settings), [[["pluginConfigs", skills, "options", "max_width"], 811]]));
	check();
	invoke(["install", "claude"], newerSource(temp, "99.0.0"));
	check();
	const localMcp = local && path.join(temp, "marketplace", "plugin", ".mcp.json");
	const localBefore = local && read(localMcp);
	invoke(["uninstall", "claude"]);
	if (local) assert.equal(read(localMcp), localBefore);
	assert.equal(read(registry), registered);
	assert.deepEqual(parse(settings).pluginConfigs[legacy].options, { takeover: "prefer", max_width: 811 });
	if (local) assert.equal(read(manifest), dormant);
	else assert.ok(!existsSync(manifest));
});

test("Claude refuses conflicting options for two disabled identities until the options agree", t => {
	const { configs, root, launcher, env, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const legacy = "paotui@paotui";
	const skills = "paotui@skills-dir";
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const enabledPlugins = { [legacy]: false, [skills]: false };
	const legacyOptions = { takeover: "refuse", max_width: 777 };
	const skillsOptions = { takeover: "prefer", max_width: "777", max_height: 701 };
	const save = () => {
		const text = win(JSON.stringify({ enabledPlugins, pluginConfigs: {
			[legacy]: { options: legacyOptions }, [skills]: { options: skillsOptions },
		} }, null, 2) + "\n");
		write(settings, text);
		return text;
	};
	const conflict = error => [settings, legacy, skills, "conflicting paotui option 'takeover'", "rerun install"]
		.every(text => error.message.includes(text));
	const originalManifest = '{"name":"paotui","mcpServers":{"paotui":{"command":"old"}}}\n';
	write(manifest, originalManifest);
	const conflicting = save();
	assert.throws(() => invoke(["install", "hermes", "claude"]), conflict);
	assert.equal(read(settings), conflicting);
	assert.equal(read(manifest), originalManifest);
	assert.deepEqual(readdirSync(root), []);
	assert.ok(!existsSync(configs.hermes.dir));
	skillsOptions.takeover = "refuse";
	const compatible = save();
	const data = path.join(dir, "plugins", "data", "paotui-paotui", "settings.json");
	write(data, '{"takeover":"fallback","max_width":888,"max_height":799}\n');
	invoke(["install", "claude"]);
	const installed = read(manifest);
	const verify = () => {
		const { takeover, max_width, max_height } = probeClaudeSettings(manifest, settings, env);
		assert.deepEqual([takeover, max_width, max_height], ["refuse", 777, 701]);
		assert.deepEqual(parse(settings), { ...JSON.parse(compatible), enabledPlugins: { [skills]: false } });
	};
	verify();
	assert.equal(invoke(["install", "claude"])[0], "claude: already configured");
	const replacement = newerSource(temp, "99.0.0");
	skillsOptions.takeover = "prefer";
	save();
	const installedVersion = probeVersion(launcher, env);
	assert.throws(() => invoke(["install", "claude"], replacement), conflict);
	assert.equal(read(manifest), installed);
	assert.equal(probeVersion(launcher, env), installedVersion);
	assert.equal(read(settings), conflicting);
	skillsOptions.takeover = "refuse";
	save();
	invoke(["install", "claude"], replacement);
	assert.equal(probeVersion(launcher, env), "99.0.0");
	verify();
	invoke(["uninstall", "claude"]);
	assert.equal(read(settings), compatible);
	assert.equal(read(manifest), originalManifest);
});

test("Claude refuses incompatible saved data for two disabled plugins before writing", t => {
	const { configs, invoke, launcher } = scratch(t);
	const { dir } = configs.claude;
	const settings = path.join(dir, "settings.json");
	const original = '{"enabledPlugins":{"paotui@paotui":false,"paotui@skills-dir":false}}\n';
	const legacy = path.join(dir, "plugins", "data", "paotui-paotui", "settings.json");
	const skills = path.join(dir, "plugins", "data", "paotui-skills-dir", "settings.json");
	write(settings, original);
	write(legacy, '{"takeover":"refuse","max_width":777}\n');
	write(skills, '{"takeover":"prefer"}\n');
	assert.throws(() => invoke(["install", "hermes", "claude"]), error =>
		error.message.includes("Conflicting paotui setting 'takeover'") && error.message.includes(legacy) && error.message.includes(skills));
	assert.equal(read(settings), original);
	assert.ok(!existsSync(launcher));
	assert.ok(!existsSync(configs.hermes.dir));
	write(skills, '{"takeover":"refuse"}\n');
	invoke(["install", "claude"]);
	assert.deepEqual(parse(settings).enabledPlugins, { "paotui@skills-dir": false });
});

for (const [legacy, skills] of [[true, false], [false, true], [true, true]]) test(`Claude refuses competing plugin preferences ${legacy}/${skills}`, t => {
	const { configs, launcher, invoke, root } = scratch(t);
	const settings = path.join(configs.claude.dir, "settings.json");
	const original = JSON.stringify({ enabledPlugins: { "paotui@paotui": legacy, "paotui@skills-dir": skills } });
	write(settings, original);
	assert.throws(() => invoke(["install", "hermes", "claude"]), error =>
		error.message.includes(settings) && error.message.includes("conflicting preferences") && error.message.includes("rerun install"));
	assert.equal(read(settings), original);
	assert.ok(!existsSync(launcher));
	assert.ok(!existsSync(configs.hermes.dir));
	assert.deepEqual(readdirSync(root), []);
});

for (const legacy of [true, undefined]) test(`Claude keeps user changes to a managed ${legacy ? "migrated" : "fresh"} plugin preference`, t => {
	const { configs, invoke, temp } = scratch(t);
	const { dir } = configs.claude;
	const settings = path.join(dir, "settings.json");
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const id = "paotui@skills-dir";
	if (legacy) write(settings, JSON.stringify({ enabledPlugins: { "paotui@paotui": true } }));
	invoke(["install", "claude"]);
	assert.equal(parse(settings).enabledPlugins[id], true);
	assert.equal(parse(settings).enabledPlugins["paotui@paotui"], undefined);
	const removed = editConfig("json", read(settings), [[["enabledPlugins", id], undefined, "delete"]]);
	write(settings, removed);
	invoke(["install", "claude"], newerSource(temp, "99.0.0"));
	assert.equal(read(settings), removed);
	assert.equal(parse(manifest).version, "99.0.0");
	for (const enabled of [false, true]) {
		const changed = editConfig("json", read(settings), [[["enabledPlugins", id], enabled]]);
		write(settings, changed);
		invoke(["install", "claude"]);
		assert.equal(read(settings), changed);
	}
});

for (const [initial, transitions] of [[true, [false]], [true, [false, true]], [true, [false, undefined]],
	[false, [true]], [false, [true, false]], [false, [true, undefined]]]) for (const upgrade of [false, true]) {
	test(`Claude uninstall returns legacy ${initial} → ${transitions.map(flag => flag ?? "default").join(" → ")} ${upgrade ? "after upgrade" : "directly"}`, t => {
		const { configs, invoke, temp } = scratch(t);
		const { dir } = configs.claude;
		const settings = path.join(dir, "settings.json");
		const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
		const legacy = ["enabledPlugins", "paotui@paotui"], skills = ["enabledPlugins", "paotui@skills-dir"];
		write(settings, JSON.stringify({ enabledPlugins: { [legacy[1]]: initial, "other@market": false } }, null, 2) + "\n");
		invoke(["install", "claude"]);
		assert.equal(parse(settings).enabledPlugins[skills[1]], initial);
		for (const enabled of transitions) {
			const edits = [[skills, enabled, enabled === undefined ? "delete" : "set"]];
			write(settings, editConfig("json", read(settings), edits));
		}
		const footer = "// Keep the later settings comment.\n";
		const live = editConfig("json", read(settings), [[["otherSetting"], { keep: true }]]) + footer;
		write(settings, live);
		if (upgrade) {
			const source = newerSource(temp, "99.0.0");
			invoke(["install", "claude"], source);
			assert.equal(parse(manifest).version, "99.0.0");
			invoke(["install", "claude"], source);
			assert.equal(read(settings), live);
		}
		invoke(["uninstall", "claude"]);
		assert.deepEqual(parse(settings), {
			enabledPlugins: { [legacy[1]]: transitions.at(-1) !== false, "other@market": false },
			otherSetting: { keep: true },
		});
		assert.ok(read(settings).endsWith(footer));
		assert.ok(!existsSync(manifest));
	});
}

test("Claude uninstall corrects a previously rebased disablement without re-enabling the legacy plugin", t => {
	const { configs, invoke, root } = scratch(t);
	const settings = path.join(configs.claude.dir, "settings.json");
	const skills = ["enabledPlugins", "paotui@skills-dir"];
	write(settings, '{"enabledPlugins":{"paotui@paotui":true,"other@market":true}}\n');
	invoke(["install", "claude"]);
	const scopes = path.join(root, "hosts");
	const state = path.join(scopes, readdirSync(scopes).find(file => file.startsWith("claude-")));
	const history = JSON.parse(read(state));
	const record = history.find(([file]) => file === settings)[1];
	// Model the prior upgrade's persisted snapshot, which copied the new
	// disablement into the original settings but left the old identity true.
	record.before = editConfig("json", record.before, [[skills, false]]);
	record.after = editConfig("json", record.after, [[skills, false]]);
	write(state, JSON.stringify(history));
	write(settings, record.after);
	invoke(["uninstall", "claude"]);
	assert.deepEqual(parse(settings).enabledPlugins, { "paotui@paotui": false, "other@market": true });
});

for (const [initial, enabled] of [[true, true], [true, false], [false, true], [false, false], [false, undefined]]) test(`Claude replaces old legacy flag ${initial} when the replacement is ${enabled ?? "unset"}`, t => {
	const { configs, invoke, root, temp } = scratch(t);
	const settings = path.join(configs.claude.dir, "settings.json");
	const legacy = ["enabledPlugins", "paotui@paotui"], skills = ["enabledPlugins", "paotui@skills-dir"];
	write(settings, JSON.stringify({ enabledPlugins: { [legacy[1]]: initial, "other@market": false } }) + "\n");
	invoke(["install", "claude"]);
	// Earlier installers recorded the migrated key as false instead of removing it.
	const scopes = path.join(root, "hosts");
	const state = path.join(scopes, readdirSync(scopes).find(file => file.startsWith("claude-")));
	const history = JSON.parse(read(state));
	const record = history.find(([file]) => file === settings)[1];
	record.after = editConfig("json", record.after, [[legacy, false]]);
	write(state, JSON.stringify(history));
	write(settings, editConfig("json", record.after, [[skills, enabled, enabled === undefined ? "delete" : "set"]]));
	invoke(["install", "claude"], newerSource(temp, "99.0.0"));
	assert.deepEqual(parse(settings).enabledPlugins, { [skills[1]]: enabled ?? false, "other@market": false });
	invoke(["uninstall", "claude"]);
	assert.deepEqual(parse(settings).enabledPlugins, { [legacy[1]]: enabled ?? false, "other@market": false });
});

for (const endpoint of ["stdio", "serverUrl", "url", "httpUrl"]) test(`Antigravity keeps direct ${endpoint} settings and its existing permission namespace`, t => {
	const { configs, launcher, invoke, temp, env } = scratch(t);
	const { dir, file } = configs.agy;
	const plugin = path.join(dir, "plugins", "paotui");
	const settings = path.join(env.HOME, ".gemini", "antigravity-cli", "settings.json");
	const policyText = win(JSON.stringify({ permissions: { deny: ["mcp(paotui/click)"] } }, null, 2) + "\n");
	const options = {
		disabled: true, enabledTools: ["list_windows"], disabledTools: ["click", "type_text"],
		cwd: temp, timeoutSeconds: 37, tools: { list_windows: { eager: true } },
		env: { PAOTUI_TAKEOVER: "refuse", CUSTOM_SETTING: "fixture" },
	};
	const transport = endpoint === "stdio" ? { command: "node", args: ["old.mjs"] } : {
		type: "http", [endpoint]: "http://127.0.0.1:9/mcp", headers: { "X-Fixture": "test only" },
		...(endpoint === "url" ? { oauth: { clientId: "fixture-client" } } : { authProviderType: "google_credentials" }),
	};
	const unrelated = { command: "other" };
	const original = win(JSON.stringify({ mcpServers: { paotui: { ...transport, ...options }, unrelated } }, null, 2) + "\n");
	write(file, original);
	write(settings, policyText);
	invoke(["install", "agy"]);
	assert.deepEqual(parse(file), { mcpServers: { paotui: { ...options, command: process.execPath, args: [launcher] }, unrelated } });
	assert.equal(read(settings), policyText);
	assert.ok(!existsSync(path.join(plugin, "mcp_config.json")), "guidance must not expose a second MCP server");
	assert.match(read(path.join(plugin, "rules", "AGENTS.md")), /paotui/);
	const installed = read(file);
	assert.equal(invoke(["install", "agy"])[0], "agy: already configured");
	assert.equal(read(file), installed);
	invoke(["uninstall", "agy"]);
	assert.equal(read(file), original);
	assert.equal(read(settings), policyText);
	assert.ok(!existsSync(path.join(plugin, "plugin.json")));
});

for (const collision of ["Claude manifest", "Claude MCP file", "Claude marketplace", "Antigravity plugin"]) test(`install refuses a direct server alongside a ${collision} registration without writing`, t => {
	const { configs, root, invoke } = scratch(t);
	const isClaude = collision.startsWith("Claude");
	const host = isClaude ? "claude" : "agy";
	const { dir, file } = configs[host];
	const claudePlugin = path.join(dir, "skills", "paotui");
	const other = {
		"Claude manifest": path.join(claudePlugin, ".claude-plugin", "plugin.json"),
		"Claude MCP file": path.join(claudePlugin, ".mcp.json"),
		"Claude marketplace": path.join(dir, "settings.json"),
		"Antigravity plugin": path.join(dir, "plugins", "paotui", "mcp_config.json"),
	}[collision];
	const directText = '{"mcpServers":{"paotui":{"command":"restricted","env":{"PAOTUI_TAKEOVER":"refuse"}}}}\n';
	const otherText = collision === "Claude marketplace" ? '{"enabledPlugins":{"paotui@paotui":true}}\n'
		: '{"mcpServers":{"paotui":{"command":"conflicting"}}}\n';
	write(file, directText);
	write(other, otherText);
	assert.throws(() => invoke(["install", "omp", host]), error =>
		error.message.includes(file) && error.message.includes(other) &&
		error.message.includes("different MCP permission namespaces") && error.message.includes("rerun install"));
	assert.equal(read(file), directText);
	assert.equal(read(other), otherText);
	assert.ok(!existsSync(configs.omp.dir));
	assert.deepEqual(readdirSync(root), []);
});

test("Claude keeps compatible options on an existing bundled server", t => {
	const { configs, env, launcher, invoke } = scratch(t);
	const { dir, file } = configs.claude;
	const manifest = path.join(dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const settings = path.join(dir, "settings.json");
	const policyText = '{"enabledPlugins":{"paotui@skills-dir":true},"pluginConfigs":{"paotui@skills-dir":{"options":{"takeover":"prefer"}}}}\n';
	const options = { env: {
		PAOTUI_TAKEOVER: "refuse", PAOTUI_MAX_WIDTH: "1366", PAOTUI_MAX_HEIGHT: "768", PAOTUI_IMAGE_MAX_EDGE: "0", CUSTOM_SETTING: "fixture",
	}, alwaysLoad: true };
	const unrelated = { command: "other" };
	const original = win(JSON.stringify({ name: "paotui", mcpServers: {
		paotui: { type: "http", url: "http://127.0.0.1:9/mcp", headersHelper: "fixture-not-executed", ...options },
		unrelated,
	} }, null, 2) + "\n");
	write(manifest, original);
	write(settings, policyText);
	invoke(["install", "claude"]);
	const { paotui, ...siblings } = parse(manifest).mcpServers;
	const { env: serverEnv, ...registration } = paotui;
	assert.deepEqual(registration, { alwaysLoad: true, type: "stdio", command: process.execPath, args: [launcher] });
	assert.deepEqual(siblings, { unrelated });
	assert.equal(serverEnv.CUSTOM_SETTING, "fixture");
	assert.equal(probeClaudeSettings(manifest, settings, env).takeover, "refuse");
	assert.equal(read(settings), policyText);
	assert.ok(!existsSync(file));
	invoke(["uninstall", "claude"]);
	assert.equal(read(manifest), original);
});

for (const endpoint of ["serverUrl", "url", "httpUrl"]) test(`Antigravity migrates a bundled ${endpoint} entry to stdio and restores it`, t => {
	const { configs, launcher, invoke } = scratch(t);
	const { dir, file } = configs.agy;
	const bundled = path.join(dir, "plugins", "paotui", "mcp_config.json");
	const options = {
		timeoutSeconds: 37, disabled: true, enabledTools: ["capabilities"], disabledTools: ["click"],
		tools: { capabilities: { eager: true } },
	};
	const auth = endpoint === "url" ? { oauth: { clientId: "fixture-client" } } : { authProviderType: "google_credentials" };
	const unrelated = { serverUrl: "http://127.0.0.1:9/other", timeoutSeconds: 11 };
	const original = win(JSON.stringify({ mcpServers: {
		paotui: { [endpoint]: "http://127.0.0.1:9/mcp", headers: { "X-Fixture": "keep on restoration" }, ...auth, ...options },
		unrelated,
	} }, null, 2) + "\n");
	write(bundled, original);
	invoke(["install", "agy"]);
	assert.deepEqual(parse(bundled), { mcpServers: { paotui: { ...options, command: process.execPath, args: [launcher] }, unrelated } });
	assert.ok(!existsSync(file), "the server remains bundled in the plugin");
	const installed = read(bundled);
	const reinstall = invoke(["install", "agy"]);
	assert.equal(reinstall[0], "agy: already configured");
	assert.ok(!reinstall.some(line => line.startsWith("Backup:")));
	assert.equal(read(bundled), installed);
	invoke(["uninstall", "agy"]);
	assert.equal(read(bundled), original);
});

for (const scope of ["direct", "bundled"]) test(`Antigravity keeps later disablement when uninstalling an upgraded ${scope} server`, t => {
	const { configs, invoke, temp } = scratch(t);
	const { dir, file } = configs.agy;
	const server = scope === "direct" ? file : path.join(dir, "plugins", "paotui", "mcp_config.json");
	const original = { mcpServers: { paotui: { command: "old", args: ["old.mjs"] }, review: { command: "keep" } } };
	write(server, JSON.stringify(original));
	invoke(["install", "agy"]);
	const keys = ["mcpServers", "paotui", "disabled"];
	const disabled = editConfig("json", read(server), [[keys, true]]);
	write(server, disabled);
	invoke(["install", "agy"], newerSource(temp, "99.0.0"));
	assert.equal(read(server), disabled);
	invoke(["uninstall", "agy"]);
	original.mcpServers.paotui.disabled = true;
	assert.deepEqual(parse(server), original);
});

test("install retains OMP environment, working directory and client timeout", t => {
	const { configs, launcher, temp, invoke } = scratch(t);
	const { file } = configs.omp;
	const before = {
		type: "stdio", command: "node", args: ["old.mjs"], env: { PAOTUI_TAKEOVER: "refuse", PAOTUI_MAX_WIDTH: "811" },
		cwd: temp, timeout: 41000, requestIdFormat: "string", instructions: false,
	};
	const original = `{"mcpServers":{"paotui":${JSON.stringify(before)}}}\n`;
	write(file, original);
	invoke(["install", "omp"]);
	assert.deepEqual(parse(file).mcpServers.paotui, { ...before, command: process.execPath, args: [launcher] });
	invoke(["uninstall", "omp"]);
	assert.equal(read(file), original);
});

for (const version of [1, 2]) test(`OpenCode ${version} keeps its configuration shape, options and unrelated entries`, t => {
	const { configs, launcher, root, temp, invoke } = scratch(t);
	const { file } = configs.opencode;
	const server = {
		type: "local", command: ["node", "old.mjs"], environment: { PAOTUI_TAKEOVER: "refuse", PAOTUI_MAX_WIDTH: "822" },
		cwd: temp, codemode: false,
		...(version === 1 ? { enabled: false, timeout: 42000 } : { disabled: true, timeout: { startup: 30000, execution: 42000 } }),
	};
	const other = { type: "remote", url: "http://127.0.0.1:9" };
	const pluginKey = version === 1 ? "plugin" : "plugins";
	const config = { [pluginKey]: ["file:///unrelated-plugin.js"], mcp: {
		review: other,
		...(version === 1 ? { paotui: server } : { servers: { paotui: server } }),
	} };
	const original = `// Keep this comment.\n${JSON.stringify(config, null, "\t")}\n`;
	write(file, original);
	invoke(["install", "opencode"]);
	const after = parse(file);
	assert.deepEqual(version === 1 ? after.mcp.paotui : after.mcp.servers.paotui,
		{ ...server, command: [process.execPath, launcher] });
	if (version === 1) assert.equal(after.mcp.servers, undefined);
	assert.deepEqual(after.mcp.review, other);
	assert.deepEqual(after[pluginKey], [...config[pluginKey], pathToFileURL(path.join(root, "packages", "opencode", "paotui")).href]);
	assert.match(read(file), /^\/\/ Keep this comment\./);
	invoke(["uninstall", "opencode"]);
	assert.equal(read(file), original);
});

const availabilityFixtures = [
	["Codex", "codex", "toml", "[mcp_servers.paotui]\ncommand = \"old\"\n", ["mcp_servers", "paotui"], ["enabled"], false, true],
	["OMP list", "omp", "json", '{"mcpServers":{"paotui":{"command":"old"}}}\n', ["mcpServers", "paotui"], ["disabledServers"], ["paotui", "keep"], ["keep"]],
	["OMP flag", "omp", "json", '{"mcpServers":{"paotui":{"command":"old"}}}\n', ["mcpServers", "paotui"], ["enabled"], false, true],
	["OpenCode 1", "opencode", "json", '{"mcp":{"paotui":{"type":"local","command":["old"]}}}\n', ["mcp", "paotui"], ["enabled"], false, true],
	["OpenCode 2", "opencode", "json", '{"plugins":[],"mcp":{"servers":{"paotui":{"type":"local","command":["old"]}}}}\n', ["mcp", "servers", "paotui"], ["disabled"], true, false],
	["Hermes", "hermes", "yaml", "mcp_servers:\n  paotui:\n    command: old\n", ["mcp_servers", "paotui"], ["enabled"], false, true],
];

for (const [label, host, format, seed, server, flag, off, on] of availabilityFixtures) {
	const keys = flag[0] === "disabledServers" ? flag : [...server, ...flag];
	const get = (config, path) => path.reduce((value, key) => value?.[key], config);
	const configured = (text, value) => editConfig(format, text, [[keys, value]]);
	const command = launcher => host === "opencode" ? [process.execPath, launcher] : process.execPath;
	test(`${label} migrates an existing disabled server without turning it on`, t => {
		const { configs, launcher, invoke, temp } = scratch(t);
		const { file } = configs[host];
		const original = configured(seed, off);
		write(file, original);
		assert.throws(() => invoke(["install", "agy", host, "--exclusive"]), /paotui is disabled; rerun install without --exclusive/);
		assert.equal(read(file), original);
		assert.ok(!existsSync(configs.agy.dir));
		assert.ok(!existsSync(launcher));
		invoke(["install", host]);
		assert.deepEqual(get(parse(file, format), keys), off);
		assert.deepEqual(get(parse(file, format), [...server, "command"]), command(launcher));
		write(file, configured(read(file), on));
		invoke(["install", host, "--exclusive"], newerSource(temp, "99.0.0"));
		assert.deepEqual(get(parse(file, format), keys), on);
		invoke(["uninstall", host]);
		const expected = configured(original, on);
		assert.deepEqual(parse(file, format), format === "json" ? JSON.parse(expected) : readConfig(format, expected));
	});

	test(`${label} honours a disablement added after install without accepting other overlapping edits`, t => {
		const { configs, env, launcher, invoke, temp } = scratch(t);
		const { file } = configs[host];
		if (label === "OpenCode 2") write(file, '{"plugins":[],"mcp":{"servers":{}}}\n');
		const version = JSON.parse(read(path.join(checkout, "package.json"))).version;
		invoke(["install", host, "--exclusive"]);
		assert.deepEqual(get(parse(file, format), [...server, "command"]), command(launcher));
		const disabled = configured(read(file), off);
		write(file, disabled);
		const source = newerSource(temp, "99.0.0");
		assert.throws(() => invoke(["install", host, "--exclusive"], source), /paotui is disabled; rerun install without --exclusive/);
		assert.equal(read(file), disabled);
		assert.equal(probeVersion(launcher, env), version);
		invoke(["install", host], source);
		assert.equal(read(file), disabled);
		assert.equal(probeVersion(launcher, env), "99.0.0");
		const changed = editConfig(format, disabled, [[[...server, "command"], host === "opencode" ? ["other"] : "other"]]);
		write(file, changed);
		assert.throws(() => invoke(["install", host], source), /changes overlap paotui's edits/);
		assert.equal(read(file), changed);
		write(file, disabled);
		invoke(["uninstall", host]);
		const restored = existsSync(file) ? parse(file, format) : {};
		assert.equal(get(restored, server), undefined);
		if (keys === flag) assert.deepEqual(get(restored, keys), off);
	});
}

for (const style of ["block", "flow"]) for (const boundary of ["sibling", "eof"]) test(`Hermes round-trips ${style} args at ${boundary} with CRLF and comments`, t => {
	const { configs, launcher, invoke } = scratch(t);
	const { file } = configs.hermes;
	const first = "    args:\n      - old # Keep the first note.";
	const args = style === "flow" ? '    args: [old, # Keep the first note.\n      old-extra # Keep the final note.\n    ]'
		: boundary === "eof" ? first : `${first}\n      - old-extra # Keep the final note.`;
	const sibling = boundary === "sibling" ? "\n    enabled: false # Keep the sibling note.\n" : "";
	const original = win(`plugins: {enabled: [paotui]}\nmcp_servers:\n  paotui:\n    command: old\n${args}${sibling}`);
	write(file, original);
	invoke(["install", "hermes"]);
	const migrated = read(file);
	assert.deepEqual(parse(file, "yaml").mcp_servers.paotui.args, [launcher]);
	assert.ok(migrated.includes("# Keep the first note."));
	if (args !== first) assert.ok(migrated.includes("# Keep the final note."));
	assert.ok(!migrated.replaceAll("\r\n", "").includes("\n"), migrated);
	if (style === "block") assert.match(migrated, /args:\r\n {6}- /);
	if (boundary === "sibling") assert.match(migrated, /^ {4}enabled: false # Keep the sibling note\.\r$/m);
	const footer = "\r\n# Keep the later footer.\r\n";
	write(file, migrated + footer);
	invoke(["uninstall", "hermes"]);
	assert.equal(read(file), original + footer);
});

for (const scope of ["flow args", "block args", "whole server"]) test(`Hermes detaches shared ${scope} without changing sibling values`, t => {
	const { configs, launcher, invoke } = scratch(t);
	const { file } = configs.hermes;
	const args = scope === "block args" ? "    args: &shared\n      - old.mjs # original args" : "    args: &shared [old.mjs] # original args";
	const entries = scope === "whole server"
		? `  paotui: &shared {command: node, args: [old.mjs], enabled: false} # original server
  sibling_a: *shared # first reference
  sibling_b: {<<: *shared, args: [own.mjs]} # local arguments`
		: `  paotui:\n    command: node\n${args}
  sibling_a: {command: node, args: *shared} # first reference
  sibling_b: {command: node, args: *shared, timeout: 52} # local timeout`;
	const original = win(`plugins: {enabled: [paotui]}
mcp_servers:
${entries}
  unaffected: {command: node, args: &other [another.mjs]}
  unaffected_alias: {command: node, args: *other} # unrelated alias
`);
	write(file, original);
	const before = parse(file, "yaml").mcp_servers;
	invoke(["install", "hermes"]);
	const installed = read(file);
	const after = parse(file, "yaml").mcp_servers;
	assert.deepEqual(after.paotui, { ...before.paotui, command: process.execPath, args: [launcher] });
	for (const name of ["sibling_a", "sibling_b", "unaffected", "unaffected_alias"]) assert.deepEqual(after[name], before[name]);
	assert.match(installed, /sibling_b: .*?\*shared/);
	assert.match(installed, /unaffected_alias: \{command: node, args: \*other\} # unrelated alias/);
	for (const comment of original.match(/#[^\r\n]+/g)) assert.ok(installed.includes(comment), comment);
	invoke(["install", "hermes"]);
	assert.equal(read(file), installed);
	const footer = "\r\n# Keep the later footer.\r\n";
	write(file, installed + footer);
	invoke(["uninstall", "hermes"]);
	assert.equal(read(file), original + footer);
});

test("Hermes detaches incoming registration and argument aliases at their use sites", t => {
	const { configs, launcher, invoke } = scratch(t);
	const { file } = configs.hermes;
	const original = `defaults: &server {command: node, args: &args [old.mjs], timeout: 52}
mcp_servers:
  paotui: *server # replace only this reference
  sibling: *server
  other: {command: node, args: *args}
`;
	write(file, original);
	const before = parse(file, "yaml");
	invoke(["install", "hermes"]);
	const after = parse(file, "yaml");
	assert.deepEqual(after.mcp_servers.paotui, { command: process.execPath, args: [launcher], timeout: 52 });
	assert.deepEqual(after.defaults, before.defaults);
	assert.deepEqual(after.mcp_servers.sibling, before.mcp_servers.sibling);
	assert.deepEqual(after.mcp_servers.other, before.mcp_servers.other);
	assert.match(read(file), /sibling: \*server\n {2}other: \{command: node, args: \*args\}/);
	assert.match(read(file), /# replace only this reference/);
	invoke(["uninstall", "hermes"]);
	assert.equal(read(file), original);
});

for (const flag of ["false", "no"]) test(`Hermes respects inherited enabled: ${flag} and migrates inherited environment`, t => {
	const { configs, launcher, invoke, root, temp } = scratch(t);
	const { file } = configs.hermes;
	const data = path.join(temp, "old settings");
	write(path.join(data, "settings.json"), '{"max_width":888}\n');
	const original = `defaults: &base
  enabled: ${flag}
  command: node
  env: {PAOTUI_DATA_DIR: ${JSON.stringify(data)}, KEEP: sample}
mcp_servers:
  paotui:
    <<: *base
    args: [old.mjs]
  sibling: {<<: *base, args: [sibling.mjs]}
`;
	write(file, original);
	assert.throws(() => invoke(["install", "hermes", "--exclusive"]), /paotui is disabled; rerun install without --exclusive/);
	assert.equal(read(file), original);
	assert.ok(!existsSync(launcher));
	const before = readConfig("yaml", original, "1.1");
	invoke(["install", "hermes"]);
	const after = readConfig("yaml", read(file), "1.1");
	assert.deepEqual(after.mcp_servers.paotui, { ...before.mcp_servers.paotui, command: process.execPath, args: [launcher] });
	assert.deepEqual(after.mcp_servers.sibling, before.mcp_servers.sibling);
	assert.deepEqual(parse(path.join(root, "data", "settings.json")), { max_width: 888 });
	invoke(["uninstall", "hermes"]);
	assert.equal(read(file), original);
});

for (const [name, original] of [
	["inherited root server table", "defaults: &base {mcp_servers: {sibling: {command: node, args: [other.mjs]}}}\n<<: *base\n"],
	["inherited registration", "defaults: &base {paotui: {command: node, env: {KEEP: sample}}, sibling: {command: node}}\nmcp_servers: {<<: *base}\n"],
	["inherited plugin list", "defaults: &base {enabled: [other-addon]}\nplugins: {<<: *base}\n"],
	["inherited URL", "defaults: &base {url: 'http://127.0.0.1:9/old'}\nmcp_servers: {paotui: {<<: *base}}\n"],
	["inherited URL behind a local override", "defaults: &base {url: 'http://127.0.0.1:9/old'}\nmcp_servers: {paotui: {<<: *base, url: 'http://127.0.0.1:9/explicit'}}\n"],
	["shared mapping containing an alias", "defaults: &env {KEEP: sample}\nmcp_servers: {paotui: &server {command: node, env: *env}, sibling: *server}\n"],
]) test(`Hermes refuses an unsafe edit to ${name} before writing`, t => {
	const { configs, invoke, root } = scratch(t);
	const { file } = configs.hermes;
	write(file, original);
	assert.throws(() => invoke(["install", "omp", "hermes"]), /Cannot edit .*expand the YAML alias or merge into explicit values and retry/);
	assert.equal(read(file), original);
	assert.ok(!existsSync(configs.omp.dir));
	assert.deepEqual(readdirSync(root), []);
});

for (const scope of ["command alias", "server merge"]) test(`Hermes uninstall keeps the effective command of a later sibling ${scope}`, t => {
	const { configs, invoke } = scratch(t);
	const { file } = configs.hermes;
	write(file, "plugins: {enabled: [paotui]}\nmcp_servers:\n  paotui:\n    command: old-adapter\n    args: [old.mjs]\n");
	invoke(["install", "hermes"]);
	const installed = read(file);
	const live = scope === "command alias"
		? installed.replace("    command:", "    command: &live") + "  sibling: {command: *live, args: [other.mjs]} # later sibling\n"
		: installed.replace("  paotui:", "  paotui: &live") + "  sibling: {<<: *live, args: [other.mjs]} # later sibling\n";
	write(file, live);
	const sibling = parse(file, "yaml").mcp_servers.sibling;
	assert.equal(sibling.command, process.execPath);
	invoke(["uninstall", "hermes"]);
	assert.deepEqual(parse(file, "yaml").mcp_servers, { paotui: { command: "old-adapter", args: ["old.mjs"] }, sibling });
	assert.match(read(file), /# later sibling/);
});

test("Hermes refuses uninstall when detachment would break a later sibling's alias chain", t => {
	const { configs, invoke } = scratch(t);
	const { file } = configs.hermes;
	const original = "defaults: &env {KEEP: sample}\nplugins: {enabled: [paotui]}\nmcp_servers:\n  paotui:\n    command: old\n    env: *env\n";
	write(file, original);
	invoke(["install", "hermes"]);
	const live = read(file).replace("  paotui:", "  paotui: &live") + "  sibling: *live # later sibling\n";
	write(file, live);
	assert.throws(() => invoke(["uninstall", "hermes"]), /Cannot edit .*expand the YAML alias or merge into explicit values and retry/);
	assert.equal(read(file), live);
	assert.ok(existsSync(path.join(configs.hermes.dir, "plugins", "paotui", "plugin.yaml")));
});

test("install keeps effective cache and plugin settings without copying other files", t => {
	const { env, root, configs, invoke } = scratch(t);
	const cache = path.join(env.HOME, ".cache", "paotui");
	const oldCache = '{"takeover":"refuse","max_width":777,"unrecognised":"fixture only"}\n';
	const plugin = path.join(configs.claude.dir, "plugins", "data", "paotui-paotui", "settings.json");
	write(path.join(cache, "settings.json"), oldCache);
	write(path.join(cache, "auth-fixture.json"), '{"fixture":true}\n');
	write(path.join(env.HOME, ".cache", "claude-computer", "settings.json"), '{"takeover":"prefer"}\n');
	write(plugin, '{"max_height":666}\n');
	invoke(["install", "claude", "hermes"]);
	const data = path.join(root, "data", "settings.json");
	assert.deepEqual(JSON.parse(read(data)), { takeover: "refuse", max_width: 777, max_height: 666 });
	assert.deepEqual(readdirSync(path.dirname(data)), ["settings.json"]);
	assert.equal(read(path.join(cache, "settings.json")), oldCache);
	const manifest = path.join(configs.claude.dir, "skills", "paotui", ".claude-plugin", "plugin.json");
	const settings = path.join(configs.claude.dir, "settings.json");
	const effective = () => probeClaudeSettings(manifest, settings, env);
	assert.equal(effective().takeover, "refuse");
	write(data, '{"takeover":"refuse","max_width":778,"max_height":666}\n');
	invoke(["install", "claude", "hermes"]);
	invoke(["uninstall", "hermes"]);
	assert.equal(JSON.parse(read(data)).max_width, 778);
	assert.equal(effective().max_width, 778);
});

test("install refuses conflicting settings before changing either host or the release", t => {
	const { env, temp, root, launcher, configs, invoke } = scratch(t);
	const oldData = path.join(temp, "Other Data");
	const cache = path.join(env.HOME, ".cache", "claude-computer", "settings.json");
	const oldOmp = JSON.stringify({ mcpServers: { paotui: { command: "node", env: { PAOTUI_DATA_DIR: oldData } } } });
	const oldHermes = "# Hermes\nmcp_servers: {}\n";
	write(cache, '{"takeover":"refuse"}\n');
	write(path.join(oldData, "settings.json"), '{"takeover":"prefer"}\n');
	write(configs.omp.file, oldOmp);
	write(configs.hermes.file, oldHermes);
	assert.throws(() => invoke(["install", "omp", "hermes", "--exclusive"]), error =>
		error.message.includes("Conflicting paotui setting 'takeover'") && error.message.includes(cache) &&
		error.message.includes(oldData) && error.message.includes("rerun install"));
	assert.equal(read(configs.omp.file), oldOmp);
	assert.equal(read(configs.hermes.file), oldHermes);
	for (const file of [launcher, path.join(root, "data"), path.join(root, "backups"), configs.omp.plugins]) {
		assert.ok(!existsSync(file), file);
	}
	write(path.join(oldData, "settings.json"), '{"takeover":"refuse","ax_timeout_ms":1200}\n');
	invoke(["install", "omp", "hermes"]);
	assert.deepEqual(JSON.parse(read(path.join(root, "data", "settings.json"))), { takeover: "refuse", ax_timeout_ms: 1200 });
});

test("Hermes uninstall retains unrelated YAML changes and a footer after an unterminated original line", t => {
	const { configs, invoke } = scratch(t);
	const { file } = configs.hermes;
	const original = "# Hermes\nunrelated: original\nmcp_servers:\n  paotui:\n    url: http://127.0.0.1:9";
	write(file, win(original));
	invoke(["install", "hermes", "--exclusive"]);
	const footer = "# Unrelated settings added after installation.\r\n";
	write(file, read(file).replace("unrelated: original", "unrelated: changed") + footer);
	invoke(["uninstall", "hermes"]);
	assert.equal(read(file), `${win(original.replace("unrelated: original", "unrelated: changed"))}\r\n${footer}`);
});

test("Hermes uninstall keeps siblings added to a formerly null MCP mapping", t => {
	const { configs, invoke } = scratch(t);
	const { file } = configs.hermes;
	const original = "# User config\nmcp_servers: # Originally empty.\nmodel: example\n";
	const sibling = '  unrelated: {command: "node", args: ["--version"]} # Keep the sibling.\n';
	write(file, original);
	invoke(["install", "hermes", "--exclusive"]);
	const installed = read(file);
	const managed = parse(file, "yaml").mcp_servers.paotui;
	const edited = installed.replace(/^mcp_servers: .*\n/m,
		`mcp_servers: # Originally empty.\n  paotui: ${JSON.stringify(managed)}\n${sibling}`);
	assert.notEqual(edited, installed);
	const overlap = edited.replace(JSON.stringify(process.execPath), '"other"');
	assert.notEqual(overlap, edited);
	write(file, overlap);
	assert.throws(() => invoke(["uninstall", "hermes"]), /changes overlap paotui's edits at mcp_servers\.paotui/);
	assert.equal(read(file), overlap);
	write(file, edited);
	invoke(["uninstall", "hermes"]);
	assert.deepEqual(parse(file, "yaml"), { mcp_servers: { unrelated: { command: "node", args: ["--version"] } }, model: "example" });
	assert.equal(read(file), original.replace("model: example", `${sibling}model: example`));
});

test("Hermes uninstall removes only its member from a formerly scalar toolset list", t => {
	const { configs, invoke } = scratch(t);
	const { file } = configs.hermes;
	write(file, "agent: {disabled_toolsets: web} # Keep the original note.\n");
	invoke(["install", "hermes", "--exclusive"]);
	const installed = read(file);
	const edited = installed.replace(/(\["web",\s*"computer_use")\]/,
		'$1,\n  "image_gen" # Keep the added toolset note.\n  ]');
	assert.notEqual(edited, installed);
	write(file, win(edited));
	invoke(["uninstall", "hermes"]);
	assert.deepEqual(parse(file, "yaml"), { agent: { disabled_toolsets: ["web", "image_gen"] } });
	assert.ok(read(file).includes('"image_gen" # Keep the added toolset note.\r\n'));
	assert.ok(read(file).includes("# Keep the original note.\r\n"));
});

test("Hermes uninstall restores original YAML forms when only a footer is added", t => {
	const { configs, invoke } = scratch(t);
	const { file } = configs.hermes;
	const original = "mcp_servers:\nagent:\n  disabled_toolsets: 'web, terminal' # Keep the toolset note.\n";
	const footer = "# Keep the later footer.\n";
	write(file, original);
	invoke(["install", "hermes", "--exclusive"]);
	write(file, read(file) + footer);
	invoke(["uninstall", "hermes"]);
	assert.equal(read(file), original + footer);
});

test("uninstall keeps MCP servers and comments added to new host configs", t => {
	const { configs, invoke } = scratch(t);
	const hosts = ["omp", "opencode", "hermes"];
	assert.ok(!invoke(["install", ...hosts]).some(line => line.startsWith("Backup:")));
	const { omp, opencode, hermes } = configs;
	const sibling = { command: "unrelated" };
	const remote = { type: "remote", url: "http://127.0.0.1:9" };
	const note = "// Keep the local JSONC comment.";
	const ompText = `${note}\r\n${win(JSON.stringify({ mcpServers: { ...parse(omp.file).mcpServers, sibling } }, null, 2))}\r\n`;
	const open = parse(opencode.file);
	const openText = `${note}\r\n${win(JSON.stringify({ ...open, mcp: { ...open.mcp, sibling: remote } }, null, 2))}\r\n`;
	const yamlSibling = "  # Keep the local YAML comment.\n  sibling:\n    command: unrelated # Keep the inline comment.\n";
	const hermesText = win(read(hermes.file).replace("\nplugins:", `\n${yamlSibling}plugins:`) + "# Keep the footer.\n");
	for (const [file, text] of [[omp.file, ompText], [opencode.file, openText], [hermes.file, hermesText]]) write(file, text);

	const output = hosts.flatMap(host => invoke(["uninstall", host]));
	assert.deepEqual(parse(omp.file), { mcpServers: { sibling } });
	assert.deepEqual(parse(opencode.file), { mcp: { sibling: remote } });
	for (const file of [omp.file, opencode.file]) assert.ok(read(file).startsWith(`${note}\r\n`));
	assert.equal(read(hermes.file), win(`mcp_servers:\n${yamlSibling}# Keep the footer.\n`));
	const backups = output.filter(line => line.startsWith("Backup: ")).flatMap(line => {
		const dir = line.slice("Backup: ".length);
		return readdirSync(dir).map(file => read(path.join(dir, file)));
	});
	for (const text of [ompText, openText, hermesText]) assert.ok(backups.includes(text));
});

test("uninstall keeps sibling MCP servers added to existing OMP, OpenCode and Hermes configs", t => {
	const { configs, invoke } = scratch(t);
	const sibling = { command: "keep" };
	const original = { command: "original" };
	const open = { type: "local", command: ["original"] };
	const remote = { type: "remote", url: "http://127.0.0.1:9" };
	const note = "Keep this sibling-server comment.";
	const fixtures = [
		["omp", "json", '{"instructions":[]}\n', /("mcpServers"\s*:\s*\{)/,
			`\n  // ${note}\n  "unrelated": ${JSON.stringify(sibling)},\n`,
			{ instructions: [], mcpServers: { unrelated: sibling } }],
		["opencode", "json", '{"plugins":["file:///original.js"],"mcp":{"servers":{"original":{"type":"local","command":["original"]}}}}\n', /("servers"\s*:\s*\{)/,
			`\n  // ${note}\n  "unrelated": ${JSON.stringify(remote)},\n`,
			{ plugins: ["file:///original.js"], mcp: { servers: { original: open, unrelated: remote } } }],
		["hermes", "yaml", "model: original\nmcp_servers:\n  original:\n    command: original\n", /(mcp_servers:\n)/,
			`  # ${note}\n  unrelated:\n    command: keep\n`,
			{ model: "original", mcp_servers: { original, unrelated: sibling } }],
	];
	for (const [host, format, original, anchor, siblingText, expected] of fixtures) {
		const { file } = configs[host];
		write(file, original);
		invoke(["install", host]);
		const installed = read(file);
		assert.match(installed, anchor);
		write(file, installed.replace(anchor, `$1${siblingText}`));
		invoke(["uninstall", host]);
		assert.deepEqual(parse(file, format), expected, host);
		assert.ok(read(file).includes(siblingText.trimEnd().replace(/,$/, "")), host);
	}
});

test("uninstall removes only paotui from a newly created plugin list", t => {
	const { configs, invoke } = scratch(t);
	const { opencode, hermes } = configs;
	const openPlugin = '["file:///unrelated.js", {"mode":"keep"}]';
	const note = "Keep this unrelated plugin and its comment.";
	invoke(["install", "opencode", "hermes"]);
	const open = read(opencode.file);
	const yaml = read(hermes.file);
	assert.match(open, /"plugin": \[/);
	assert.match(yaml, /    - paotui\n/);
	write(opencode.file, open.replace(/("plugin": \[)/, `$1${openPlugin}, /* ${note} */ `));
	write(hermes.file, win(yaml.replace("    - paotui\n", `    - paotui\n    - unrelated # ${note}\n`)));
	invoke(["uninstall", "opencode"]);
	invoke(["uninstall", "hermes"]);
	assert.deepEqual(parse(opencode.file), { plugin: [JSON.parse(openPlugin)] });
	assert.ok(read(opencode.file).includes(`/* ${note} */`));
	assert.equal(read(hermes.file), win(`plugins:\n  enabled:\n    - unrelated # ${note}\n`));
});

test("install and uninstall preserve a disabled Hermes guidance plugin and later YAML list members", t => {
	const { configs, invoke } = scratch(t);
	const { file } = configs.hermes;
	write(file, "plugins:\n  disabled:\n    - paotui\n    - original # Original plugin.\n");
	invoke(["install", "hermes"]);
	const installed = read(file);
	write(file, win(installed.replace("    - original # Original plugin.\n",
		"    - unrelated # Added after install.\n    - original # Original plugin.\n")));
	invoke(["uninstall", "hermes"]);
	assert.deepEqual(parse(file, "yaml"), { plugins: { disabled: ["paotui", "unrelated", "original"] } });
	assert.ok(read(file).includes("    - unrelated # Added after install.\r\n"));
	assert.ok(read(file).includes("    - original # Original plugin.\r\n"));
});

test("uninstall keeps comments in an otherwise empty MCP collection", t => {
	const { configs, invoke } = scratch(t);
	const { file } = configs.omp;
	invoke(["install", "omp"]);
	const note = "// Keep this unrelated MCP collection note.";
	const installed = read(file);
	assert.match(installed, /"mcpServers": \{/);
	write(file, installed.replace('"mcpServers": {', `"mcpServers": {\n    ${note}`));
	invoke(["uninstall", "omp"]);
	assert.deepEqual(parse(file), { mcpServers: {} });
	assert.match(read(file), /"mcpServers": \{\n    \/\/ Keep this unrelated MCP collection note\./);
});

for (const existing of [false, true]) test(`uninstall protects overlapping edits ${existing ? "with" : "without"} an original backup`, t => {
	const { configs, invoke } = scratch(t);
	const { file } = configs.omp;
	const original = '{ "mcpServers": { "paotui": { "command": "OLD" } } }\n';
	if (existing) write(file, original);
	const output = invoke(["install", "omp"]);
	const installed = read(file);
	const edits = [
		installed.replace(JSON.stringify(process.execPath), '"MODIFIED"'),
		installed.replace(/("paotui"\s*:\s*\{)/, '$1 "env":{"EXAMPLE":"keep"},'),
	];
	for (const edited of edits) {
		assert.notEqual(edited, installed);
		write(file, edited);
		assert.throws(() => invoke(["uninstall", "omp"]), error => {
			assert.match(error.message, /changes overlap paotui's edits at mcpServers\.paotui/);
			if (existing) {
				const backup = /backup in (.+)$/.exec(error.message)?.[1];
				assert.equal(path.dirname(backup), output.find(line => line.startsWith("Backup: ")).slice("Backup: ".length));
				assert.equal(read(backup), original);
			} else {
				assert.doesNotMatch(error.message, /backup/i);
				assert.match(error.message, /remove paotui's entries from this file and retry/);
			}
			return true;
		});
		assert.equal(read(file), edited);
	}
	write(file, installed);
	invoke(["uninstall", "omp"]);
	assert.equal(existsSync(file), existing);
	if (existing) assert.equal(read(file), original);
});

for (const first of ["A", "B"]) test(`OMP keeps the shared store after owner ${first} uninstalls`, t => {
	const { env, configs, temp, launcher, invoke } = scratch(t);
	const { plugins } = configs.omp;
	const manifest = path.join(plugins, "package.json");
	const oldManifest = '{"dependencies":{"unrelated":"1.0.0"}}\n';
	write(manifest, oldManifest);
	const names = ["A", "B"];
	for (const name of names) {
		env.PI_CODING_AGENT_DIR = path.join(temp, name);
		invoke(["install", "omp"]);
	}
	const last = names.find(name => name !== first);
	env.PI_CODING_AGENT_DIR = path.join(temp, first);
	invoke(["uninstall", "omp"]);
	const server = path.join(temp, last, "mcp.json");
	assert.deepEqual(parse(server).mcpServers.paotui.args, [launcher]);
	assert.equal(parse(path.join(plugins, "node_modules", "paotui", "package.json")).name, "paotui");
	assert.ok(existsSync(path.join(plugins, "node_modules", "paotui", "rules", "takeover-proof.md")));
	assert.ok(!existsSync(path.join(temp, first, "mcp.json")));
	env.PI_CODING_AGENT_DIR = path.join(temp, last);
	invoke(["uninstall", "omp"]);
	assert.equal(read(manifest), oldManifest);
	assert.ok(!existsSync(path.join(plugins, "node_modules", "paotui", "package.json")));
	assert.ok(!existsSync(server));
});

test("OpenCode uninstall recognises an explicit alias of the implicit config", t => {
	const { env, configs, temp, invoke } = scratch(t);
	const { dir, file } = configs.opencode;
	delete env.OPENCODE_CONFIG_DIR;
	const original = '// Keep this comment.\n{"mcp":{"review":{"type":"remote","url":"http://127.0.0.1:9"}}}\n';
	write(file, original);
	const alias = path.join(temp, "Config Alias");
	symlinkSync(dir, alias, "junction");
	invoke(["install", "opencode"]);
	env.OPENCODE_CONFIG = path.join(alias, path.basename(file));
	assert.match(invoke(["uninstall", "opencode"])[0], /uninstalled; restored managed edits/);
	assert.equal(read(file), original);
	invoke(["install", "opencode"]);
	delete env.OPENCODE_CONFIG;
	assert.match(invoke(["uninstall", "opencode"])[0], /uninstalled; restored managed edits/);
	assert.equal(read(file), original);
});
