import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const checkout = path.resolve(process.env.PAOTUI_TEST_BUNDLE || fileURLToPath(new URL("../", import.meta.url)));
const { readConfig } = await import(pathToFileURL(path.join(checkout, "installer/config-text.mjs")));
const { configRoots } = await import(pathToFileURL(path.join(checkout, "installer/hosts.mjs")));
const { run } = await import(pathToFileURL(path.join(checkout, "installer/install.mjs")));
const read = file => readFileSync(file, "utf8");
const write = (file, text) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};
const parse = (file, format = "json") => readConfig(format, read(file));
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
		[claude.file, '{"mcpServers":{"paotui":{"command":"old"},"review":{"command":"keep"}}}\n'],
		[agy.file, '{"mcpServers":{"paotui":{"command":"old"},"review":{"command":"keep"}}}\n'],
		[path.join(agy.dir, "plugins", "paotui", "plugin.json"), '{"name":"paotui","version":"0.1.0","disabled":true}\n'],
		[codex.file, win('# Codex fixture\nmodel = "old-model" # preserve this line\n\n[mcp_servers.paotui]\nurl = "http://127.0.0.1:9" # old endpoint\n\n[plugins."computer-use@openai-bundled"]\nenabled = true # keep toggle comment\n\n[plugins."unified-computer-use@openai-bundled"]\nenabled = false\n')],
		[omp.file, '{"mcpServers":{"paotui":{"command":"old"}},"disabledServers":["paotui","keep"]}\n'],
		[path.join(omp.dir, "config.yml"), win('# OMP settings\ncomputer:\n    enabled: true  # preserve toggle indent\n    maxWidth: 1200\n')],
		[opencode.file, '{\n\t// Keep OpenCode comments and tabs.\n\t"model":"old-model",\n\t"mcp": {"servers": {}},\n}\n'],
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

function probeVersion(launcher, env) {
	const data = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "installer-test", version: "1" } } };
	const child = spawnSync(process.execPath, [launcher], {
		env: { ...env, SystemRoot: process.env.SystemRoot, CLAUDE_PLUGIN_DATA: path.join(env.HOME, "host data") },
		input: `${JSON.stringify(data)}\n`, encoding: "utf8", timeout: 10000, windowsHide: true,
	});
	assert.ifError(child.error);
	assert.equal(child.status, 0, child.stderr);
	return JSON.parse(child.stdout.trim()).result.serverInfo.version;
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
	assert.equal(parse(path.join(claude.dir, "settings.json")).enabledPlugins["paotui@paotui"], false);
	assert.equal(parse(path.join(agy.dir, "plugins", "paotui", "plugin.json")).disabled, undefined);
	const codexConfig = parse(codex.file, "toml");
	assert.equal(codexConfig.mcp_servers.paotui.url, undefined);
	assert.equal(codexConfig.plugins["paotui@paotui-local"].enabled, true);
	assert.equal(codexConfig.plugins["computer-use@openai-bundled"].enabled, false);
	assert.equal(codexConfig.plugins["unified-computer-use@openai-bundled"].enabled, false);
	assert.match(read(codex.file), /enabled = false # keep toggle comment\r\n/);
	assert.match(read(codex.file), /model = "old-model" # preserve this line\r\n/);
	const ompSettings = path.join(omp.dir, "config.yml");
	assert.equal(parse(ompSettings, "yaml").computer.enabled, false);
	assert.match(read(ompSettings), /\n {4}enabled: false  # preserve toggle indent\n/);
	assert.doesNotMatch(read(ompSettings), /\r/);
	assert.deepEqual(parse(omp.file).disabledServers, ["keep"]);
	assert.deepEqual(readdirSync(path.join(omp.plugins, "node_modules", "paotui", "rules")).sort(), ["prefer-paotui.md", "screenshots-last.md", "takeover-proof.md"]);
	assert.deepEqual(parse(opencode.file).plugins, [pathToFileURL(path.join(root, "packages", "opencode", "paotui")).href]);
	assert.match(read(opencode.file), /\t\/\/ Keep OpenCode comments and tabs\.\n\t"model":"old-model",/);
	const hermesConfig = parse(hermes.file, "yaml");
	assert.equal(hermesConfig.mcp_servers.paotui.url, undefined);
	assert.deepEqual(hermesConfig.plugins, { enabled: ["other", "paotui"], disabled: ["later"] });
	assert.deepEqual(hermesConfig.agent.disabled_toolsets, ["image_gen", "computer_use"]);
	assert.match(read(hermes.file), /\["image_gen", "computer_use"\] # keep flow style\n/);
	assert.doesNotMatch(read(hermes.file), /\r/);
	for (const message of ["Disabled: computer-use@openai-bundled", "Already disabled: unified-computer-use@openai-bundled", "Disabled: computer.enabled", "Disabled: computer_use (all platforms)"]) {
		assert.ok(output.includes(`  ${message}`));
	}
	const backups = output.filter(line => line.startsWith("Backup: ")).flatMap(line => {
		const dir = line.slice("Backup: ".length);
		assert.match(path.basename(path.dirname(dir)), /^\d{4}-\d\d-\d\dT/);
		return readdirSync(dir).map(file => read(path.join(dir, file)));
	});
	for (const text of originals.values()) assert.ok(backups.includes(text));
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
	write(hermes.file, `${read(hermes.file)}# Local note added after installation.\n`);
	for (const host of Object.keys(configs)) {
		assert.match(invoke(["uninstall", host])[0], /uninstalled; restored managed edits/);
		assert.match(invoke(["uninstall", host])[0], /no managed installation found/);
	}
	for (const [file, original] of originals) {
		const expected = file === opencode.file ? original.replace('"old-model"', '"new-model"')
			: file === hermes.file ? `${original.replaceAll("\r\n", "\n")}# Local note added after installation.\n` : original;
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
