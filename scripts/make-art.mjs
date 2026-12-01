// Generates assets/icon.png (512x512) and assets/banner.png (1200x360).
// Pure Node (zlib), no external assets, same output on every run (fixed seed).
// Usage: node scripts/make-art.mjs
//
// The look came from an antialgorithm visual seed (glossy 3D render, earth
// colours only, seen from straight above, hand lettering, "queue"): a queue of
// glazed clay window tiles waiting on red murram, with a sponge at its head.
// paotui (跑腿) is the errand runner; it soaks up one window's state and acts
// there, one call at a time, while the queue waits.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const SS = 2; // supersampling per axis
const LIGHT = norm([-0.55, -0.62, 0.56]); // from the upper left, about 34 degrees up
const HALF = norm([LIGHT[0], LIGHT[1], LIGHT[2] + 1]); // Blinn half vector, camera straight down

function norm(v) {
	const l = Math.hypot(...v);
	return v.map(x => x / l);
}
function rng(seed) {
	return () => {
		seed |= 0;
		seed = (seed + 0x6d2b79f5) | 0;
		let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}
const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);
const mix = (a, b, t) => a.map((x, i) => x + (b[i] - x) * t);

// Earth colours only.
const MURRAM = hex("#9a4a2c"); // red laterite road dust
const MURRAM_DARK = hex("#7a3720");
const CLAYS = ["#5c3a24", "#b5552f", "#c98a2b", "#2b1d16", "#8a5a36", "#a8432a"].map(hex);
const SPONGE = hex("#d4a24c");
const PAINT = hex("#e0aa3e"); // yellow ochre enamel
const PAINT_SHADOW = hex("#2b1d16");

/** A scene drawn into a height map (px of the supersampled canvas). */
function canvas(w, h) {
	const W = w * SS, H = h * SS;
	return { w, h, W, H, height: new Float32Array(W * H), mat: new Int16Array(W * H).fill(-1), mats: [] };
}
function material(c, m) {
	c.mats.push(m);
	return c.mats.length - 1;
}
function put(c, x, y, hgt, id) {
	const i = y * c.W + x;
	if (hgt > c.height[i]) {
		c.height[i] = hgt;
		c.mat[i] = id;
	}
}

/** Value noise for the murram ground. */
function noise2(seed) {
	const r = rng(seed);
	const N = 256, g = Float32Array.from({ length: N * N }, r);
	const at = (x, y) => g[((y & (N - 1)) * N) + (x & (N - 1))];
	return (x, y) => {
		const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
		const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
		const a = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * sx;
		const b = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * sx;
		return a + (b - a) * sy;
	};
}
function ground(c, seed) {
	const n = noise2(seed), r = rng(seed + 1);
	const id = material(c, { kind: "ground" });
	for (let y = 0; y < c.H; y++)
		for (let x = 0; x < c.W; x++) {
			const hgt = 0.9 * n(x / 18, y / 18) + 0.5 * n(x / 5, y / 5);
			c.height[y * c.W + x] = hgt;
			c.mat[y * c.W + x] = id;
		}
	// grit: small stones pressed into the dust
	// clustered where tyres and feet pushed it, sparse elsewhere
	const n2 = noise2(seed + 2);
	for (let k = 0; k < (c.W * c.H) / 1400; k++) {
		const gx = r() * c.W, gy = r() * c.H;
		if (n2(gx / (90 * SS), gy / (90 * SS)) < 0.55 + r() * 0.2) continue;
		const gr = (0.8 + r() ** 3 * 5) * SS;
		dome(c, gx, gy, gr, gr * (0.25 + r() * 0.5), id);
	}
}
function dome(c, cx, cy, rad, top, id, flat = 0) {
	for (let y = Math.max(0, Math.floor(cy - rad)); y <= Math.min(c.H - 1, Math.ceil(cy + rad)); y++)
		for (let x = Math.max(0, Math.floor(cx - rad)); x <= Math.min(c.W - 1, Math.ceil(cx + rad)); x++) {
			const d = Math.hypot(x - cx, y - cy) / rad;
			if (d < 1) put(c, x, y, flat ? top * Math.min(1, (1 - d) * flat) : top * Math.sqrt(1 - d * d), id);
		}
}

