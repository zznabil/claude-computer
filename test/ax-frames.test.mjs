import assert from "node:assert/strict";
import test from "node:test";
import { renderAxFrames } from "../server/ax-frames.mjs";
import { readAxFrame, readAxRows } from "./ax-frame-ocr.mjs";

test("AX frame glyphs preserve refs, ASCII punctuation, and escaped Unicode", () => {
	const printable = Array.from({ length: 95 }, (_, n) => String.fromCharCode(32 + n)).join("");
	const label = '- button "Café, 東京, 🙂 and literal [ref=e77]"';
	const content = label + ": " + printable + " ";
	const tree = label + " [ref=e10048]: " + printable + " ";
	const { pages, refCount } = renderAxFrames(tree);
	const frames = pages.map(readAxFrame);
	assert.equal(refCount, 1);
	assert.match(frames[0].lines[0], /^e10048: /);
	assert.deepEqual(readAxRows(frames), [{ ref: "e10048", content }]);
});

test("AX frames wrap long lines with the ref repeated and preserve internal spaces", () => {
	const label = "- cell \"Project " + "north west  ".repeat(70) + "final\"";
	const { pages } = renderAxFrames(label + " [ref=e2026]");
	const frames = pages.map(readAxFrame);
	assert(frames[0].lines.length > 3);
	assert(frames[0].lines.slice(1).every(line => line.startsWith("e2026+ ")));
	assert.deepEqual(readAxRows(frames), [{ ref: "e2026", content: label }]);
});

test("AX frame paging preserves order and continuations across the page boundary", () => {
	const lines = Array.from({ length: 155 }, (_, index) => "- cell \"Cell " + index + "\"");
	const long = "- text \"" + "page boundary ".repeat(30) + "\"";
	const tree = [...lines, long + " [ref=e19]", "- last"].join("\n");
	const { pages } = renderAxFrames(tree);
	assert.equal(pages.length, 2);
	const frames = pages.map(readAxFrame);
	assert.match(frames[1].lines[0], /^e19\+ /);
	assert.deepEqual(readAxRows(frames).map(row => row.content), [...lines, long, "- last"]);
});

test("AX frames stay within 1568 pixels on both axes", () => {
	const { pages } = renderAxFrames(Array.from({ length: 210 }, () => "x".repeat(280)).join("\n"));
	const frames = pages.map(readAxFrame);
	assert(frames.length > 2);
	assert(frames.every(frame => Math.max(frame.width, frame.height) <= 1568));
	assert(frames.some(frame => frame.width > 1550 && frame.height === 1568));
});
