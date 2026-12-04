import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";

const version = process.argv[2];
let expected = "";
for (const suffix of ["tar.gz", "zip"]) {
	const file = `paotui-${version}.${suffix}`;
	const hash = createHash("sha256");
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	expected += `${hash.digest("hex")}  ${file}\n`;
}
if (readFileSync("SHA256SUMS", "utf8") !== expected) {
	console.error("SHA256SUMS must contain the exact checksums of the tar.gz and ZIP archives, in that order.");
	process.exitCode = 1;
}