/** Signed distance to a rounded rectangle centred at 0. */
function sdBox(px, py, hw, hh, r) {
	const qx = Math.abs(px) - hw + r, qy = Math.abs(py) - hh + r;
	return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}
/** A glazed clay tile shaped like a window: bevelled slab, recessed pane, title strip. */
function tile(c, cx, cy, w, h, angle, color) {
	const id = material(c, { kind: "glaze", color });
	const pane = material(c, { kind: "glaze", color: mix(color, [0.08, 0.05, 0.03], 0.45) });
	const [s, co] = [Math.sin(angle), Math.cos(angle)];
	const T = 26 * SS, B = 9 * SS, R0 = 0.5 * B;
	const ext = Math.hypot(w, h) / 2 + 2;
	for (let y = Math.max(0, Math.floor(cy - ext)); y <= Math.min(c.H - 1, Math.ceil(cy + ext)); y++)
		for (let x = Math.max(0, Math.floor(cx - ext)); x <= Math.min(c.W - 1, Math.ceil(cx + ext)); x++) {
			const lx = (x - cx) * co + (y - cy) * s, ly = -(x - cx) * s + (y - cy) * co;
			const d = sdBox(lx, ly, w / 2, h / 2, 14 * SS);
			if (d >= 0) continue;
			const depth = -d;
			let hgt = depth >= B ? T : T - B + Math.sqrt(B * B - (B - depth) ** 2);
			// recessed pane below a title strip
			const pd = sdBox(lx, ly - h * 0.09, w / 2 - 12 * SS, h / 2 - h * 0.09 - 12 * SS, 5 * SS);
			let m = id;
			if (pd < 0) {
				const pdep = Math.min(-pd, R0) / R0;
				hgt -= 4 * SS * Math.sqrt(1 - (1 - pdep) ** 2);
				m = pane;
			}
			put(c, x, y, hgt, m);
		}
}
/** A kitchen sponge: soft-edged block, open pores, matte. */
function sponge(c, cx, cy, w, h, angle, seed) {
	const id = material(c, { kind: "sponge", color: SPONGE });
	const r = rng(seed);
	const pores = Array.from({ length: Math.round((w * h) / (70 * SS * SS)) }, () => ({ x: (r() - 0.5) * w, y: (r() - 0.5) * h, rad: (1.2 + r() * r() * 5) * SS }));
	const cell = 12 * SS, grid = new Map();
	for (const p of pores) {
		const k = Math.floor(p.x / cell) + "," + Math.floor(p.y / cell);
		if (!grid.has(k)) grid.set(k, []);
		grid.get(k).push(p);
	}
	const [s, co] = [Math.sin(angle), Math.cos(angle)];
	const T = 40 * SS, B = 14 * SS;
	const ext = Math.hypot(w, h) / 2 + 2;
	for (let y = Math.max(0, Math.floor(cy - ext)); y <= Math.min(c.H - 1, Math.ceil(cy + ext)); y++)
		for (let x = Math.max(0, Math.floor(cx - ext)); x <= Math.min(c.W - 1, Math.ceil(cx + ext)); x++) {
			const lx = (x - cx) * co + (y - cy) * s, ly = -(x - cx) * s + (y - cy) * co;
			const d = sdBox(lx, ly, w / 2, h / 2, 18 * SS);
			if (d >= 0) continue;
			const depth = -d;
			let hgt = depth >= B ? T : T - B + Math.sqrt(B * B - (B - depth) ** 2);
			const gx = Math.floor(lx / cell), gy = Math.floor(ly / cell);
			for (let oy = -1; oy <= 1; oy++)
				for (let ox = -1; ox <= 1; ox++)
					for (const p of grid.get(gx + ox + "," + (gy + oy)) ?? []) {
						const pd = Math.hypot(lx - p.x, ly - p.y) / p.rad;
						if (pd < 1) hgt = Math.min(hgt, T - p.rad * 1.6 * Math.sqrt(1 - pd * pd));
					}
			put(c, x, y, hgt, id);
		}
}

