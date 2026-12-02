import assert from "node:assert/strict";
import test from "node:test";
import { cropScale, decodePng, encodePng, isUniform } from "../server/blank.mjs";
import { unblank } from "../server/tools.mjs";

const solid = (width, height, [r, g, b]) => {
	const rgba = Buffer.alloc(width * height * 4);
	for (let i = 0; i < rgba.length; i += 4) rgba.set([r, g, b, 255], i);
	return { width, height, rgba };
};

test("blank: PNG round trip keeps size and pixels", () => {
	const img = solid(17, 9, [10, 20, 30]);
	img.rgba.set([200, 1, 2, 255], (4 * 17 + 3) * 4);
	const back = decodePng(encodePng(img));
	assert.equal(back.width, 17);
	assert.equal(back.height, 9);
	assert.deepEqual([...back.rgba], [...img.rgba]);
});

test("blank: frames that differ only in alpha are not uniform", () => {
	const img = solid(4, 4, [9, 9, 9]);
	img.rgba[3] = 0;
	assert.equal(isUniform(img), false);
});

test("blank: uniform frames are detected and a single different pixel is not uniform", () => {
	const img = solid(30, 20, [255, 255, 255]);
	assert.equal(isUniform(img), true);
	img.rgba[(5 * 30 + 7) * 4] = 0;
	assert.equal(isUniform(img), false);
});

test("blank: cropScale takes the window rectangle out of a display frame", () => {
	const screen = solid(40, 40, [0, 0, 255]);
	for (let y = 10; y < 20; y++) for (let x = 10; x < 30; x++) screen.rgba.set([255, 0, 0, 255], (y * 40 + x) * 4);
	const out = cropScale(screen, { x: 10, y: 10, width: 20, height: 10 }, 10, 5);
	assert.equal(out.width, 10);
	assert.equal(isUniform(out), true);
	assert.deepEqual([...out.rgba.subarray(0, 4)], [255, 0, 0, 255]);
});

test("blank: non-PNG bytes decode to undefined", () => {
	assert.equal(decodePng(Buffer.from("not a png")), undefined);
});

test("blank: truncated PNG decodes to undefined", () => {
	const png = encodePng(solid(8, 8, [1, 2, 3]));
	assert.equal(decodePng(png.subarray(0, 30)), undefined);
});

const white = { target: "7", data: encodePng(solid(20, 10, [255, 255, 255])), width: 20, height: 10 };
const screenPng = () => {
	const img = solid(100, 50, [0, 0, 255]);
	for (let y = 10; y < 20; y++) for (let x = 10; x < 30; x++) img.rgba.set(x < 20 ? [255, 0, 0, 255] : [0, 255, 0, 255], (y * 100 + x) * 4);
	return encodePng(img);
};
const probe = windows => ({
	listWindows: async () => windows,
	listDisplays: async () => [{ id: "1", x: 0, y: 0, width: 100, height: 50, pixelWidth: 100, pixelHeight: 50 }],
	capture: async () => ({ data: screenPng() }),
});
const win7 = { id: "7", app: "Electron", title: "E", x: 10, y: 10, width: 20, height: 10, focused: true };

test("unblank: a blank window nothing covers is rebuilt from screen pixels", async () => {
	const r = await unblank(probe([win7]), "7", white);
	assert.match(r.note, /screen pixels at the window's bounds/);
	const img = decodePng(r.frame.data);
	assert.equal(img.width, 20);
	assert.deepEqual([...img.rgba.subarray(0, 4)], [255, 0, 0, 255]);
});

test("unblank: a covered window keeps its frame and names what covers it", async () => {
	const cover = { id: "9", app: "Task Manager", title: "TM", x: 15, y: 12, width: 10, height: 5 };
	const r = await unblank(probe([cover, win7]), "7", white);
	assert.equal(r.frame, white);
	assert.match(r.note, /Task Manager/);
});

test("unblank: a failed or locked display capture keeps the original frame", async () => {
	const failing = { ...probe([win7]), capture: async () => { throw new Error("CaptureFailed: boom"); } };
	const r = await unblank(failing, "7", white);
	assert.equal(r.frame, white);
	assert.match(r.note, /CaptureFailed/);
	const locked = { ...probe([win7]), capture: async () => ({ data: screenPng(), screenLocked: true }) };
	assert.equal((await unblank(locked, "7", white)).frame, white);
});

test("unblank: a window that moves or gets covered during the capture keeps its frame", async () => {
	let n = 0;
	const cover = { id: "9", app: "Toast", title: "T", x: 12, y: 12, width: 10, height: 5 };
	const racing = { ...probe([win7]), listWindows: async () => (n++ === 0 ? [win7] : [cover, win7]) };
	const r = await unblank(racing, "7", white);
	assert.equal(r.frame, white);
});

test("unblank: locked, covered or non-window targets are left alone", async () => {
	assert.equal((await unblank(probe([win7]), "7", { ...white, screenLocked: true })).note, undefined);
	assert.equal((await unblank(probe([win7]), "7", { ...white, covered: true })).note, undefined);
	assert.equal((await unblank(probe([win7]), "display:1", white)).note, undefined);
});

test("unblank: a maximized window's borders past the display still match it", async () => {
	const max = { ...win7, x: -4, y: -4, width: 108, height: 58 };
	const r = await unblank(probe([max]), "7", white);
	assert.match(r.note, /screen pixels/);
});
