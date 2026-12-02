import { AX_GLYPHS } from "./ax-glyphs.mjs";
import { encodePng } from "./blank.mjs";

export const MAX_EDGE = 1568;
export const MARGIN = 4;
export const CELL_WIDTH = 9;
export const CELL_HEIGHT = 10;
const COLS = Math.floor((MAX_EDGE - 2 * MARGIN) / CELL_WIDTH);
const ROWS = Math.floor((MAX_EDGE - 2 * MARGIN) / CELL_HEIGHT);

function nodeRef(line) {
	// Skip quoted labels, including labels that themselves contain [ref=eN].
	for (const match of line.matchAll(/"(?:\\.|[^"\\])*"|\[ref=(e\d{1,20})\]/g)) {
		if (match[1]) return match;
	}
}

function ascii(line) {
	// Escape unsupported glyphs without losing the label, and distinguish literal
	// backslashes from the escapes. Preserve trailing spaces through raster padding.
	const escaped = line.replace(/\\|[^\x20-\x7e]/gu, char =>
		char === "\\" ? "\\\\" : "\\u{" + char.codePointAt(0).toString(16) + "}");
	return escaped.replace(/ +$/, spaces => "\\u{20}".repeat(spaces.length));
}

function raster(rows) {
	const width = 2 * MARGIN + CELL_WIDTH * Math.max(...rows.map(row => row.length));
	const height = 2 * MARGIN + CELL_HEIGHT * rows.length;
	const rgba = Buffer.alloc(width * height * 4, 255);
	for (let row = 0; row < rows.length; row++) {
		const y = MARGIN + row * CELL_HEIGHT;
		for (let col = 0; col < rows[row].length; col++) {
			const x = MARGIN + col * CELL_WIDTH;
			const glyph = (rows[row].charCodeAt(col) - 32) * 8;
			for (let dy = 0; dy < 8; dy++) {
				const bits = AX_GLYPHS[glyph + dy];
				for (let dx = 0; dx < 8; dx++) {
					if (!(bits & (1 << dx))) continue;
					const pixel = ((y + dy) * width + x + dx) * 4;
					rgba.fill(0, pixel, pixel + 3);
				}
			}
		}
	}
	return encodePng({ width, height, rgba });
}

export function renderAxFrames(tree) {
	const pages = [], refs = new Set();
	let rows = [];
	const write = row => {
		rows.push(row);
		if (rows.length === ROWS) {
			pages.push(raster(rows));
			rows = [];
		}
	};
	for (let line of tree.split(/\r?\n/)) {
		const match = nodeRef(line);
		const ref = match?.[1];
		if (ref) {
			refs.add(ref);
			line = line.slice(0, match.index).replace(/ $/, "") + line.slice(match.index + match[0].length);
		}
		const content = ascii(line);
		let prefix = ref ? ref + ": " : "  ";
		let offset = 0;
		do {
			const end = offset + COLS - prefix.length;
			write(prefix + content.slice(offset, end));
			offset = end;
			prefix = ref ? ref + "+ " : "+ ";
		} while (offset < content.length);
	}
	if (rows.length) pages.push(raster(rows));
	return { pages, refCount: refs.size };
}
