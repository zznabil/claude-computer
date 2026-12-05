export function launcherScript(addon, release) {
	return `import { fileURLToPath } from "node:url";\nprocess.env.PAOTUI_DATA_DIR = fileURLToPath(new URL("./data/", import.meta.url));\nprocess.env.PAOTUI_NATIVE_FILE = fileURLToPath(new URL(${JSON.stringify(`./${addon}`)}, import.meta.url));\nawait import(${JSON.stringify(`./versions/${release}/server/index.mjs`)});\n`;
}
