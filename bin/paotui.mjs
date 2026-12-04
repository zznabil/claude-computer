#!/usr/bin/env node
import { run } from "../installer/install.mjs";

try {
	run(process.argv.slice(2));
} catch (error) {
	console.error(`paotui: ${error.message}`);
	process.exitCode = 1;
}
