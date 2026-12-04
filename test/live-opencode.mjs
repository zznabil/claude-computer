// Usage: node test/live-opencode.mjs <path-to-opencode.exe> [...]
// Runs the installed plugin with real hosts and a scripted loopback model. No desktop tools are called.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { run } from "../installer/install.mjs";

const executables = process.argv.slice(2).map(file => path.resolve(file));
assert.equal(process.platform, "win32", "This check uses the Windows installer");
assert.ok(executables.length, "Pass at least one OpenCode executable path");
const guidance = readFileSync(new URL("../rules/AGENTS.md", import.meta.url), "utf8").replaceAll("\r\n", "\n").trim();
const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
const system32 = path.join(systemRoot, "System32");
const fixture = "paotui-fixture";
const credential = "loopback-only";
const skillCall = "call_paotui_skill";

function cli(exe, args, cwd, env) {
	return new Promise((resolve, reject) => {
		const child = execFile(exe, args, { cwd, env, windowsHide: true }, (error, stdout, stderr) => {
			clearTimeout(deadline);
			if (error) reject(new Error(`${exe}: ${error.message}\n${stdout}\n${stderr}`, { cause: error }));
			else resolve(stdout.trim());
		});
		// OpenCode V1 waits for EOF on non-interactive input even with a prompt argument.
		child.stdin?.end();
		const deadline = setTimeout(() => {
			if (child.pid && child.exitCode === null) {
				spawnSync(path.join(system32, "taskkill.exe"), ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
			}
		}, 20000);
	});
}

function writeJson(file, value) {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, JSON.stringify(value));
}

function hasGuidance(content) {
	if (typeof content === "string") return content.replaceAll("\r\n", "\n").includes(guidance);
	return Array.isArray(content) && content.some(part => hasGuidance(part.text));
}

async function check(exe) {
	const root = mkdtempSync(path.join(os.tmpdir(), "paotui-opencode-"));
	const dir = name => path.join(root, name);
	const config = dir("config/opencode");
	const project = dir("project");
	let version, v2, delivered = false, modelError;
	const model = createServer(async (req, res) => {
		try {
			if (req.method !== "POST" || req.url !== "/v1/chat/completions") return res.writeHead(404).end();
			let body = "";
			for await (const chunk of req) body += chunk;
			const { messages, tools = [] } = JSON.parse(body);
			const result = messages.find(message => message.role === "tool" && message.tool_call_id === skillCall);
			const deliver = v2 ? hasGuidance(result?.content) : messages.some(message => message.role === "system" && hasGuidance(message.content));
			delivered ||= deliver;
			const call = v2 && !result && tools.some(tool => tool.function?.name === "skill");
			const delta = call ? { role: "assistant", tool_calls: [{ index: 0, id: skillCall, type: "function",
				function: { name: "skill", arguments: JSON.stringify({ id: "paotui" }) } }] } : { role: "assistant", content: "Fixture complete" };
			res.writeHead(200, { "content-type": "text/event-stream" });
			for (const [patch, reason] of [[delta, null], [{}, call ? "tool_calls" : "stop"]]) {
				res.write(`data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 1,
					model: fixture, choices: [{ index: 0, delta: patch, finish_reason: reason }] })}\n\n`);
			}
			res.end("data: [DONE]\n\n");
		} catch (error) {
			modelError = error;
			res.writeHead(500).end();
		}
	});
	try {
		model.listen(0, "127.0.0.1");
		await once(model, "listening");
		const baseURL = `http://127.0.0.1:${model.address().port}/v1`;
		const registry = new URL(baseURL).origin;
		const env = {
			SystemRoot: systemRoot, WINDIR: systemRoot, ComSpec: path.join(system32, "cmd.exe"),
			PATH: [path.dirname(process.execPath), system32, systemRoot].join(path.delimiter),
			HOME: dir("home"), USERPROFILE: dir("home"), APPDATA: dir("roaming"), LOCALAPPDATA: dir("local"), ProgramData: dir("machine"),
			XDG_CONFIG_HOME: dir("config"), XDG_DATA_HOME: dir("data"), XDG_STATE_HOME: dir("state"), XDG_CACHE_HOME: dir("cache"),
			XDG_RUNTIME_DIR: dir("runtime"), TEMP: dir("temp"), TMP: dir("temp"),
			OPENCODE_CONFIG_DIR: config, OPENCODE_CONFIG: path.join(config, "opencode.json"),
			OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_MODELS_FETCH: "1", OPENCODE_DISABLE_DEFAULT_PLUGINS: "1",
			OPENAI_API_KEY: credential, NO_COLOR: "1", DO_NOT_TRACK: "1",
			OPENCODE_MODELS_URL: registry, BUN_CONFIG_REGISTRY: registry, BUN_INSTALL_CACHE_DIR: dir("bun-cache"),
			npm_config_cache: dir("npm-cache"), npm_config_offline: "true", npm_config_registry: registry,
		};
		for (const home of [project, config, env.HOME, env.APPDATA, env.LOCALAPPDATA, env.ProgramData, env.TEMP, env.XDG_RUNTIME_DIR]) {
			mkdirSync(home, { recursive: true });
		}
		for (const home of [config, env.HOME, project]) writeFileSync(path.join(home, ".npmrc"), `registry=${registry}\n`);
		const versionOutput = await cli(exe, ["--version"], project, env);
		version = /^(?:opencode v)?([12]\.\S+)$/.exec(versionOutput)?.[1];
		assert.ok(version, `${exe} returned an unsupported OpenCode version: ${versionOutput}`);
		v2 = version.startsWith("2.");
		const limit = { context: 128000, output: 2000 };
		writeJson(path.join(project, "opencode.json"), v2 ? {
			providers: { [fixture]: { env: ["OPENAI_API_KEY"], package: "@opencode/ai/providers/openai-compatible", settings: { baseURL },
				models: { [fixture]: { name: fixture, limit, capabilities: { toolcall: true } } } } },
		} : {
			provider: { [fixture]: { npm: "@ai-sdk/openai-compatible", options: { baseURL, apiKey: credential },
				models: { [fixture]: { name: fixture, limit, tool_call: true } } } },
		});
		run(["install", "opencode"], { env, log: () => {} });
		const output = await cli(exe, ["run", ...(v2 ? ["--standalone"] : ["--print-logs"]), "--model", `${fixture}/${fixture}`, "--format", "json",
			"Test paotui guidance delivery. Do not run desktop tools."], project, env);
		if (modelError) throw modelError;
		assert.ok(delivered, `OpenCode ${version}: no paotui guidance in ${v2 ? "the skill result" : "the system prompt"}\n${output}`);
		console.log(`PASS OpenCode ${version}: paotui guidance reached the model in ${v2 ? "the skill result" : "the system prompt"}`);
	} finally {
		model.closeAllConnections();
		model.close();
		rmSync(root, { recursive: true, force: true });
	}
}

for (const exe of executables) await check(exe);
