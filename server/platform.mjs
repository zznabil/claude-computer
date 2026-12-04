import { existsSync, readdirSync, readFileSync } from "node:fs";
import { release } from "node:os";
import path from "node:path";

export function unsupportedHost() {
	if (process.platform !== "win32" || !(Number(release().split(".")[2]) >= 22000))
		return "Unsupported host: paotui requires Windows 11 (build 22000 or later). Run paotui on a supported Windows 11 host.";
	if (process.arch !== "x64" && process.arch !== "arm64")
		return `Unsupported Node.js architecture: ${process.arch}. Run paotui with Windows x64 or Arm64 Node.js.`;
}

export function findBundledAddon(root, leaf, pin) {
	const dir = path.join(root, "node_modules", leaf);
	const manifest = path.join(dir, "package.json");
	if (!existsSync(manifest) || JSON.parse(readFileSync(manifest, "utf8")).version !== pin) return null;
	const files = readdirSync(dir).filter(name => name.endsWith(".node"));
	// Keep the baseline build: the modern build needs AVX2 on x64.
	const name = files.find(name => name.includes("baseline")) ?? files[0];
	return name ? path.join(dir, name) : null;
}
