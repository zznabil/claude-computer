import { AX_GLYPHS } from "./ax-glyphs.mjs";
import { encodePng } from "./blank.mjs";

export const MAX_EDGE = 1568;
export const MARGIN = 4;
export const CELL_WIDTH = 9;
export const CELL_HEIGHT = 10;
export const MAX_COLUMNS = 100;
export const MAX_PAGES = 12;
// Longest supported ref prefix (e + 20 digits + delimiter) plus one content cell.
export const MIN_FRAME_EDGE = 2 * MARGIN + 24 * CELL_WIDTH;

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

export function renderAxFrame({ rows, width, height }) {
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

export function layoutAxFrames(tree, maxEdge = MAX_EDGE) {
	const edge = Math.min(maxEdge, MAX_EDGE);
	if (edge < MIN_FRAME_EDGE) return undefined;
	const maxColumns = Math.min(MAX_COLUMNS, Math.floor((edge - 2 * MARGIN) / CELL_WIDTH));
	const maxRows = Math.floor((edge - 2 * MARGIN) / CELL_HEIGHT);
	const pages = [], refs = new Set(), shownRefs = new Set();
	const pageSizes = [];
	let pageCount = 0, rowCount = 0, cols = 0, rows = [];
	let totalPixels = 0, shownTextChars = 0, shownLines = 0;
	const widthFor = count => 2 * MARGIN + CELL_WIDTH * count;
	const heightFor = count => 2 * MARGIN + CELL_HEIGHT * count;
	const finishPage = () => {
		const size = { width: widthFor(cols), height: heightFor(rowCount) };
		pageSizes.push(size);
		totalPixels += size.width * size.height;
		if (rows.length) {
			pages.push({ rows, width: widthFor(Math.max(...rows.map(row => row.length))), height: heightFor(rows.length) });
		}
		pageCount++;
		rows = [];
		rowCount = cols = 0;
	};
	const write = (row, show) => {
		cols = Math.max(cols, row.length);
		if (show) rows.push(row);
		if (++rowCount === maxRows) finishPage();
	};
	for (const original of tree.split(/\r?\n/)) {
		let line = original;
		const match = nodeRef(line);
		const ref = match?.[1];
		if (ref) {
			refs.add(ref);
			line = line.slice(0, match.index).replace(/ $/, "") + line.slice(match.index + match[0].length);
		}
		const content = ascii(line);
		let prefix = ref ? ref + ": " : "  ";
		const lineWidth = maxColumns - prefix.length;
		const lineRows = Math.max(1, Math.ceil(content.length / lineWidth));
		// Keep complete source lines so the capped images and text being compared
		// cover the same nodes, including at the final page boundary.
		const show = pageCount * maxRows + rowCount + lineRows <= MAX_PAGES * maxRows;
		if (show) {
			shownTextChars += Array.from(original).length + (shownLines ? 1 : 0);
			shownLines++;
			if (ref) shownRefs.add(ref);
		}
		let offset = 0;
		do {
			const end = offset + lineWidth;
			write(prefix + content.slice(offset, end), show);
			offset = end;
			prefix = ref ? ref + "+ " : "+ ";
		} while (offset < content.length);
	}
	if (rowCount) finishPage();
	return { pages, pageSizes, refCount: shownRefs.size, totalRefCount: refs.size, pageCount, totalPixels, shownTextChars };
}
