// Usage: node test/eval-issue-24.mjs [window-id]
// Without an ID, use an open Excel, Settings, or File Explorer window.
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { layoutAxFrames, renderAxFrame } from "../server/ax-frames.mjs";
import { treeFrames } from "../server/tools.mjs";
import { readAxFrame, readAxRows } from "./ax-frame-ocr.mjs";
import { startServer, textOf } from "./client.mjs";

const server = startServer();
try {
	await server.init();
	const call = async (tool, args) => {
		const reply = await server.call(tool, args);
		assert(!reply.isError, tool + ": " + textOf(reply));
		return reply;
	};
	const windows = JSON.parse(textOf(await call("list_windows", {})));
	const window = process.argv[2]
		? windows.find(w => w.id === process.argv[2])
		: windows.find(w => /^(?:Microsoft )?Excel$/i.test(w.app))
			?? windows.find(w => /^(Settings|File Explorer|Windows Explorer)$/i.test(w.app) && w.height >= 200);
	assert(window, "Open an Excel, Settings, or File Explorer window, or pass another window ID");
	const options = { target: window.id, all: true, maxNodes: 1600, maxDepth: 22 };
	const original = textOf(await call("ax_tree", options));
	const metadata = /\nnodes=(\?|\d+)([^\n]*)(?:\n(covered: [^\n]*))?$/.exec(original);
	assert(metadata, "Missing AX tree metadata");
	const raw = original.slice(0, metadata.index);
	// Excel can change its tree, and reassign refs, between two native snapshots.
	// Feed the same live snapshot to the production formatter for the paired eval.
	const content = treeFrames({
		text: raw,
		nodeCount: metadata[1],
		truncated: metadata[2].includes("truncated"),
		covered: Boolean(metadata[3]),
	});
	const summary = textOf({ content });
	const images = content.filter(block => block.type === "image");
	const layout = layoutAxFrames(raw);
	const fallback = images.length === 0;
	if (fallback) assert.match(summary, /Frames would cost .* as text; returned text\.$/);
	const pngs = fallback ? layout.pages.map(renderAxFrame) : images.map(block => Buffer.from(block.data, "base64"));
	const frames = pngs.map(readAxFrame);
	const recovered = readAxRows(frames);
	const label = /^\s*-\s+\S+\s+("(?:\\.|[^"\\])*")/;
	const plannedRefs = new Set(layout.pages.flatMap(page =>
		page.rows.map(row => /^e(\d+): /.exec(row)?.[1]).filter(Boolean).map(ref => "e" + ref)));
	const expected = new Map();
	for (const line of raw.split(/\r?\n/)) {
		const tagged = /^\s*-\s+\S+\s+("(?:\\.|[^"\\])*") \[ref=(e\d+)\]/.exec(line);
		if (tagged && plannedRefs.has(tagged[2])) expected.set(tagged[2], tagged[1]);
	}
	assert(expected.size >= 20, "The target tree has fewer than 20 distinct labelled refs");
	const actual = new Map(recovered.filter(row => row.ref).map(row => [row.ref, label.exec(row.content)?.[1]]));
	assert.equal(actual.size, layout.refCount, "Decoded ref count differs from the frame layout");
	if (!fallback) assert.equal(actual.size, Number(/\brefs=(\d+)/.exec(summary)?.[1]));
	const candidates = [...expected.keys()];
	for (let i = 0; i < 20; i++) {
		const j = i + randomInt(candidates.length - i);
		[candidates[i], candidates[j]] = [candidates[j], candidates[i]];
	}
	const picked = candidates.slice(0, 20);
	const wrong = picked.filter(ref => expected.get(ref) !== actual.get(ref));
	const chars = Array.from(original).length;
	const imageTokens = frames.reduce((tokens, frame) => tokens + frame.width * frame.height / 750, 0);
	console.log(window.app + " AX tree: nodes=" + metadata[1] + ", refs shown=" + actual.size);
	console.log("Text: " + chars + " chars, ~" + (chars / 4).toFixed(1) + " tokens");
	console.log("Frames: " + frames.map(frame => frame.width + "x" + frame.height).join(", ") +
		", ~" + imageTokens.toFixed(1) + " image tokens");
	if (fallback) {
		console.log("Decision: " + summary.split("\n").at(-1));
	} else {
		const summaryTokens = Array.from(summary).length / 4;
		assert(imageTokens + summaryTokens < chars / 4, "The frame response costs more than text");
		console.log("Summary: ~" + summaryTokens.toFixed(1) + " text tokens; total frame response " +
			(100 * (1 - (imageTokens + summaryTokens) / (chars / 4))).toFixed(1) + "% below text estimate");
	}
	assert.equal(wrong.length, 0, "PNG ref/label mismatch for " + wrong.join(", "));
	console.log("PASS " + picked.length + "/20 random refs and labels recovered from PNG pixels");
	const wire = await call("ax_tree", { ...options, format: "frames" });
	const wireImages = wire.content.filter(block => block.type === "image");
	if (wireImages.length > 0) {
		assert.match(textOf(wire), /Use ax_find/);
		readAxFrame(Buffer.from(wireImages[0].data, "base64"));
		console.log("PASS ax_tree format=frames returned " + wireImages.length + " live PNG pages and the ref guidance");
	} else {
		assert.match(textOf(wire), /Frames would cost .* as text; returned text\.$/);
		console.log("PASS ax_tree format=frames returned text with the cost comparison");
	}
	console.log("Vision-model reading and actions were not evaluated");
} catch (error) {
	console.error("FAIL " + error.message);
	process.exitCode = 1;
} finally {
	server.close();
}
