import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import server from "./index.js";

const rules = new URL("../../../rules/AGENTS.md", import.meta.url);

// Newer V1 calls server(); V2 calls setup() on the same entry.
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
	server,
};
