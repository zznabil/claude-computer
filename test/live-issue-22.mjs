// Live verification for #22: a window screenshot of a GPU-drawn (Electron) window is not one flat colour.
// Usage: node test/live-issue-22.mjs [window-title-substring]   (default "Hermes"; the window must be open)
import { decodePng, isUniform } from "../server/blank.mjs";
import { startServer, textOf } from "./client.mjs";

const want = process.argv[2] ?? "Hermes";
const s = startServer();
await s.init();
const call = (name, args) => s.call(name, args);
const list = JSON.parse(textOf(await call("list_windows", {})));
const w = list.find(x => String(x.title).includes(want) || String(x.app).includes(want));
if (!w) {
	console.log(`SKIP: no window matching ${JSON.stringify(want)}; nothing was checked`);
	process.exit(2);
}
let failed = 0;
const check = (ok, label) => {
	console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
	if (!ok) failed++;
};
// The display input frame must survive a window screenshot (round 1 review): take a small one first.
const before = textOf(await call("screenshot", { target: "display:active", maxWidth: 640, maxHeight: 360 }));
for (const tool of ["screenshot", "observe"]) {
	const r = await call(tool, { target: w.id });
	const img = r.content.find(c => c.type === "image");
	const note = r.content.filter(c => c.type === "text").map(c => c.text).join("\n");
	const px = decodePng(Buffer.from(img.data, "base64"));
	console.log(`${tool}: focused=${w.focused} ${note.split("\n").filter(l => /blank/.test(l)).join(" | ") || "(no blank note)"}`);
	check(px && (!isUniform(px) || /blank/.test(note)), `${tool} of ${JSON.stringify(w.title)} shows content or says why it is blank`);
	if (w.focused) check(px && !isUniform(px), `${tool} of the window in front is not one flat colour`);
	else console.log(`SKIP ${tool}: the window is not in front, so the screen-pixel rebuild is not exercised`);
}
const zoom = textOf(await call("screenshot", { target: "display:active", region: { x: 0, y: 0, width: 10, height: 10 } }));
check(/input coordinate frame 640x360/.test(before) && /input coordinate frame 640x360/.test(zoom), `display:active keeps its 640x360 input frame (${zoom.split("\n")[0]})`);
s.close();
process.exit(failed ? 1 : 0);