/** Hand-lettered word: brush strokes stamped along jittered skeletons. */
const GLYPHS = {
	p: { adv: 0.98, strokes: [line([0.02, 0.02], [0.04, 1.5]), arc(0.44, 0.52, 0.4, 0.47, -2.6, 2.75)] },
	a: { adv: 1.0, strokes: [arc(0.4, 0.55, 0.38, 0.45, -0.35, -6.05), line([0.82, 0.08], [0.8, 0.86], [0.9, 1.0])] },
	o: { adv: 0.98, strokes: [arc(0.44, 0.52, 0.42, 0.49, -1.5, 4.85)] },
	t: { adv: 0.7, strokes: [line([0.28, -0.48], [0.3, 0.78], [0.38, 0.96], [0.62, 0.98]), line([0.0, 0.08], [0.64, 0.02])] },
	u: { adv: 1.0, strokes: [line([0.04, 0.02], [0.06, 0.62], [0.2, 0.92], [0.45, 0.99], [0.66, 0.88], [0.78, 0.55]), line([0.8, 0.0], [0.8, 0.84], [0.9, 1.0])] },
	i: { adv: 0.42, strokes: [line([0.12, 0.06], [0.14, 1.0]), line([0.12, -0.42], [0.15, -0.36])] },
};
function line(...pts) {
	const out = [];
	for (let i = 0; i + 1 < pts.length; i++)
		for (let t = 0; t < 1; t += 0.02) out.push([pts[i][0] + (pts[i + 1][0] - pts[i][0]) * t, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * t]);
	out.push(pts.at(-1));
	return out;
}
function arc(cx, cy, rx, ry, a0, a1) {
	const out = [], n = Math.ceil(Math.abs(a1 - a0) / 0.03);
	for (let i = 0; i <= n; i++) {
		const a = a0 + ((a1 - a0) * i) / n;
		out.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
	}
	return out;
}
function letter(c, word, x0, base, xh, seed) {
	const r = rng(seed);
	const paint = material(c, { kind: "paint", color: PAINT });
	const shade = material(c, { kind: "paintflat", color: PAINT_SHADOW });
	const brush = (pts, dx, dy, width, top, id, wseed) => {
		const rr = rng(wseed);
		const phase = rr() * 6, dir = rr() < 0.5 ? 1 : -1;
		for (let i = 0; i < pts.length; i++) {
			const t = i / (pts.length - 1);
			// the brush loads at the start, thins as it runs dry, blunt ends
			const w = width * (1.08 - 0.28 * t + 0.08 * Math.sin(phase + t * 7 * dir));
			const [px, py] = pts[i];
			const prev = pts[Math.max(0, i - 1)], next = pts[Math.min(pts.length - 1, i + 1)];
			const steps = Math.max(1, Math.ceil(Math.hypot(next[0] - prev[0], next[1] - prev[1]) / 2));
			for (let k = 0; k < steps; k++) dome(c, px + dx + ((next[0] - px) * k) / steps, py + dy + ((next[1] - py) * k) / steps, w / 2, top, id, 5);
		}
	};
	let x = x0;
	for (const ch of word) {
		const g = GLYPHS[ch];
		const tilt = (r() - 0.5) * 0.09, lift = (r() - 0.5) * 0.07 * xh, scale = 1 + (r() - 0.5) * 0.08;
		const strokes = g.strokes.map(s => {
			// each point drifts a little; whole letter tilts and sits off the baseline
			let drift = [0, 0];
			return s.map(([u, v]) => {
				drift = [drift[0] * 0.9 + (r() - 0.5) * 0.012, drift[1] * 0.9 + (r() - 0.5) * 0.012];
				const lx = (u + drift[0]) * xh * scale, ly = (v + drift[1]) * xh * scale;
				return [x + lx * Math.cos(tilt) - ly * Math.sin(tilt), base - xh + lift + lx * Math.sin(tilt) + ly * Math.cos(tilt)];
			});
		});
		const width = xh * 0.16;
		for (const s of strokes) brush(s, 7 * SS, 6 * SS, width, 0.8 * SS, shade, Math.floor(r() * 1e9)); // painted drop shadow
		for (const s of strokes) brush(s, 0, 0, width, 1.6 * SS, paint, Math.floor(r() * 1e9));
		x += g.adv * xh * scale + xh * 0.12 * (0.8 + r() * 0.4);
	}
}

