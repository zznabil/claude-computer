import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readText } from "./files.mjs";

export function launcherScript(addon, release) {
	return `import { fileURLToPath } from "node:url";\nprocess.env.PAOTUI_DATA_DIR = fileURLToPath(new URL("./data/", import.meta.url));\nprocess.env.PAOTUI_NATIVE_FILE = fileURLToPath(new URL(${JSON.stringify(`./${addon}`)}, import.meta.url));\nawait import(${JSON.stringify(`./versions/${release}/server/index.mjs`)});\n`;
}

const moduleText = file => readText(file)?.replaceAll("\r\n", "\n");
const shipped = fileURLToPath(new URL("../server/", import.meta.url));
// v0.11.1 predates the installer tags and shared data/native overrides.
const legacy = {
	config: "adb66bbbbf45ba225ce7a5d8aca0050896b7cd1985b82544aa0a68d6247365c1",
	index: "7c84cca76de720770202731ff16481309b3f2d60c70bc559f173b0da5a3fb356",
	native: "f6eddedb2a85024393aff52af18cb61df1acb3af88de143886e99a9d32c34cf1",
};

function serverDialect(dir) {
	const text = name => moduleText(path.join(dir, `${name}.mjs`));
	const config = text("config");
	const matches = (name, actual = text(name)) => actual !== undefined && actual === moduleText(path.join(shipped, `${name}.mjs`));
	// The entrypoint and settings modules determine the setting dialect.
	// The verified shared shim supplies the data and addon paths itself, so
	// unrelated changes to the addon loader need not block an upgrade.
	if (config === undefined) return;
	if (matches("config", config) && matches("index") && matches("settings")) return "current";
	if (Object.entries(legacy).every(([name, hash]) => {
		const actual = name === "config" ? config : text(name);
		return actual !== undefined && createHash("sha256").update(actual).digest("hex") === hash;
	})) return "legacy";
}

export function claudeLauncher(server, launcher, root) {
	if (typeof server?.command !== "string" || !Array.isArray(server.args) ||
		(server.command !== process.execPath && !/^node(?:\.exe)?$/i.test(server.command)) ||
		(server.type !== undefined && server.type !== "stdio") || server.url !== undefined) return;
	const entry = typeof server.args[0] === "string" && server.args[0].replaceAll("${CLAUDE_PLUGIN_ROOT}", root ?? "${CLAUDE_PLUGIN_ROOT}");
	if (!entry || !path.isAbsolute(entry)) return;
	if (path.normalize(entry).toLowerCase() === launcher.toLowerCase()) {
		const script = moduleText(launcher);
		const addon = script?.match(/"\.\/(native\/(?:x64|arm64)-[\d.]+\.node)"/)?.[1];
		const release = script?.match(/"\.\/versions\/([\w.-]+-[a-f0-9]{16})\/server\/index\.mjs"/)?.[1];
		if (!addon || !release || script !== launcherScript(addon, release)) return;
		const dir = path.join(path.dirname(launcher), "versions", release, "server");
		if (serverDialect(dir) === "current") return "shared";
	} else if (path.basename(entry) === "index.mjs") {
		return serverDialect(path.dirname(entry));
	}
}
