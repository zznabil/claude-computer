import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Plain JavaScript implements OpenCode 2's plugin contract; no SDK install is needed.
export default {
	id: "paotui",
	async setup(ctx) {
		const rules = new URL("../../../rules/AGENTS.md", import.meta.url);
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
};