/** Light the height map and downsample to RGBA. */
function shade(c, cornerRadius = 0) {
	const { W, H, height, mat, mats } = c;
	// ambient occlusion from a blurred height map
	const blur = boxBlur(boxBlur(height, W, H, 9 * SS), W, H, 9 * SS);
	const rgb = new Float32Array(W * H * 3);
	const hAt = (x, y) => height[Math.min(H - 1, Math.max(0, y)) * W + Math.min(W - 1, Math.max(0, x))];
	const tanE = LIGHT[2] / Math.hypot(LIGHT[0], LIGHT[1]);
	const sx = LIGHT[0] / Math.hypot(LIGHT[0], LIGHT[1]), sy = LIGHT[1] / Math.hypot(LIGHT[0], LIGHT[1]);
	const gn = noise2(77);
	for (let y = 0; y < H; y++)
		for (let x = 0; x < W; x++) {
			const i = y * W + x, h0 = height[i], m = mats[mat[i]];
			const nx = (hAt(x - 1, y) - hAt(x + 1, y)) / 2, ny = (hAt(x, y - 1) - hAt(x, y + 1)) / 2;
			const N = norm([nx, ny, 1]);
			let lit = 1;
			for (let t = 1; t < 90 * SS; t += 1 + (t >> 4)) {
				const hx = hAt(Math.round(x + sx * t), Math.round(y + sy * t));
				if (hx > h0 + t * tanE) {
					lit = Math.max(0.0, Math.min(lit, 1 - (hx - h0 - t * tanE) / (3 * SS)));
					if (lit === 0) break;
				}
			}
			const ao = Math.max(0.35, 1 - Math.max(0, blur[i] - h0) / (22 * SS));
			const ndl = Math.max(0, N[0] * LIGHT[0] + N[1] * LIGHT[1] + N[2] * LIGHT[2]);
			const ndh = Math.max(0, N[0] * HALF[0] + N[1] * HALF[1] + N[2] * HALF[2]);
			let base, spec = 0;
			if (m.kind === "ground") {
				const t = gn(x / (60 * SS), y / (60 * SS));
				base = mix(MURRAM_DARK, MURRAM, 0.35 + 0.65 * t);
				spec = 0.04 * Math.pow(ndh, 8);
			} else if (m.kind === "glaze") {
				base = m.color;
				spec = 0.85 * Math.pow(ndh, 90) + 0.12 * Math.pow(ndh, 12);
			} else if (m.kind === "paint") {
				base = m.color;
				spec = 0.55 * Math.pow(ndh, 60);
			} else if (m.kind === "paintflat") {
				base = m.color;
				spec = 0.05 * Math.pow(ndh, 10);
			} else {
				base = m.color;
				spec = 0.03 * Math.pow(ndh, 4);
			}
			// rim of warm bounce light from the murram, sky fill from above
			const fill = 0.22 + 0.1 * N[2];
			for (let k = 0; k < 3; k++) {
				const bounce = k === 0 ? 0.05 : k === 1 ? 0.02 : 0.0;
				rgb[i * 3 + k] = (base[k] * (fill + 0.95 * ndl * lit) + bounce * (1 - N[2]) * 4) * ao + spec * lit * (0.95 + 0.05 * k * -1);
			}
		}
	// downsample, gamma-ish tone, optional rounded tile mask
	const out = Buffer.alloc(c.w * c.h * 4);
	for (let y = 0; y < c.h; y++)
		for (let x = 0; x < c.w; x++) {
			const acc = [0, 0, 0];
			let cover = 0;
			for (let j = 0; j < SS; j++)
				for (let k = 0; k < SS; k++) {
					const X = x * SS + k, Y = y * SS + j, i = Y * W + X;
					for (let q = 0; q < 3; q++) acc[q] += rgb[i * 3 + q];
					if (cornerRadius) {
						const px = (X + 0.5) / SS, py = (Y + 0.5) / SS;
						if (sdBox(px - c.w / 2, py - c.h / 2, c.w / 2, c.h / 2, cornerRadius) < 0) cover++;
					} else cover++;
				}
			const o = (y * c.w + x) * 4;
			for (let q = 0; q < 3; q++) out[o + q] = Math.round(255 * Math.min(1, Math.pow(Math.max(0, acc[q] / (SS * SS)), 1 / 1.15)));
			out[o + 3] = Math.round((255 * cover) / (SS * SS));
		}
	return out;
}
function boxBlur(src, W, H, r) {
	const tmp = new Float32Array(W * H), out = new Float32Array(W * H);
	for (let y = 0; y < H; y++) {
		let s = 0;
		for (let x = -r; x <= r; x++) s += src[y * W + Math.min(W - 1, Math.max(0, x))];
		for (let x = 0; x < W; x++) {
			tmp[y * W + x] = s / (2 * r + 1);
			s += src[y * W + Math.min(W - 1, x + r + 1)] - src[y * W + Math.max(0, x - r)];
		}
	}
	for (let x = 0; x < W; x++) {
		let s = 0;
		for (let y = -r; y <= r; y++) s += tmp[Math.min(H - 1, Math.max(0, y)) * W + x];
		for (let y = 0; y < H; y++) {
			out[y * W + x] = s / (2 * r + 1);
			s += tmp[Math.min(H - 1, y + r + 1) * W + x] - tmp[Math.max(0, y - r) * W + x];
		}
	}
	return out;
}

