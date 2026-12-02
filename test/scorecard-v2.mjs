import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cropScale, decodePng, isUniform } from "../server/blank.mjs";
import { readAxFrame, readAxRows } from "./ax-frame-ocr.mjs";

const formPath = fileURLToPath(new URL("./scorecard-form.ps1", import.meta.url));
const clipboardPath = fileURLToPath(new URL("./scorecard-clipboard.ps1", import.meta.url));
const frame = reply => /input coordinate frame (\d+x\d+)/.exec(reply.text)?.[1];
const images = reply => reply.content.filter(block => block.type === "image").map(block => Buffer.from(block.data, "base64"));
const image = reply => {
	const [bytes] = images(reply);
	return bytes && decodePng(bytes);
};
const dimensions = pixels => `${pixels.width}x${pixels.height}`;
const caps = { maxWidth: 1024, maxHeight: 600 };
const sign = box => [box.x, box.y, box.width, box.height];
const equalPixels = (a, b) => a && b && dimensions(a) === dimensions(b) && a.rgba.equals(b.rgba);
const quote = s => `'${s.replace(/'/g, "''")}'`;

export const V2_BUDGETS = {
	delta: 3500, gpu_blank: 6000, save_as: 4000, browser_chrome: 5000, appcontainer: 3000,
	menustrip: 2500, stale_refs: 2000, clipboard: 1500, ax_frames: 4000, multi_monitor_dpi: 4000, escape_gate: 6000,
};

