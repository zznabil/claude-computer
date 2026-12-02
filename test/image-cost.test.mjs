import assert from "node:assert/strict";
import test from "node:test";
import { captureCaps, estimateImageTokens, imageCostLine } from "../server/image-cost.mjs";
import { layoutAxFrames, MIN_FRAME_EDGE } from "../server/ax-frames.mjs";

test("image estimates use delivered pixel area and show a minimum of one token", () => {
	assert.equal(estimateImageTokens(750), 1);
	assert.equal(estimateImageTokens(1500), 2);
	assert.equal(imageCostLine(844, 498), "≈560 tokens (844×498 / 750, Claude-style estimate)");
	assert.match(imageCostLine(1, 1), /^≈1 token \(/);
});

test("low detail bounds both axes and leaves the default and explicit full size available", () => {
	const defaults = { maxWidth: 1366, maxHeight: 768 };
	assert.deepEqual(captureCaps({}, defaults), defaults);
	assert.deepEqual(captureCaps({ detail: "low" }, defaults), { maxWidth: 1024, maxHeight: 576 });
	assert.deepEqual(captureCaps({ detail: "low", maxWidth: 800, maxHeight: 700 }, defaults), { maxWidth: 800, maxHeight: 576 });
	const low = captureCaps({ detail: "low" }, defaults);
	assert.deepEqual(captureCaps({ changes: true }, defaults, low), low);
	assert.deepEqual(captureCaps({ changes: true, detail: "full" }, defaults, low), defaults);
});

test("host image edge constrains explicit dimensions and AX frames reflow", () => {
	const defaults = { maxWidth: 1366, maxHeight: 768 };
	assert.deepEqual(captureCaps({ maxWidth: 3840, maxHeight: 2160, detail: "full" }, defaults, undefined, 1024),
		{ maxWidth: 1024, maxHeight: 1024 });
	const tree = Array.from({ length: 170 }, () => "- heading " + "text ".repeat(100)).join("\n");
	const layout = layoutAxFrames(tree, 512);
	assert(layout.pageSizes.every(page => page.width <= 512 && page.height <= 512));
	assert(layout.pageSizes.some(page => page.height > 500));
	assert.equal(layoutAxFrames(tree, MIN_FRAME_EDGE - 1), undefined);
});