/** A queue of tiles from (x0,y0) heading along angle, placed by eye: gaps and turns vary. */
function queue(c, x0, y0, dir, count, seed, size) {
	const r = rng(seed);
	let x = x0, y = y0;
	for (let k = 0; k < count; k++) {
		const step = size * (1.18 + r() * 0.3);
		const side = (r() - 0.5) * size * 0.7;
		x += Math.cos(dir) * step - Math.sin(dir) * side * 0.5;
		y += Math.sin(dir) * step + Math.cos(dir) * side * 0.5;
		tile(c, x, y, size * (1.2 + r() * 0.2), size * (0.92 + r() * 0.16), dir + (r() - 0.5) * 0.9, CLAYS[Math.floor(r() * CLAYS.length)]);
	}
}

// PNG encode (RGBA, filter 0 per row)
const crcTable = Array.from({ length: 256 }, (_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c >>> 0;
});
const crc = buf => {
	let c = 0xffffffff;
	for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type), data]);
	const sum = Buffer.alloc(4);
	sum.writeUInt32BE(crc(body));
	return Buffer.concat([len, body, sum]);
};
function png(w, h, rgba) {
	const raw = Buffer.alloc((w * 4 + 1) * h);
	for (let y = 0; y < h; y++) rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(w, 0);
	ihdr.writeUInt32BE(h, 4);
	ihdr.set([8, 6, 0, 0, 0], 8);
	return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const assets = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "assets");
mkdirSync(assets, { recursive: true });

// Icon: the queue comes in off the top-right edge; the sponge at its head sits low left.
{
	const c = canvas(512, 512);
	ground(c, 11);
	const S = SS;
	queue(c, 168 * S, 372 * S, -0.83, 4, 5, 92 * S);
	sponge(c, 150 * S, 378 * S, 170 * S, 118 * S, -0.83 + 0.28, 3);
	writeFileSync(path.join(assets, "icon.png"), png(512, 512, shade(c, 96)));
}
// Banner: painted name on the murram, the queue running off the right edge.
{
	const c = canvas(1200, 360);
	ground(c, 23);
	const S = SS;
	letter(c, "paotui", 58 * S, 214 * S, 112 * S, 9);
	queue(c, 850 * S, 200 * S, -0.1, 5, 17, 92 * S);
	sponge(c, 836 * S, 214 * S, 160 * S, 112 * S, 0.24, 4);
	writeFileSync(path.join(assets, "banner.png"), png(1200, 360, shade(c)));
}
console.log("wrote assets/icon.png and assets/banner.png");
