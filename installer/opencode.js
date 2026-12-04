import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const rules = new URL("../../../rules/AGENTS.md", import.meta.url);

// The same local package serves both OpenCode plugin contracts without an SDK.
export default {
	id: "paotui",
	async setup(ctx) {
		const content = readFileSync(rules, "utf8");
		const registration = await ctx.skill.transform(editor => editor.add({
			id: "paotui",
			name: "paotui",
			description: "Read before inspecting or controlling desktop windows with paotui.",
			path: fileURLToPath(rules),
			content,
		}));
		return () => registration.dispose();
	},
	async server() {
		const content = readFileSync(rules, "utf8");
		return {
			"experimental.chat.system.transform"(_input, output) {
				output.system.push(content);
			},
		};
	},
};