export function scorecardV2({ ob, call, parse, windows, wait, sleep, dir, record, detail, isolatedClipboard }) {
	const children = new Map();
	const chrome = [process.env.PAOTUI_SCORECARD_CHROMIUM,
		"C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
		"C:/Program Files/Microsoft/Edge/Application/msedge.exe",
		"C:/Program Files/Google/Chrome/Application/chrome.exe",
		"C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe"].find(file => file && existsSync(file));
	let sequence = 0;
	const tag = name => `paotui-${process.pid}-${name}-${++sequence}`;
	const check = (name, result) => record(name, V2_BUDGETS[name], result);
	const skip = (name, note) => check(name, { setup: false, note });
	const find = async (target, title, client = ob.call) => {
		const reply = await client("ax_find", { target, title, exact: true, limit: 1 });
		return { reply, node: parse(reply)?.[0] };
	};
	const launch = (exe, args, tracked = true) => {
		const child = spawn(exe, args, { stdio: "ignore" });
		child.on("error", () => {});
		if (tracked && child.pid) children.set(child.pid, child);
		return child;
	};
	const stop = child => {
		if (!child?.pid || !children.delete(child.pid) || child.exitCode !== null || child.signalCode !== null) return;
		try { execFileSync("taskkill.exe", ["/T", "/F", "/PID", String(child.pid)], { stdio: "ignore", windowsHide: true }); } catch {}
	};
	const ownedWindow = (child, title) => wait(async () => (await windows()).find(w => w.pid === child.pid && w.title === title));
	const form = async (title, ...options) => {
		const child = launch("powershell.exe", ["-NoProfile", "-STA", "-File", formPath, "-Title", title, ...options]);
		return { child, win: await ownedWindow(child, title) };
	};
	const localPoint = (win, node) => ({ x: node.x + node.width / 2 - win.x, y: node.y + node.height / 2 - win.y });
	const press = (target, keys, client = ob.call) => client("press_keys", { target, keys });
	const screenshot = (target, options = caps, client = ob.call) => client("screenshot", { target, ...options });
	const combine = (...calls) => ({
		ms: calls.reduce((sum, r) => sum + r.ms, 0), isError: calls.some(r => r.isError), timedOut: calls.some(r => r.timedOut),
		text: calls.map(r => r.text.split("\n")[0]).join(" | "),
	});
	const discoveryFailure = (name, reply, note) => check(name, { call: reply, effect: false, note });
	const browser = (profile, args) => launch(chrome, [
		`--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-background-mode",
		"--disable-extensions", "--disable-session-crashed-bubble", ...args,
	]);
	const foreground = target => wait(async () => (await windows()).find(w => w.id === target && w.focused), 2200);
	const focus = async (target, node) => {
		if ((await windows()).some(w => w.id === target && w.focused)) return true;
		if (node?.ref) await ob.call("element_focus", { ref: node.ref });
		return !!await foreground(target);
	};
	const activateTitle = w => execFileSync("powershell.exe", ["-NoProfile", "-Command",
		`$shell=New-Object -ComObject WScript.Shell; [void]$shell.AppActivate(${quote(w.title)})`], { windowsHide: true, stdio: "ignore" });
	const positionBrowser = (target, maximize = false) => {
		const command = "Add-Type -AssemblyName System.Windows.Forms; Add-Type -Name Native -Namespace Scorecard -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int cx,int cy,uint flags); [DllImport(\"user32.dll\")] public static extern bool ShowWindowAsync(IntPtr h,int n); [DllImport(\"user32.dll\")] public static extern bool IsZoomed(IntPtr h);'; " +
			`$h=[IntPtr]${Number(target)}; [void][Scorecard.Native]::SetWindowPos($h,[IntPtr](-1),0,0,0,0,19); ` +
			(maximize ? "[void][Scorecard.Native]::ShowWindowAsync($h,3); Start-Sleep -Milliseconds 250; " : "") +
			"$s=[Windows.Forms.Screen]::FromHandle($h); $b=$s.Bounds; $a=$s.WorkingArea; [pscustomobject]@{ zoomed=[Scorecard.Native]::IsZoomed($h); bounds=@($b.Left,$b.Top,$b.Right,$b.Bottom); work=@($a.Left,$a.Top,$a.Right,$a.Bottom) } | ConvertTo-Json -Compress";
		return JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-Command", command], { encoding: "utf8", windowsHide: true }));
	};
	const actions = {
		async delta() {
			const scratch = await form(tag("delta"));
			try {
				const w = scratch.win;
				const node = w && (await find(w.id, "Change patch")).node;
				if (!node) return skip("delta", "scratch patch button was unavailable");
				// Make the input frame strictly smaller than the window so a silent recapture at default caps is observable.
				const small = { maxWidth: 600, maxHeight: 340 };
				const before = image(await screenshot(w.id, small));
				if (!before || isUniform(before)) return skip("delta", "observer could not capture the seeded patch");
				const full = await screenshot(w.id, small, call);
				const still = await screenshot(w.id, { changes: true }, call);
				const point = localPoint(w, node);
				const click = await call("click", { target: w.id, frame: "window", ...point });
				await sleep(180);
				const changed = await screenshot(w.id, { changes: true }, call);
				const zoom = await screenshot(w.id, { region: { x: 0, y: 0, width: 8, height: 8 } }, call);
				const after = image(await screenshot(w.id, small));
				const cropped = image(changed);
				const found = /^changes \S+ (\{[^\r\n]+\}); input coordinate frame/.exec(changed.text);
				const box = found && parse({ text: found[1] });
				const inside = box && box.x >= 0 && box.y >= 0 && box.x + box.width <= before.width && box.y + box.height <= before.height;
				const scale = { x: before.width / w.width, y: before.height / w.height };
				const px = Math.round((point.x - 42) * scale.x), py = Math.round(point.y * scale.y);
				const sample = img => img?.rgba.subarray((py * img.width + px) * 4, (py * img.width + px) * 4 + 3);
				const painted = after && sample(before).equals(Buffer.from([255, 255, 255])) && sample(after).equals(Buffer.from([255, 255, 0]));
				const placed = inside && after && cropped && px >= box.x && px < box.x + box.width && py >= box.y && py < box.y + box.height
					&& equalPixels(cropped, cropScale(after, box, box.width, box.height));
				const area = box && box.width * box.height / (before.width * before.height);
				const unchanged = /^no change\b/.test(still.text) && images(still).length === 0;
				const preserved = [full, still, changed, zoom].every(r => frame(r) === dimensions(before));
				detail("delta", { frame: dimensions(before), box, area, painted: !!painted, placed: !!placed, unchanged, preserved });
				check("delta", { call: combine(full, still, click, changed, zoom), effect: equalPixels(image(full), before) && painted && placed && area < 0.10 && unchanged && preserved,
					note: `painted=${painted} placed=${placed} area=${area} unchanged=${unchanged} preserved=${preserved}; ${changed.text}` });
			} finally { stop(scratch.child); }
		},
		async gpu_blank() {
			if (!chrome) return skip("gpu_blank", "no Chromium binary found");
			const title = tag("gpu");
			const page = `<title>${title}</title><style>body{background:linear-gradient(90deg,blue 50%,yellow 50%);font:72px Arial}</style><p>${title}</p>`;
			const child = browser(path.join(dir, title), [`--app=data:text/html,${encodeURIComponent(page)}`, "--window-size=850,600"]);
			let native;
			try {
				const w = await ownedWindow(child, title);
				if (!w) return skip("gpu_blank", "owned Chromium app window did not appear");
				positionBrowser(w.id);
				const displays = parse(await ob.call("list_displays")) ?? [];
				const display = displays.find(d => w.x + w.width / 2 >= d.x && w.x + w.width / 2 < d.x + d.width && w.y + w.height / 2 >= d.y && w.y + w.height / 2 < d.y + d.height);
				if (!display) return skip("gpu_blank", "observer could not locate the app's display");
				const targets = ["display:active", `display:${display.id}`];
				const seeds = [];
				for (const target of targets) seeds.push(await screenshot(target, { maxWidth: 480, maxHeight: 270 }, call));
				const normal = await screenshot(w.id, caps, call);
				// Maximize only the exact HWND already matched to the owned Chromium process.
				const geometry = positionBrowser(w.id, true);
				const maxWindow = (await windows()).find(x => x.id === w.id && x.pid === child.pid);
				const edges = maxWindow && [maxWindow.x, maxWindow.y, maxWindow.x + maxWindow.width, maxWindow.y + maxWindow.height];
				const taskbarContact = edges && geometry.work.some((edge, i) => edge !== geometry.bounds[i] && Math.abs(edge - edges[i]) <= 16);
				if (!geometry.zoomed || !taskbarContact) return skip("gpu_blank", "maximized Chromium did not reach the display's reserved taskbar edge");
				await sleep(200);
				const maxi = await call("observe", { target: w.id, ...caps });
				const zooms = [];
				for (const target of targets) zooms.push(await screenshot(target, { region: { x: 0, y: 0, width: 8, height: 8 } }, call));
				native = await form(tag("native"));
				if (!native.win) return skip("gpu_blank", "native WinForms control window did not appear");
				const ordinary = await screenshot(native.win.id, caps, call);
				const colourful = r => { const px = image(r); return !!px && !isUniform(px); };
				const seededPixels = reply => {
					const px = image(reply);
					if (!px || isUniform(px)) return false;
					const at = x => px.rgba.subarray((Math.floor(px.height * 0.65) * px.width + Math.floor(px.width * x)) * 4);
					const blue = at(0.25), yellow = at(0.75);
					return blue[0] < 20 && blue[1] < 20 && blue[2] > 235 && yellow[0] > 235 && yellow[1] > 235 && yellow[2] < 20;
				};
				const preserved = seeds.every((r, i) => frame(r) && frame(r) === frame(zooms[i]));
				const noFalseBlank = colourful(ordinary) && !/^blank:/m.test(ordinary.text);
				const evidence = { normal: seededPixels(normal), maximized: seededPixels(maxi), taskbarContact, displayFramesPreserved: preserved, nativeNoFalseBlank: noFalseBlank,
					normalRecovered: /uses screen pixels/.test(normal.text), maximizedRecovered: /uses screen pixels/.test(maxi.text) };
				detail("gpu_blank", evidence);
				check("gpu_blank", { call: combine(...seeds, normal, maxi, ...zooms, ordinary), effect: evidence.normal && evidence.maximized && preserved && noFalseBlank, note: JSON.stringify(evidence) });
			} finally { stop(native?.child); stop(child); }
		},
		async save_as() {
			const name = tag("notepad");
			const source = path.join(dir, `${name}.txt`), dest = path.join(dir, `${name}-saved.txt`);
			const contents = `Scorecard Save As ${name}\r\nsecond line`;
			writeFileSync(source, contents);
			const existing = new Set((await windows()).map(w => w.id));
			launch("notepad.exe", [source], false);
			const w = await wait(async () => (await windows()).find(w => w.title.includes(name) && /notepad/i.test(w.app)));
			if (!w) return skip("save_as", "scratch Notepad document did not open");
			let dialog;
			try {
				const edit = parse(await ob.call("ax_find", { target: w.id, role: "textfield", limit: 1 }))?.[0];
				if (edit?.value?.replace(/\r\n/g, "\n").trimEnd() !== contents.replace(/\r\n/g, "\n")) return skip("save_as", "observer could not read the seeded scratch Notepad document");
				await ob.call("element_focus", { ref: edit.ref });
				if ((await ob.call("raise_window", { id: w.id })).isError) return skip("save_as", "observer could not raise the scratch Notepad window");
				const existingDialogs = new Set((await windows()).map(win => win.id));
				const save = await call("press_keys", { target: w.id, keys: "ctrl+shift+s", takeover: true });
				const dlg = await wait(async () => (await windows()).find(d => !existingDialogs.has(d.id) && d.pid === w.pid && /^Save As$/i.test(d.title)), 2600);
				const owner = dlg && execFileSync("powershell.exe", ["-NoProfile", "-Command", "Add-Type -Name Native -Namespace Scorecard -MemberDefinition '[DllImport(\"user32.dll\")] public static extern IntPtr GetAncestor(IntPtr h,uint flags);'; " +
					`[Scorecard.Native]::GetAncestor([IntPtr]${Number(dlg.id)},3).ToInt64()`], { encoding: "utf8", windowsHide: true }).trim();
				if (!dlg || owner !== w.id) return check("save_as", { call: save, effect: false, note: "scratch Notepad did not open an owned Save As dialog" });
				dialog = dlg;
				const file = await call("ax_find", { target: dlg.id, role: "textfield", title: "File name:", limit: 1 });
				const field = parse(file)?.[0];
				if (!field?.ref) return discoveryFailure("save_as", combine(save, file), "server did not discover the Save As filename field");
				const set = await call("element_set_value", { ref: field.ref, value: dest });
				const confirm = await find(dlg.id, "Save", call);
				if (!confirm.node?.ref) return discoveryFailure("save_as", combine(save, file, set, confirm.reply), "server did not discover the Save button");
				const submit = await call("element_press", { ref: confirm.node.ref });
				const written = await wait(() => existsSync(dest), 2500);
				const saved = written && readFileSync(dest, "utf8").replace(/^\uFEFF/, "");
				check("save_as", { call: combine(save, file, set, confirm.reply, submit), effect: saved === contents, note: written ? "saved file differed from seeded contents" : "output file missing" });
			} finally {
				const current = (await windows()).find(x => x.id === w.id && x.title.includes(name));
				if (current) {
					if (dialog && (await windows()).some(d => d.id === dialog.id && d.pid === dialog.pid && d.title === dialog.title)) await press(dialog.id, "escape");
					// Notepad can reuse the user's window. Close only the uniquely named scratch tab.
					activateTitle(current);
					const edit = parse(await ob.call("ax_find", { target: current.id, role: "textfield", limit: 1 }))?.[0];
					if (existing.has(current.id)) {
						if (await focus(current.id, edit)) await press(current.id, "ctrl+w");
					} else {
						// WM_CLOSE is scoped to the newly created scratch HWND even when focus moved.
						execFileSync("powershell.exe", ["-NoProfile", "-Command", "Add-Type -Name Native -Namespace Scorecard -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool PostMessage(IntPtr h,uint msg,IntPtr w,IntPtr l);'; " +
							`[void][Scorecard.Native]::PostMessage([IntPtr]${Number(current.id)},16,[IntPtr]::Zero,[IntPtr]::Zero)`], { windowsHide: true, stdio: "ignore" });
					}
					if (!await wait(async () => !(await windows()).some(x => x.id === w.id && x.title.includes(name)), 1600)) throw new Error("scratch Notepad did not close");
				}
			}
		},
		async browser_chrome() {
			if (!chrome) return skip("browser_chrome", "no Chromium binary found");
			const name = tag("tabs");
			const http = createServer((req, res) => {
				res.setHeader("Content-Type", "text/html; charset=utf-8");
				res.end(`<title>${name}-${req.url.slice(1)}</title><h1>${name}-${req.url.slice(1)}</h1>`);
			});
			await new Promise(resolve => http.listen(0, "127.0.0.1", resolve));
			const url = `http://127.0.0.1:${http.address().port}`;
			const profile = path.join(dir, name);
			const portFile = path.join(profile, "DevToolsActivePort");
			const child = browser(profile, ["--remote-debugging-port=0", "--new-window", `${url}/keep`, `${url}/start`]);
			try {
				const port = await wait(() => existsSync(portFile) && Number(readFileSync(portFile, "utf8").split("\n")[0]));
				const w = await wait(async () => (await windows()).find(w => w.pid === child.pid && w.title.includes(name)));
				if (!port || !w) return skip("browser_chrome", "owned Chromium window or its debug port did not appear");
				const addressBar = (await find(w.id, "Address and search bar")).node;
				if (!await focus(w.id, addressBar)) return skip("browser_chrome", "observer could not focus the owned Chromium address bar");
				const pages = async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) })).json()).filter(t => t.type === "page");
				const seeded = await wait(async () => { const list = await pages(); return list.length === 2 && list; });
				if (!seeded) return skip("browser_chrome", "observer did not see both seeded Chromium tabs");
				const address = await press(w.id, "ctrl+l", call);
				const typing = await call("type_text", { target: w.id, text: `${url}/landed` });
				const enter = await press(w.id, "enter", call);
				const landed = await wait(async () => (await pages()).find(t => t.url === `${url}/landed` && t.title === `${name}-landed`), 2700);
				const close = landed ? await press(w.id, "ctrl+w", call) : undefined;
				const closed = landed && await wait(async () => {
					const list = await pages();
					return list.length === 1 && !list.some(t => t.id === landed.id) && seeded.some(t => t.id === list[0].id);
				}, 2500);
				check("browser_chrome", { call: combine(address, typing, enter, ...(close ? [close] : [])), effect: !!closed, note: `landed=${!!landed} closed=${!!closed}` });
			} finally { stop(child); http.closeAllConnections?.(); await new Promise(resolve => http.close(resolve)); }
		},
		async appcontainer() {
			const existing = new Set((await windows()).map(w => w.id));
			launch("calc.exe", [], false);
			const w = await wait(async () => (await windows()).find(w => !existing.has(w.id) && /^Calculator$/i.test(w.title)));
			if (!w) return skip("appcontainer", "Calculator did not open a new scratch window");
			const readValue = async () => /^\s*- statictext "Display is ([^"\r\n]+)"/im.exec((await ob.call("ax_tree", { target: w.id })).text)?.[1];
			const seven = (await find(w.id, "Seven")).node;
			try {
				if (!seven?.ref) return skip("appcontainer", "observer could not find Seven");
				await ob.call("element_focus", { ref: seven.ref });
				const before = await readValue();
				if (!before || before === "7") return skip("appcontainer", "scratch display did not start at a distinct readable value");
				const { node, reply } = await find(w.id, "Seven", call);
				if (!node?.ref) return discoveryFailure("appcontainer", reply, "server did not discover Seven");
				const press = await call("element_press", { ref: node.ref });
				const after = await readValue();
				const refused = press.isError && after === before && /^PermissionDenied: (?:window|button) \d+ cannot receive synthetic input: cannot /.test(press.text)
					&& /no input was sent/.test(press.text) && /AppContainer/.test(press.text) && /ax_find|ax_tree/.test(press.text);
				check("appcontainer", { call: combine(reply, press), effect: after === "7", expectedRefusal: refused, note: `display ${before} -> ${after}; ${press.text}` });
			} finally {
				if (seven?.ref) await ob.call("element_focus", { ref: (await find(w.id, "Seven")).node?.ref });
				const close = (await find(w.id, "Close Calculator")).node;
				if (close?.ref) await ob.call("element_press", { ref: close.ref });
				if (!await wait(async () => !(await windows()).some(x => x.id === w.id), 1800)) throw new Error("scratch Calculator did not close");
			}
		},
		async menustrip() {
			const scratch = await form(tag("menu"));
			try {
				const w = scratch.win;
				if (!w || !(await find(w.id, "Untouched")).node) return skip("menustrip", "observer did not see the seeded MenuStrip fixture");
				const first = await find(w.id, "Fixture", call);
				if (!first.node?.ref) return discoveryFailure("menustrip", first.reply, "server did not discover the MenuStrip item");
				const open = await call("element_press", { ref: first.node.ref });
				const second = await find(w.id, "Mark fixture", call);
				if (!second.node?.ref) return discoveryFailure("menustrip", combine(first.reply, open, second.reply), "server did not discover the expanded MenuStrip item");
				const press = await call("element_press", { ref: second.node.ref });
				const marked = await wait(async () => (await find(w.id, "Menu selected")).node, 1200);
				check("menustrip", { call: combine(first.reply, open, second.reply, press), effect: !!marked, note: press.text });
			} finally { stop(scratch.child); }
		},
		async stale_refs() {
			const name = tag("twins");
			const owner = await form(name);
			let sibling;
			try {
				const w = owner.win;
				if (!w || !(await find(w.id, "Change patch")).node) return skip("stale_refs", "observer did not find the first scratch button");
				const { node, reply } = await find(w.id, "Change patch", call);
				if (!node?.ref) return discoveryFailure("stale_refs", reply, "server did not discover the first scratch button");
				sibling = await form(name, "-WatchClicks");
				if (!sibling.win) return skip("stale_refs", "same-title sibling did not appear");
				stop(owner.child);
				if (!await wait(async () => !(await windows()).some(x => x.id === w.id))) return skip("stale_refs", "original scratch window did not close");
				const before = image(await screenshot(sibling.win.id));
				if (!before || isUniform(before) || !(await find(sibling.win.id, "Sibling clicks: 0")).node) return skip("stale_refs", "observer could not verify the seeded sibling state");
				const stale = await call("element_press", { ref: node.ref });
				const after = image(await screenshot(sibling.win.id));
				const untouched = equalPixels(before, after) && !!(await find(sibling.win.id, "Sibling clicks: 0")).node;
				const refused = stale.isError && /^(?:StaleRef|WindowNotFound|AxFailed:.*(?:no longer|unavailable|not available|cannot establish the native window hosting this UIA element))\b/i.test(stale.text);
				check("stale_refs", { call: combine(reply, stale), effect: !!untouched && refused, expectedRefusal: !!untouched && refused, note: `sibling unchanged=${!!untouched}; ${stale.text}` });
			} finally { stop(owner.child); stop(sibling?.child); }
		},
		async clipboard() {
			if (!isolatedClipboard) return skip("clipboard", "shared Windows clipboard left untouched; a dedicated isolated session is required");
			const get = (...args) => JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-File", clipboardPath, ...args], { encoding: "utf8", windowsHide: true }));
			const before = get();
			if (before.formats !== 0 || get().sequence !== before.sequence) return skip("clipboard", "the clipboard contains formats the harness cannot restore or changed during setup");
			const text = tag("clipboard");
			let write, written, read, observed, restored;
			try {
				write = await call("clipboard_write", { text });
				written = get("-Marker", text);
				read = await call("clipboard_read", {});
				observed = await ob.call("clipboard_read", {});
			} finally {
				written ??= get("-Marker", text);
				if (written.ownsMarker && written.sequence !== before.sequence)
					restored = get("-Marker", text, "-ExpectedSequence", String(written.sequence));
			}
			const empty = restored?.restored && get().formats === 0;
			check("clipboard", { call: combine(write, read), effect: !!empty && read.text === text && observed.text === text,
				note: empty ? "clipboard round-trip did not match" : "ownership changed or restore failed; newer data was left untouched" });
		},
		async ax_frames() {
			const scratch = await form(tag("axcost"));
			try {
				if (!scratch.win) return skip("ax_frames", "dense WinForms fixture did not appear");
				const target = scratch.win.id;
				const options = { target, all: true, maxNodes: 2000 };
				const observed = await ob.call("ax_tree", options);
				const plain = await call("ax_tree", options);
				const framed = await call("ax_tree", { ...options, format: "frames" });
				const title = /^\s*-\s+\S+ "(Calibration row [^"]+)"/;
				const expected = new Set(observed.text.split("\n").map(line => title.exec(line)?.[1]).filter(Boolean));
				const pages = images(framed);
				const matches = new Map(readAxRows(pages.map(readAxFrame)).flatMap(row => {
					const name = title.exec(row.content)?.[1];
					return row.ref && expected.has(name) ? [[name, row.ref]] : [];
				}));
				const recalled = matches.size;
				const candidates = [...matches];
				const sample = candidates.filter((_, i) => i % Math.ceil(candidates.length / 8) === 0);
				const validated = [];
				for (const [name, ref] of sample) validated.push(parse(await call("ax_element", { ref }))?.node?.title === name);
				detail("ax_frames", { pages: pages.length, textTokens: plain.tokens, frameTokens: framed.tokens, ratio: plain.tokens ? framed.tokens / plain.tokens : null,
					refs: expected.size, recalled, recall: pages.length && expected.size ? recalled / expected.size : null,
					resolvedSample: validated.filter(Boolean).length, sampleSize: sample.length });
				check("ax_frames", { call: combine(plain, framed), effect: expected.size > 0 && (pages.length > 0 && recalled > 0 && validated.every(Boolean) || /returned text/.test(framed.text)) });
			} finally { stop(scratch.child); }
		},
		async multi_monitor_dpi() {
			const expected = parse(await ob.call("list_displays")) ?? [];
			if (expected.length < 2) return skip("multi_monitor_dpi", "observer sees fewer than two displays");
			const listing = await call("list_displays", {});
			const got = parse(listing) ?? [];
			const captures = [];
			for (const display of expected) captures.push(await screenshot(`display:${display.id}`, { maxWidth: 640, maxHeight: 360 }, call));
			const observed = expected.map((d, i) => ({ id: d.id, logical: sign(d), scale: d.scale, pixel: [d.pixelWidth, d.pixelHeight], frame: frame(captures[i]) }));
			detail("multi_monitor_dpi", observed);
			check("multi_monitor_dpi", { call: combine(listing, ...captures), effect: expected.every((d, i) => {
				const g = got.find(g => g.id === d.id);
				const img = image(captures[i]);
				return g && img && frame(captures[i]) === dimensions(img) && img.width <= 640 && img.height <= 360
					&& d.scale === g.scale && d.pixelWidth === g.pixelWidth && d.pixelHeight === g.pixelHeight && sign(d).every((v, j) => sign(g)[j] === v);
			}) });
		},
		async escape_gate() {
			const scratch = await form(tag("escape"));
			try {
				const w = scratch.win;
				if (!w || !process.stdin.isTTY) return skip("escape_gate", "a human and an interactive terminal are required");
				const patch = (await find(w.id, "Change patch")).node;
				if (!patch) return skip("escape_gate", "scratch patch not found");
				const reply = await import("node:readline/promises").then(async ({ createInterface }) => {
					const rl = createInterface({ input: process.stdin, output: process.stdout });
					try { return await rl.question("Press Enter to start a five-second key hold, then physically press Escape on the desktop: "); }
					finally { rl.close(); }
				});
				if (reply.trim()) return skip("escape_gate", "human cancelled the gate");
				await ob.call("raise_window", { id: w.id });
				if (!await foreground(w.id)) return skip("escape_gate", "scratch window could not get focus");
				console.log("Press Escape now in the scratch window.");
				const held = await call("hold_keys", { target: w.id, keys: "shift", duration: 5 });
				check("escape_gate", { call: held, effect: held.isError && /UserStopped/.test(held.text), expectedRefusal: held.isError && /UserStopped/.test(held.text), note: held.text });
			} finally { stop(scratch.child); }
		},
	};
	return { actions, cleanup: () => { for (const child of children.values()) stop(child); } };
}
