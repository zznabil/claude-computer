import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const checker = fileURLToPath(new URL("../.github/scripts/check-release-checksums.sh", import.meta.url));

test("release checksum validation requires a checksum for both archives", { skip: process.platform !== "linux" }, () => {
	const dir = mkdtempSync(path.join(os.tmpdir(), "paotui-release-checksums-"));
	try {
		const version = "1.2.3";
		const checksums = ["tar.gz", "zip"].map(format => {
			const file = `paotui-${version}.${format}`;
			writeFileSync(path.join(dir, file), format);
			return `${createHash("sha256").update(format).digest("hex")}  ${file}\n`;
		});
		const sumsPath = path.join(dir, "SHA256SUMS");
		const run = () => spawnSync("bash", [checker, version], { cwd: dir, encoding: "utf8" });

		writeFileSync(sumsPath, checksums.join(""));
		const complete = run();
		assert.equal(complete.status, 0, complete.stdout + complete.stderr);

		writeFileSync(sumsPath, checksums[1]);
		const onlyZip = run();
		assert.equal(onlyZip.status, 1, onlyZip.stdout + onlyZip.stderr);
		assert.match(onlyZip.stdout, /^\+.*  paotui-1\.2\.3\.tar\.gz$/m);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
