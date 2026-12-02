import assert from "node:assert/strict";
import test from "node:test";
import { CELL_WIDTH, MARGIN, MAX_COLUMNS, MAX_PAGES, layoutAxFrames, renderAxFrame } from "../server/ax-frames.mjs";
import { readAxFrame, readAxRows } from "./ax-frame-ocr.mjs";

function renderAxFrames(tree) {
	const layout = layoutAxFrames(tree);
	return { ...layout, pages: layout.pages.map(renderAxFrame) };
}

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

test("AX frames wrap long rows at the fixed column limit and fit within 1568px", () => {
	const { pages } = layoutAxFrames(Array.from({ length: 210 }, () => "x".repeat(280)).join("\n"));
	const maxWidth = MAX_COLUMNS * CELL_WIDTH + 2 * MARGIN;
	assert(pages.length > 2);
	assert(pages.every(page => page.width <= maxWidth && page.height <= 1568));
	assert(pages.some(page => page.width === maxWidth && page.height === 1568));
	const frame = readAxFrame(renderAxFrame(pages[0]));
	assert.equal(frame.width, maxWidth);
	assert.equal(frame.height, 1568);
});

test("AX frame layout retains only the first twelve pages and counts their refs", () => {
	const tree = Array.from({ length: 2000 }, (_, i) => '- cell "Row" [ref=e' + (i + 1) + "]").join("\n");
	const { pages, pageCount, refCount } = layoutAxFrames(tree);
	assert.equal(pages.length, MAX_PAGES);
	assert.equal(pageCount, 13);
	assert.equal(refCount, MAX_PAGES * 156);
	assert.match(pages.at(-1).rows.at(-1), /^e1872: /);
});

test("AX frame cap stops at a complete source line and prices every page", () => {
	const prefix = Array.from({ length: 1871 }, (_, i) => '- cell "Row" [ref=e' + (i + 1) + "]").join("\n");
	const tree = prefix + '\n- cell "' + "ℹ".repeat(100) + '" [ref=e1872]';
	const { pages, pageCount, refCount, totalRefCount, totalPixels, shownTextChars } = layoutAxFrames(tree);
	assert.equal(pages.length, MAX_PAGES);
	assert.equal(pageCount, 13);
	assert.equal(refCount, 1871);
	assert.equal(totalRefCount, 1872);
	assert.match(pages.at(-1).rows.at(-1), /^e1871: /);
	assert.equal(shownTextChars, prefix.length);
	assert(totalPixels > pages.reduce((sum, page) => sum + page.width * page.height, 0));
});
