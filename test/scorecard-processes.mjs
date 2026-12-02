import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./scorecard-processes.ps1", import.meta.url));

async function bounded(promise) {
	let timer;
	try {
		return await Promise.race([promise, new Promise((_, reject) => {
			timer = setTimeout(() => reject(new Error("Process inventory helper timed out")), 10_000);
		})]);
	} finally { clearTimeout(timer); }
}

export async function startProcessInventory(rootPid = process.pid) {
	const child = spawn("powershell.exe", ["-NoProfile", "-File", script, "-RootPid", String(rootPid)],
		{ windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
	let stderr = "";
	child.stderr.on("data", bytes => { stderr = (stderr + bytes).slice(-2000); });
	child.stdin.on("error", () => {}); // A failed helper is reported through its exit or stdout.
	const exit = new Promise(resolve => {
		child.once("exit", code => resolve({ code }));
		child.once("error", error => resolve({ error }));
	});
	const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
	const read = async expected => {
		const message = await bounded(lines.next());
		if (message.done) throw new Error(stderr.trim() || "Process inventory helper exited");
		const result = JSON.parse(message.value);
		if (result.status !== expected) throw new Error("Unexpected process inventory response");
		return result;
	};
	const stop = async () => {
		child.stdin.end();
		try {
			const result = await bounded(exit);
			if (result.code !== 0) throw new Error(stderr.trim() || result.error?.message || "Process inventory helper failed");
		} catch (error) {
			child.kill();
			throw error;
		}
	};
	try {
		const identity = await read("ready");
		return {
			identity,
			async snapshot() {
				child.stdin.write("\n");
				return read("inventory");
			},
			stop,
		};
	} catch (error) {
		await stop().catch(() => {});
		throw error;
	}
}
