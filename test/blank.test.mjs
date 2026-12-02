import assert from "node:assert/strict";
import test from "node:test";
import { cropScale, decodePng, encodePng, isUniform } from "../server/blank.mjs";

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
