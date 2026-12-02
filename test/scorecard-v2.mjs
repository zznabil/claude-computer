import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cropScale, decodePng, isUniform } from "../server/blank.mjs";
import { readAxFrame, readAxRows } from "./ax-frame-ocr.mjs";
import { classifyAxLookup, ownNewWindow, seededTitle } from "./scorecard-checks.mjs";
import { chromiumPath } from "./scorecard-machine.mjs";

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

export const V2_BUDGETS = {
	delta: 3500, gpu_blank: 6000, save_as: 4000, browser_chrome: 5000, browser_crowded_close: 6000, appcontainer: 3000,
	menustrip: 2500, stale_refs: 2000, clipboard: 1500, ax_frames: 4000, multi_monitor_dpi: 4000, escape_gate: 6000,
};

export function scorecardV2({ ob, call, parse, windows, wait, sleep, dir, record, detail, isolatedClipboard }) {
	const children = new Map();
	const chrome = chromiumPath();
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
	const browserPages = async port => {
		const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
		if (!response.ok) throw new Error("Browser target listing failed");
		return (await response.json()).filter(t => t.type === "page");
	};
	const foreground = target => wait(async () => (await windows()).find(w => w.id === target && w.focused), 2200);
	const focus = async (target, node) => {
		if ((await windows()).some(w => w.id === target && w.focused)) return true;
		if (node?.ref) await ob.call("element_focus", { ref: node.ref });
		return !!await foreground(target);
	};
	const isLive = async w => (await windows()).some(current => current.id === w.id && current.pid === w.pid && current.app === w.app);
	const calculatorPids = () => {
		// The addon window listing omits minimized and cloaked HWNDs.
		const list = execFileSync("powershell.exe", ["-NoProfile", "-Command",
			"Get-Process -ErrorAction Stop | Where-Object { $_.ProcessName -in 'CalculatorApp','Calculator','calc' } | ForEach-Object { $_.Id }"], { windowsHide: true, encoding: "utf8" }).trim();
		if (list && !/^\d+(?:\r?\n\d+)*$/.test(list)) throw new Error("Calculator process listing was incomplete");
		return list ? list.split(/\r?\n/).map(Number) : [];
	};
	const axNode = async (ref, client = ob.call) => parse(await client("ax_element", { ref, children: true }));
	const exactButton = (children, title) => children?.filter(node => node.role === "button" && node.title === title) ?? [];
	const notepadTabs = async w => {
		const reply = await ob.call("ax_find", { target: w.id, role: "tab", limit: 100 });
		const tabs = parse(reply);
		if (reply.isError || !Array.isArray(tabs)) throw new Error("Observer could not enumerate Notepad tabs");
		return tabs;
	};
	const closeScratchNotepad = async (w, child, names) => {
		if (!await isLive(w)) return "scratch window already absent";
		const allTabs = await notepadTabs(w);
		const tabs = allTabs.filter(tab => names.includes(tab.title));
		if (tabs.length === 1) {
			const tab = tabs[0];
			const item = await axNode(tab.ref);
			const [button, extra] = exactButton(item?.children, "Close tab");
			if (item?.node?.ref !== tab.ref || item.node.title !== tab.title || item.node.role !== "tab" || !button?.ref || extra || !await isLive(w))
				return "cleanup skipped: scratch tab Close control could not be verified";
			const closed = await ob.call("element_press", { ref: button.ref });
			if (!await wait(async () => !await isLive(w) || !(await notepadTabs(w)).some(tab => names.includes(tab.title)), 1600))
				return "cleanup incomplete: verified scratch tab remains";
			return closed.isError ? "scratch tab disappeared after Close returned an error" : "closed verified scratch tab";
		}
		// The separate Windows system32 Notepad is a classic single-document process. No window-level action on packaged Notepad.
		if (allTabs.length || child.pid !== w.pid || child.exitCode !== null) return "cleanup skipped: scratch tab identity is ambiguous";
		const classicPath = path.join(process.env.SystemRoot ?? "C:/Windows", "System32", "notepad.exe").toLowerCase();
		const classicIdentity = execFileSync("powershell.exe", ["-NoProfile", "-Command", "Add-Type -Name Native -Namespace Scorecard -MemberDefinition '[DllImport(\"user32.dll\",CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr h,System.Text.StringBuilder name,int n);'; " +
			`$name=New-Object Text.StringBuilder 128; [void][Scorecard.Native]::GetClassName([IntPtr]${Number(w.id)},$name,128); $name.ToString(); (Get-Process -Id ${child.pid} -ErrorAction Stop).Path`], { windowsHide: true, encoding: "utf8" }).trim().split(/\r?\n/);
		if (classicIdentity[0] !== "Notepad" || classicIdentity[1]?.toLowerCase() !== classicPath)
			return "cleanup skipped: no tab control and the process is not classic Notepad";
		const own = (await windows()).find(current => current.id === w.id && current.pid === child.pid);
		if (!own || !names.some(name => own.title === `${name} - Notepad`)) return "cleanup skipped: classic document identity changed";
		const titlebars = parse(await ob.call("ax_find", { target: w.id, role: "titlebar", limit: 2 }));
		const titlebar = titlebars?.length === 1 && await axNode(titlebars[0].ref);
		const [button, extra] = exactButton(titlebar?.children, "Close");
		if (!button?.ref || extra) return "cleanup skipped: classic document Close control could not be verified";
		if (!(await windows()).some(current => current.id === own.id && current.pid === own.pid && current.title === own.title))
			return "cleanup skipped: classic document identity changed before Close";
		await ob.call("element_press", { ref: button.ref });
		return await wait(async () => !await isLive(w), 1600) ? "closed verified classic scratch document" : "cleanup incomplete: verified classic document remains";
	};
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
			const before = await windows();
			if (!before.length) return skip("save_as", "empty pre-launch window listing cannot establish ownership");
			const child = launch("notepad.exe", [source], false);
			child.unref(); // A conservatively skipped cleanup must not hold the scorecard open.
			const names = [`${name}.txt`, `${name}-saved.txt`];
			const w = await wait(async () => ownNewWindow(before, await windows(), w => w.title === `${names[0]} - Notepad` && /notepad/i.test(w.app)));
			if (!w) return skip("save_as", "scratch Notepad document did not open");
			let dialog;
			try {
				const edit = parse(await ob.call("ax_find", { target: w.id, role: "textfield", limit: 1 }))?.[0];
				if (edit?.value?.replace(/\r\n/g, "\n").trimEnd() !== contents.replace(/\r\n/g, "\n")) return skip("save_as", "observer could not read the seeded scratch Notepad document");
				await ob.call("element_focus", { ref: edit.ref });
				if ((await ob.call("raise_window", { id: w.id })).isError) return skip("save_as", "observer could not raise the scratch Notepad window");
				const ready = await windows();
				if (!ready.some(current => current.id === w.id && current.pid === w.pid && current.title === w.title))
					return skip("save_as", "scratch Notepad document changed before Save As");
				const existingDialogs = new Set(ready.map(win => win.id));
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
				if (dialog && await isLive(dialog)) {
					const { node } = await find(dialog.id, "Cancel");
					if (node?.role === "button") await ob.call("element_press", { ref: node.ref });
				}
				detail("save_as", { cleanup: await closeScratchNotepad(w, child, names) });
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
				const pages = () => browserPages(port);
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
		async browser_crowded_close() {
			const action = "browser_crowded_close";
			if (!chrome) return skip(action, "no Chromium binary found");
			const name = tag("crowded");
			const http = createServer((req, res) => {
				res.setHeader("Content-Type", "text/html; charset=utf-8");
				res.end(`<title>${name}-${Number(req.url.slice(1))}</title>`);
			});
			await new Promise(resolve => http.listen(0, "127.0.0.1", resolve));
			const base = `http://127.0.0.1:${http.address().port}`;
			const profile = path.join(dir, name);
			const portFile = path.join(profile, "DevToolsActivePort");
			const urls = Array.from({ length: 72 }, (_, i) => `${base}/${i}`);
			const child = browser(profile, ["--remote-debugging-port=0", "--new-window", "--window-size=1000,650", ...urls]);
			try {
				const port = await wait(() => existsSync(portFile) && Number(readFileSync(portFile, "utf8").split("\n")[0]));
				const w = await wait(async () => (await windows()).find(win => win.pid === child.pid && win.title.includes(name)));
				if (!port || !w) return skip(action, "owned crowded Chromium fixture did not appear");
				const addressBar = (await find(w.id, "Address and search bar")).node;
				if (!await focus(w.id, addressBar)) return skip(action, "observer could not focus the owned crowded Chromium fixture");
				const seeded = await wait(async () => {
					const pages = await browserPages(port);
					return pages.length === urls.length && urls.every(url => pages.some(page => page.url === url)) && pages;
				}, 15_000);
				if (!seeded) return skip(action, "observer could not verify all 72 seeded tabs");
				const query = { target: w.id, role: "tab", title: `${name}-35`, exact: true, limit: 1 };
				const expected = parse(await ob.call("ax_find", query))?.[0];
				if (!expected?.ref || expected.selected === true || expected.focused === true || w.title.includes(`${name}-35`))
					return skip(action, "observer could not verify the seeded inactive tab");
				const discovery = await call("ax_find", query);
				const tab = parse(discovery)?.[0];
				if (!tab?.ref || tab.title !== expected.title) return discoveryFailure(action, discovery, "server did not discover the exact inactive tab");
				const inspected = await call("ax_element", { ref: tab.ref, children: true });
				const [button, extra] = exactButton(parse(inspected)?.children, "Close");
				if (!button?.ref || extra) return discoveryFailure(action, combine(discovery, inspected), "server did not discover the tab's Close button");
				const pressed = await call("element_press", { ref: button.ref });
				const surviving = new Map(seeded.filter(page => page.url !== urls[35]).map(page => [page.id, page.url]));
				const exactSurvivors = await wait(async () => {
					const pages = await browserPages(port);
					return pages.length === surviving.size && pages.every(page => surviving.get(page.id) === page.url);
				}, 2100);
				detail(action, { tabs: seeded.length, closeBounds: sign(button), exactSurvivors: !!exactSurvivors, reply: pressed.text.slice(0, 400) });
				check(action, { call: combine(discovery, inspected, pressed), effect: !!exactSurvivors, note: pressed.text });
			} finally { stop(child); http.closeAllConnections?.(); await new Promise(resolve => http.close(resolve)); }
		},
		async appcontainer() {
			const calculator = w => /^Calculator$/i.test(w.title) && /^(?:Calculator|Application Frame Host)$/i.test(w.app);
			const beforeWindows = await windows();
			if (!beforeWindows.length || beforeWindows.some(w => /^Calculator$/i.test(w.title)) || calculatorPids().length)
				return skip("appcontainer", "empty pre-launch listing or existing Calculator process makes ownership uncertain");
			const launcher = launch("calc.exe", [], false);
			launcher.unref();
			const w = await wait(async () => ownNewWindow(beforeWindows, await windows(), calculator));
			if (!w) return skip("appcontainer", "Calculator did not open a new scratch window");
			const app = await wait(() => {
				const pids = calculatorPids().filter(pid => pid !== launcher.pid || pid === w.pid);
				return pids.length === 1 && pids[0];
			}, 1400);
			if (!app) return skip("appcontainer", "new Calculator window could not be matched to a unique new app process; no cleanup attempted");
			const stillOwned = async () => await isLive(w) && calculatorPids().includes(app);
			const readValue = async () => /^\s*- statictext "Display is ([^"\r\n]+)"/im.exec((await ob.call("ax_tree", { target: w.id })).text)?.[1];
			const seven = (await find(w.id, "Seven")).node;
			try {
				if (!seven?.ref || !await stillOwned()) return skip("appcontainer", "observer could not verify the owned Calculator and its Seven button");
				await ob.call("element_focus", { ref: seven.ref });
				const before = await readValue();
				if (!before || before === "7") return skip("appcontainer", "scratch display did not start at a distinct readable value");
				const { node, reply } = await find(w.id, "Seven", call);
				if (!node?.ref) return discoveryFailure("appcontainer", reply, "server did not discover Seven");
				if (!await stillOwned()) throw new Error("owned Calculator disappeared before the press");
				const press = await call("element_press", { ref: node.ref });
				const after = await readValue();
				const refused = press.isError && after === before && /^PermissionDenied: (?:window|button) \d+ cannot receive synthetic input: cannot /.test(press.text)
					&& /no input was sent/.test(press.text) && /AppContainer/.test(press.text) && /ax_find|ax_tree/.test(press.text);
				check("appcontainer", { call: combine(reply, press), effect: after === "7", expectedRefusal: refused, note: `display ${before} -> ${after}; ${press.text}` });
			} finally {
				if (await stillOwned()) {
					const digit = (await find(w.id, "Seven")).node;
					if (digit?.ref) await ob.call("element_focus", { ref: digit.ref });
					const close = (await find(w.id, "Close Calculator")).node;
					if (close?.role === "button" && await stillOwned()) await ob.call("element_press", { ref: close.ref });
					if (!await wait(async () => !await isLive(w), 1800)) throw new Error("scratch Calculator did not close");
				}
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
				const row = /^\s*-\s+(checkbox) "Calibration row (\d+) with a unique detailed label/;
				const expected = new Set(observed.text.split("\n").map(line => row.exec(line)?.[2]).filter(Boolean));
				const pages = images(framed);
				const matches = new Map(readAxRows(pages.map(readAxFrame)).flatMap(decoded => {
					const match = row.exec(decoded.content);
					return decoded.ref && match && expected.has(match[2])
						? [[match[2], { role: match[1], ref: decoded.ref, title: seededTitle(match[2]) }]] : [];
				}));
				const recalled = matches.size;
				const candidates = [...matches.values()];
				const sample = candidates.filter((_, i) => i % Math.ceil(candidates.length / 8) === 0);
				const lookup = { resolved: 0, lookupError: 0, mismatch: 0 };
				for (const expected of sample) {
					const reply = await call("ax_element", { ref: expected.ref });
					lookup[classifyAxLookup(reply, parse(reply)?.node, expected)]++;
				}
				detail("ax_frames", { pages: pages.length, textTokens: plain.tokens, frameTokens: framed.tokens, ratio: plain.tokens ? framed.tokens / plain.tokens : null,
					refs: expected.size, recalled, recall: pages.length && expected.size ? recalled / expected.size : null,
					resolvedSample: lookup.resolved, lookupErrors: lookup.lookupError, mismatches: lookup.mismatch, sampleSize: sample.length });
				check("ax_frames", { call: combine(plain, framed), effect: expected.size > 0 && (pages.length > 0 && recalled > 0 && lookup.resolved === sample.length || /returned text/.test(framed.text)) });
			} finally { stop(scratch.child); }
		},
		async multi_monitor_dpi() {
			const expected = parse(await ob.call("list_displays")) ?? [];
			if (expected.length < 2) return skip("multi_monitor_dpi", "observer sees fewer than two displays");
			const options = { maxWidth: 640, maxHeight: 360 };
			const samples = [];
			const markerPresent = (img, { color, win, display }) => {
				if (!img) return false;
				const x = Math.floor((win.x - display.x + win.width / 2) * img.width / display.width);
				const y = Math.floor((win.y - display.y + win.height / 2) * img.height / display.height);
				if (x < 0 || y < 0 || x >= img.width || y >= img.height) return false;
				const at = (y * img.width + x) * 4;
				return color.every((component, channel) => Math.abs(component - img.rgba[at + channel]) < 8);
			};
			try {
				for (const [index, display] of expected.entries()) {
					const color = Buffer.from([(37 + index * 53) % 256, (211 + index * 97) % 256, (113 + index * 137) % 256]);
					const scratch = await form(tag("display"), "-MarkerColor", `#${color.toString("hex")}`,
						"-Left", String(display.x + Math.round(display.width / 3)), "-Top", String(display.y + Math.round(display.height / 3)));
					const marker = { ...scratch, color, display };
					samples.push(marker);
					if (!marker.win) return skip("multi_monitor_dpi", "display marker did not appear");
				}
				for (const marker of samples) {
					const seen = image(await screenshot(`display:${marker.display.id}`, options));
					if (!markerPresent(seen, marker)) return skip("multi_monitor_dpi", "observer did not see the distinct marker on its intended display");
				}
				const listing = await call("list_displays", {});
				const got = parse(listing) ?? [];
				const captures = [];
				const evidence = [];
				for (const marker of samples) {
					const d = marker.display;
					const g = got.find(g => g.id === d.id);
					const capture = await screenshot(`display:${d.id}`, options, call);
					captures.push(capture);
					const img = image(capture);
					const geometry = g && img && frame(capture) === dimensions(img) && img.width <= options.maxWidth && img.height <= options.maxHeight
						&& d.scale === g.scale && d.pixelWidth === g.pixelWidth && d.pixelHeight === g.pixelHeight && sign(d).every((v, j) => sign(g)[j] === v);
					evidence.push({ id: d.id, logical: sign(d), scale: d.scale, pixel: [d.pixelWidth, d.pixelHeight], frame: frame(capture),
						marker: marker.color.toString("hex"), markerSeen: markerPresent(img, marker), geometry: !!geometry });
				}
				detail("multi_monitor_dpi", evidence);
				check("multi_monitor_dpi", { call: combine(listing, ...captures), effect: evidence.every(d => d.markerSeen && d.geometry) });
			} finally { for (const marker of samples) stop(marker.child); }
		},
		async escape_gate() {
			if (!process.stdin.isTTY) return skip("escape_gate", "a human and an interactive terminal are required");
			const name = tag("escape");
			const keyLog = path.join(dir, `${name}.keys`);
			const scratch = await form(name, "-KeyLog", keyLog);
			try {
				const w = scratch.win;
				if (!w) return skip("escape_gate", "the scratch key observer did not appear");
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
				const balanced = await wait(() => {
					const edges = existsSync(keyLog) ? readFileSync(keyLog, "utf8").trim().split(/\r?\n/) : [];
					return edges[0] === "down" && edges.includes("up") && edges.at(-1) === "up";
				}, 1000);
				const stopped = held.isError && /UserStopped/.test(held.text);
				check("escape_gate", { call: held, effect: !!balanced && stopped, expectedRefusal: !!balanced && stopped,
					note: `scratch observed key-down and key-up=${!!balanced}; ${held.text}` });
			} finally { stop(scratch.child); }
		},
	};
	return { actions, cleanup: () => { for (const child of children.values()) stop(child); } };
}
