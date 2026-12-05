import { readFileSync } from "node:fs";

export default async function server() {
	const content = readFileSync(new URL("../../../rules/AGENTS.md", import.meta.url), "utf8");
	return {
		"experimental.chat.system.transform"(_input, output) {
			output.system.push(content);
		},
	};
}
