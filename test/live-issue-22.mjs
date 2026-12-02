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
// Seed both display selectors with a small frame before the window fallback.
const displays = JSON.parse(textOf(await call("list_displays")));
const overlap = d =>
	Math.max(0, Math.min(w.x + w.width, d.x + d.width) - Math.max(w.x, d.x)) *
	Math.max(0, Math.min(w.y + w.height, d.y + d.height) - Math.max(w.y, d.y));
const display = displays.reduce((best, d) => (overlap(d) > (best ? overlap(best) : 0) ? d : best), undefined);
if (!display) {
	console.log("SKIP: the target does not overlap a display; nothing was checked");
	s.close();
	process.exit(2);
}
const targets = ["display:active", `display:${display.id}`];
const coordFrame = reply => /input coordinate frame (\d+x\d+)/.exec(textOf(reply))?.[1];
const before = new Map();
for (const target of targets) {
	before.set(target, coordFrame(await call("screenshot", { target, maxWidth: 640, maxHeight: 360 })));
}
for (const tool of ["screenshot", "observe"]) {
	const r = await call(tool, { target: w.id });
	const img = r.content?.find(c => c.type === "image");
	const note = textOf(r);
	const px = img && decodePng(Buffer.from(img.data, "base64"));
	console.log(`${tool}: focused=${w.focused} ${note.split("\n").filter(l => /blank/.test(l)).join(" | ") || "(no blank note)"}`);
	check(px && (!isUniform(px) || /blank/.test(note)), `${tool} of ${JSON.stringify(w.title)} shows content or says why it is blank`);
	if (w.focused) check(px && !isUniform(px), `${tool} of the window in front is not one flat colour`);
	else console.log(`SKIP ${tool}: the window is not in front, so the screen-pixel rebuild is not exercised`);
}
for (const target of targets) {
	const zoom = await call("screenshot", { target, region: { x: 0, y: 0, width: 10, height: 10 } });
	const expected = before.get(target);
	check(expected && coordFrame(zoom) === expected, `${target} keeps its ${expected} input frame (${textOf(zoom).split("\n")[0]})`);
}
s.close();
process.exit(failed ? 1 : 0);
