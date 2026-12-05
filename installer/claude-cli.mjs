import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export const claudeRegistry = dir => path.join(dir, "plugins", "installed_plugins.json");

export function listClaudePlugins(cli, dir, enabledPlugins, parentEnv) {
	// Claude updates its own state even when listing. Give it only plugin inventory
	// inputs, not the user's profile, credentials, or a trusted project directory.
	const temp = mkdtempSync(path.join(parentEnv.TEMP || parentEnv.TMP || os.tmpdir(), "paotui-claude-"));
	try {
		const config = path.join(temp, ".claude");
		const registry = claudeRegistry(config);
		mkdirSync(path.dirname(registry), { recursive: true });
		try {
			copyFileSync(claudeRegistry(dir), registry);
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
		if (enabledPlugins) writeFileSync(path.join(config, "settings.json"), JSON.stringify({ enabledPlugins }));
		const system = parentEnv.SystemRoot || parentEnv.SYSTEMROOT || process.env.SystemRoot;
		const env = {
			SystemRoot: system, PATH: parentEnv.PATH || parentEnv.Path, PATHEXT: parentEnv.PATHEXT,
			HOME: temp, USERPROFILE: temp, APPDATA: temp, LOCALAPPDATA: temp, TEMP: temp, TMP: temp,
			CLAUDE_CONFIG_DIR: config, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_UPDATES: "1", NO_COLOR: "1",
		};
		const cmd = /\.(?:cmd|bat)$/i.test(cli);
		if (cmd) env.PAOTUI_CLAUDE_CLI = cli;
		const result = spawnSync(cmd ? path.join(system, "System32", "cmd.exe") : cli,
			cmd ? ["/d", "/s", "/v:off", "/c", '""%PAOTUI_CLAUDE_CLI%" plugin list --json"'] : ["plugin", "list", "--json"], {
				cwd: temp, env, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", windowsHide: true,
				windowsVerbatimArguments: cmd, timeout: 10000, maxBuffer: 8 * 1024 * 1024,
			});
		const failure = "Claude plugin inventory failed; update Claude Code and rerun install";
		if (result.status !== 0 || result.error) throw new Error(failure, { cause: result.error });
		let plugins;
		try {
			plugins = JSON.parse(result.stdout);
		} catch {
			throw new Error(failure);
		}
		if (!Array.isArray(plugins) || plugins.some(plugin => typeof plugin?.id !== "string")) throw new Error(failure);
		return plugins;
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}
