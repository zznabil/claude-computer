// Locates (and on first use installs) the prebuilt oh-my-pi desktop addon.
//
// The addon is the published `@oh-my-pi/pi-natives-win32-<arch>` leaf
// package (MIT, https://github.com/can1357/oh-my-pi). Its own JS loader in
// `@oh-my-pi/pi-natives` needs Bun (`import.meta.dir`), so this file loads
// the N-API `.node` file directly, which works in Node.js.

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dataDir, SETTINGS } from "./config.mjs";

export const NATIVE_VERSION = "19.3.0";
const LEAF = `@oh-my-pi/pi-natives-win32-${process.arch}`;

/** Desktop methods this server calls; an addon without them is the wrong ABI. */
const REQUIRED = [
	"listDisplays", "listWindows", "listApplications", "openApplication", "capture", "captureRegion", "observe",
	"click", "moveMouse", "drag", "scroll", "typeText", "keyChord", "raiseWindow", "menuItems", "menuSelect",
	"axSnapshot", "axQuery", "axNode", "axAttributes", "axChildren", "axParent", "axElementAt", "axFocused",
	"axPerform", "axSetValue", "axFocus", "axClick", "axType", "axKeyChord",
	"setRunDeadline", "cancel", "close",
];
/** Getters read on the session. */
const REQUIRED_GETTERS = ["capabilities", "screenState", "escapeStops"];
/** Top-level clipboard functions. */
const REQUIRED_FUNCTIONS = ["readTextFromClipboard", "readImageFromClipboard", "copyToClipboard"];
const INSTALL_MS = SETTINGS.install_timeout_ms;
const NPM_ARGS = "install --no-audit --no-fund --ignore-scripts --omit=dev --no-package-lock";

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");


function findAddon(root) {
	let manifest;
	try {
		manifest = createRequire(path.join(root, "package.json")).resolve(`${LEAF}/package.json`);
	} catch {
		return null;
	}
	const version = JSON.parse(readFileSync(manifest, "utf8")).version;
	if (version !== NATIVE_VERSION) return null;
	const dir = path.dirname(manifest);
	const files = readdirSync(dir).filter(f => f.endsWith(".node"));
	// The baseline build runs on every CPU of the platform; prefer it over AVX2 "modern".
	const file = files.find(f => f.includes("baseline")) ?? files[0];
	return file ? path.join(dir, file) : null;
}

function npmInstall(dir, log) {
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		path.join(dir, "package.json"),
		JSON.stringify({ name: "paotui-deps", private: true, dependencies: { [LEAF]: NATIVE_VERSION } }, null, 2),
	);
	log(`installing ${LEAF}@${NATIVE_VERSION} into ${dir} (one-time; about 130–155 MB unpacked)`);
	// npm is npm.cmd on Windows, which needs cmd.exe; a fixed command string avoids
	// spawn's args-with-shell path (DEP0190). stdout carries the MCP protocol, so npm
	// output goes to stderr only.
	const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `npm ${NPM_ARGS}`], {
		cwd: dir, stdio: ["ignore", process.stderr, process.stderr], windowsHide: true,
	});
	return new Promise((resolve, reject) => {
		const timer = setTimeout(() => {
			log(`npm install exceeded ${INSTALL_MS} ms; killing it`);
			if (child.pid) spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
			reject(new Error(`InstallTimeout: npm install of ${LEAF}@${NATIVE_VERSION} took longer than ${INSTALL_MS} ms in ${dir}; check the network and retry`));
		}, INSTALL_MS);
		child.on("error", error => {
			clearTimeout(timer);
			reject(error);
		});
		child.on("exit", code => {
			clearTimeout(timer);
			code === 0 ? resolve() : reject(new Error(`npm install exited with code ${code} in ${dir}`));
		});
	});
}

let loading;

/** Resolve the native addon module, installing it into the data dir when absent. */
export function loadNative(log = () => {}) {
	loading ??= (async () => {
		let file = findAddon(pluginRoot) ?? findAddon(dataDir());
		if (!file) {
			await npmInstall(dataDir(), log);
			file = findAddon(dataDir());
		}
		if (!file || !existsSync(file)) throw new Error(`Could not find ${LEAF}@${NATIVE_VERSION} after install`);
		const native = createRequire(import.meta.url)(file);
		const proto = native.DesktopSession?.prototype;
		const missing = [
			...REQUIRED.filter(m => typeof proto?.[m] !== "function"),
			...REQUIRED_GETTERS.filter(g => !proto || !(g in proto)),
			...REQUIRED_FUNCTIONS.filter(f => typeof native[f] !== "function"),
		];
		if (missing.length) throw new Error(`Desktop addon at ${file} lacks: ${missing.join(", ")}`);
		log(`loaded ${file}`);
		return { native, file };
	})();
	loading.catch(() => {
		loading = undefined; // allow a retry on the next call
	});
	return loading;
}
