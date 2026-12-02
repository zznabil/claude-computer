// Decode emitted pixels against the bitmap alphabet. This is a codec check,
// not a measurement of a vision model's ability to read or act on the frames.
import assert from "node:assert/strict";
import { AX_GLYPHS } from "../server/ax-glyphs.mjs";
import { CELL_HEIGHT, CELL_WIDTH, MARGIN, MAX_EDGE } from "../server/ax-frames.mjs";
import { decodePng } from "../server/blank.mjs";

const alphabet = new Map();
assert.equal(AX_GLYPHS.length, 95 * 8, "Incomplete printable ASCII alphabet");
for (let i = 0; i < AX_GLYPHS.length; i += 8) {
	const bitmap = AX_GLYPHS.subarray(i, i + 8).toString("hex");
	assert(!alphabet.has(bitmap), "Duplicate glyph bitmap");
	alphabet.set(bitmap, String.fromCharCode(32 + i / 8));
}

export function readAxFrame(bytes) {
	const img = decodePng(bytes);
	assert(img && img.width <= MAX_EDGE && img.height <= MAX_EDGE, "Invalid AX frame size");
	const rows = (img.height - 2 * MARGIN) / CELL_HEIGHT;
	const cols = (img.width - 2 * MARGIN) / CELL_WIDTH;
	assert(Number.isInteger(rows) && rows > 0 && Number.isInteger(cols) && cols > 0);
	const lines = [];
	const bitmap = Buffer.alloc(8);
	for (let row = 0; row < rows; row++) {
		let line = "";
		for (let col = 0; col < cols; col++) {
			const x = MARGIN + col * CELL_WIDTH, y = MARGIN + row * CELL_HEIGHT;
			for (let dy = 0; dy < 8; dy++) {
				let bits = 0;
				for (let dx = 0; dx < 8; dx++) {
					const pixel = ((y + dy) * img.width + x + dx) * 4;
					if (img.rgba[pixel] === 0) bits |= 1 << dx;
				}
				bitmap[dy] = bits;
			}
			const char = alphabet.get(bitmap.toString("hex"));
			assert(char !== undefined, "Unreadable glyph");
			line += char;
		}
		lines.push(line);
	}
	return { lines, width: img.width, height: img.height };
}

export function readAxRows(frames) {
	const result = [];
	let current;
	for (const { lines } of frames) {
		for (const line of lines) {
			const tagged = /^(e\d+)([:+]) /.exec(line);
			const ref = tagged?.[1];
			const continued = tagged?.[2] === "+" || line.startsWith("+ ");
			const content = line.slice(tagged?.[0].length ?? 2);
			if (continued) {
				assert(current && current.ref === ref, "Continuation has the wrong ref");
				current.content += content;
			} else {
				current = { ref, content };
				result.push(current);
			}
		}
	}
	for (const row of result) {
		row.content = row.content.trimEnd().replace(/\\\\|\\u\{([0-9a-f]+)\}/g, (_, point) =>
			point ? String.fromCodePoint(Number.parseInt(point, 16)) : "\\");
	}
	return result;
}
