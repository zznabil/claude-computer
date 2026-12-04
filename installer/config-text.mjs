import jsonc from "jsonc-parser";
import { parseTOML, getStaticTOMLValue } from "toml-eslint-parser";
import { CST, isAlias, isMap, isSeq, Lexer, Parser, parseDocument, stringify, visit } from "yaml";
import { isDeepStrictEqual } from "node:util";

const replace = (src, start, end, value) => src.slice(0, start) + value + src.slice(end);
const nest = (keys, value) => keys.reduceRight((inner, key) => ({ [key]: inner }), value);
const lineStart = (text, i) => text.lastIndexOf("\n", i - 1) + 1;
const column = (text, i) => i - lineStart(text, i);
const indentOf = (text, i) => /^[\t ]*/.exec(text.slice(lineStart(text, i)))[0];
const newlineOf = text => text.includes("\r\n") ? "\r\n" : "\n";
const endOfLine = (text, i) => {
	if (i > 0 && text[i - 1] === "\n") return i;
	const end = text.indexOf("\n", i);
	return end < 0 ? text.length : end + 1;
};
const flowComma = (text, start, end, comment) => {
	const tail = text.slice(start, end);
	const withoutComments = tail.replace(comment, match => " ".repeat(match.length));
	const comma = withoutComments.indexOf(",");
	return comma === -1 ? -1 : start + comma;
};
const jsonComment = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g;
const hashComment = /#[^\r\n]*/g;

// Keep the prefix, suffix, indentation and comments of the existing collection.
function flowAppend(text, close, spans, entry, comment, multiline = true) {
	const last = spans.at(-1)?.[1];
	const trailing = last !== undefined && flowComma(text, last, close, comment) !== -1;
	const line = lineStart(text, close);
	const ownLine = multiline && line > 0 && /^[\t ]*$/.test(text.slice(line, close));
	const at = ownLine ? line : close;
	const nl = newlineOf(text);
	const needsComma = last !== undefined && !trailing;
	let prefix = last !== undefined && (last === at || !/\s/.test(text[at - 1])) ? " " : "";
	if (ownLine) {
		const firstIndent = spans.length ? indentOf(text, spans[0][0]) : "";
		prefix = firstIndent.length > close - line ? firstIndent : `${text.slice(line, close)}${text.includes("\n\t") ? "\t" : "  "}`;
	}
	const insertion = `${prefix}${entry}${trailing ? "," : ""}${ownLine ? nl : ""}`;
	if (!needsComma) return replace(text, at, at, insertion);
	return text.slice(0, last) + "," + text.slice(last, at) + insertion + text.slice(at);
}

function flowRemove(text, close, spans, index, comment) {
	const [start, end] = spans[index];
	const next = spans[index + 1]?.[0] ?? close;
	const following = flowComma(text, end, next, comment);
	if (following !== -1) return text.slice(0, start) + text.slice(end, following) + text.slice(following + 1);
	if (index === 0) return replace(text, start, end, "");
	const preceding = flowComma(text, spans[index - 1][1], start, comment);
	return text.slice(0, preceding) + text.slice(preceding + 1, start) + text.slice(end);
}

function parseJson(text) {
	const errors = [];
	// Keep source offsets for Windows files with a UTF-8 BOM.
	const input = text.startsWith("\uFEFF") ? ` ${text.slice(1)}` : text;
	const tree = jsonc.parseTree(input, errors, { allowTrailingComma: true, allowEmptyContent: true });
	if (errors.length) throw new Error(`${jsonc.printParseErrorCode(errors[0].error)} at offset ${errors[0].offset}`);
	if (tree && tree.type !== "object") throw new Error("Expected a JSON object");
	return tree;
}

const jsonSpan = node => [node.offset, node.offset + node.length];

// Compare JSON values without treating the parser's null-prototype objects as changes.
function jsonMatches(node, value) {
	if (node.type === "object") {
		return value !== null && typeof value === "object" && !Array.isArray(value) &&
			node.children.length === Object.keys(value).length &&
			node.children.every(({ children: [key, child] }) => Object.hasOwn(value, key.value) && jsonMatches(child, value[key.value]));
	}
	if (node.type === "array") return Array.isArray(value) &&
		node.children.length === value.length && node.children.every((child, i) => jsonMatches(child, value[i]));
	return Object.is(node.value, value);
}

function changeJson(text, keys, value, op, at) {
	let node = parseJson(text);
	if (!node) {
		if (op === "delete" || op === "remove" || op === "prune") return text;
		const nl = newlineOf(text);
		return text + (text && !text.endsWith("\n") ? nl : "") + JSON.stringify(nest(keys, op === "add" ? [value] : value), null, 2).replaceAll("\n", nl) + nl;
	}
	for (const [i, key] of keys.entries()) {
		if (node.type !== "object") throw new Error(`Expected an object at ${keys.slice(0, i).join(".")}`);
		const properties = node.children;
		const index = properties.findIndex(p => p.children[0].value === key);
		const item = properties[index]?.children[1];
		const close = node.offset + node.length - 1;
		if (!item) {
			if (op === "delete" || op === "remove" || op === "prune") return text;
			const inner = nest(keys.slice(i + 1), op === "add" ? [value] : value);
			return flowAppend(text, close, properties.map(jsonSpan), `${JSON.stringify(key)}: ${JSON.stringify(inner)}`, jsonComment);
		}
		if (i < keys.length - 1) {
			node = item;
			continue;
		}
		if (op === "prune" && (item.children?.length !== 0 || text.slice(...jsonSpan(item)).search(jsonComment) >= 0)) return text;
		if (op === "delete" || op === "prune") return flowRemove(text, close, properties.map(jsonSpan), index, jsonComment);
		if (op === "add" || op === "remove") {
			if (item.type !== "array") throw new Error(`Expected an array at ${keys.join(".")}`);
			const index = item.children.findIndex(child => jsonMatches(child, value));
			const close = item.offset + item.length - 1;
			const spans = item.children.map(jsonSpan);
			if (op === "remove") return index < 0 ? text : flowRemove(text, close, spans, index, jsonComment);
			if (at < spans.length) return replace(text, spans[at][0], spans[at][0], `${JSON.stringify(value)}, `);
			return index >= 0 && at === undefined ? text : flowAppend(text, close, spans, JSON.stringify(value), jsonComment);
		}
		return jsonMatches(item, value) ? text : replace(text, ...jsonSpan(item), JSON.stringify(value));
	}
}

function parseYaml(text, version = "1.2") {
	const doc = parseDocument(text, { keepSourceTokens: true, merge: true, version });
	if (doc.errors.length) throw new Error(doc.errors[0].message);
	if (doc.contents !== null && !isMap(doc.contents)) throw new Error("Expected a YAML mapping");
	return doc;
}

function appendYamlBlock(text, range, indent, fragment) {
	const at = endOfLine(text, range[2]);
	const nl = newlineOf(text);
	const lines = fragment.trimEnd().split("\n").map(line => `${" ".repeat(indent)}${line}${nl}`).join("");
	return replace(text, at, at, (at > 0 && text[at - 1] !== "\n" ? nl : "") + lines);
}

function setYamlSequence(text, key, seq, values) {
	const count = seq.items.length;
	const retained = Math.min(count, values.length);
	const nl = newlineOf(text);
	if (seq.flow) {
		const spans = seq.items.map(item => item.range);
		let close = seq.range[1] - 1;
		while (spans.length > retained) {
			const size = text.length;
			text = flowRemove(text, close, spans, spans.length - 1, hashComment);
			spans.pop();
			close += text.length - size;
		}
		if (values.length > count) text = flowAppend(text, close, spans, values.slice(count).map(value => JSON.stringify(value)).join(", "), hashComment);
	} else if (values.length > count) {
		text = appendYamlBlock(text, seq.items.at(-1).range, column(text, seq.range[0]), stringify(values.slice(count)));
	} else if (retained < count) {
		const dash = seq.srcToken.items[retained].start.find(token => token.type === "seq-item-ind");
		const end = seq.range[1];
		const start = lineStart(text, dash.offset);
		const comments = configComments("yaml", text.slice(start, end));
		const indent = " ".repeat(dash.indent);
		const lines = comments.map(comment => indent + comment);
		if (!retained) lines.unshift(`${" ".repeat(Math.max(dash.indent, column(text, key.range[0]) + 2))}[]`);
		text = replace(text, start, end, lines.join(nl) + (lines.length && text[end - 1] === "\n" ? nl : ""));
	}
	for (let i = retained - 1; i >= 0; i--) {
		const item = seq.items[i];
		if (isDeepStrictEqual(item.toJSON(), values[i])) continue;
		const [start, end] = item.range;
		const source = text.slice(start, end);
		const notes = configComments("yaml", source);
		const suffix = (notes.length ? ` ${notes.join(`${nl}${" ".repeat(column(text, start))}`)}` : "") +
			(source.endsWith("\n") || notes.length && seq.flow ? nl : "");
		text = replace(text, start, end, JSON.stringify(values[i]) + suffix);
	}
	return text;
}

export const yamlListMembers = text => text.split(",").map(name => name.trim()).filter(Boolean);

const yamlOwn = (node, key) => node != null && Object.hasOwn(node, key) ? node[key] : undefined;
const yamlValueAt = (node, keys) => keys.reduce(yamlOwn, node);
const yamlPair = (node, key) => node.items.find(pair => pair.key?.value === key);

function sameYamlSiblings(before, after, keys) {
	for (const key of keys) {
		for (const name of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
			if (name !== key && !isDeepStrictEqual(yamlOwn(before, name), yamlOwn(after, name))) return false;
		}
		before = yamlOwn(before, key);
		after = yamlOwn(after, key);
	}
	return true;
}

function yamlReferenceError(keys, reason) {
	return new Error(`Cannot edit ${keys.join(".")}: ${reason}; expand the YAML alias or merge into explicit values and retry`);
}

function yamlAnchorToken(text, name) {
	let anchor;
	for (const token of new Parser().parse(text)) {
		let repeated = false;
		CST.visit(token, item => {
			for (const tokens of [item.start, item.sep]) for (const token of tokens ?? []) {
				if (token.type !== "anchor" || token.source !== `&${name}`) continue;
				if (anchor) repeated = true;
				anchor = token;
			}
		});
		if (repeated) return;
	}
	return anchor;
}

function editYamlReference(text, doc, keys, value, op, at, aliases, version) {
	const before = doc.toJS() ?? {};
	const old = yamlValueAt(before, keys);
	if (op === "set" && isDeepStrictEqual(old, value) || op === "delete" && old === undefined) return text;
	if (op === "add" || op === "remove") {
		const members = Array.isArray(old) ? old : op === "add" && typeof old === "string" ? yamlListMembers(old) : [];
		const includes = members.some(entry => isDeepStrictEqual(entry, value));
		if (op === "add" && at === undefined && includes || op === "remove" && !includes) return text;
	}

	const route = new Set();
	let node = doc.contents;
	let effective = before;
	let next;
	for (const [i, key] of keys.entries()) {
		if (!isMap(node)) break;
		route.add(node);
		node = yamlPair(node, key)?.value;
		effective = yamlOwn(effective, key);
		const leaf = i === keys.length - 1;
		if (node === undefined && effective !== undefined && (!leaf || op !== "set")) {
			throw yamlReferenceError(keys, "a YAML merge supplies an edited value");
		}
		if (isAlias(node) && (!leaf || op === "add" || op === "remove")) {
			const [start, end] = node.range;
			try {
				const detached = replace(text, start, end, JSON.stringify(effective));
				next = changeYaml(detached, keys, value, op, at, version);
			} catch (error) {
				if (!(error instanceof TypeError)) throw error;
				throw yamlReferenceError(keys, `*${node.source} cannot be detached safely`);
			}
			break;
		}
	}
	if (node) route.add(node);
	next ??= changeYamlValue(text, doc, keys, value, op, at);
	let after;
	try {
		after = next === text ? before : parseYaml(next, version).toJS() ?? {};
	} catch {
		// An edit can remove a definition while its aliases remain.
	}
	if (after && sameYamlSiblings(before, after, keys)) {
		const result = yamlValueAt(after, keys);
		if (op === "delete" && result !== undefined) {
			throw yamlReferenceError(keys, "deleting the local value would expose a value from a YAML merge");
		}
		if (op !== "set" || isDeepStrictEqual(result, value)) return next;
	}

	// Keep the old value at its first use so subsequent aliases and merge
	// keys still point to it. Keep comments at their original locations.
	for (const [target, alias] of aliases) {
		if (!route.has(target) || alias.range[0] < target.range[1]) continue;
		const anchor = yamlAnchorToken(text, target.anchor);
		if (!anchor) continue;
		let nestedAlias = false;
		visit(target, { Alias() { nestedAlias = true; return visit.BREAK; } });
		if (nestedAlias) continue;
		let copy;
		try {
			copy = JSON.stringify(target.toJS(doc));
		} catch {
			continue;
		}
		if (copy === undefined) continue;
		const [start, end] = alias.range;
		const detached = replace(replace(text, start, end, `${anchor.source} ${copy}`),
			anchor.offset, anchor.offset + anchor.source.length, "");
		// Detachment alone must leave every effective value unchanged.
		try {
			if (!isDeepStrictEqual(before, parseYaml(detached, version).toJS())) continue;
		} catch {
			continue;
		}
		return changeYaml(detached, keys, value, op, at, version);
	}
	throw yamlReferenceError(keys, "the edit would change another value that shares this YAML definition");
}

function changeYaml(text, keys, value, op, at, version) {
	const doc = parseYaml(text, version);
	const aliases = new Map();
	const anchors = new Map();
	let merges = false;
	visit(doc, {
		Value(_, node) {
			if (node.anchor) anchors.set(node.anchor, node);
		},
		Alias(_, node) {
			const target = anchors.get(node.source);
			if (target && !aliases.has(target)) aliases.set(target, node);
		},
		Pair(_, pair) {
			if (typeof pair.key?.value === "symbol") merges = true;
		},
	});
	return aliases.size || merges ? editYamlReference(text, doc, keys, value, op, at, aliases, version)
		: changeYamlValue(text, doc, keys, value, op, at);
}

function changeYamlValue(text, doc, keys, value, op, at) {
	let node = doc.contents;
	if (node === null) {
		if (op === "delete" || op === "remove" || op === "prune") return text;
		const at = doc.range?.[1] ?? text.length;
		return appendYamlBlock(text, [at, at, at], 0, stringify(nest(keys, op === "set" ? value : [value])));
	}
	for (const [i, key] of keys.entries()) {
		if (!isMap(node)) throw new Error(`Expected a mapping at ${keys.slice(0, i).join(".")}`);
		const pair = yamlPair(node, key);
		const item = pair?.value;
		if (!pair) {
			if (op === "delete" || op === "remove" || op === "prune") return text;
			const inner = nest(keys.slice(i + 1), op === "set" ? value : [value]);
			if (node.flow) {
				const spans = node.items.map(pair => [pair.key.range[0], (pair.value ?? pair.key).range[1]]);
				return flowAppend(text, node.range[1] - 1, spans, `${JSON.stringify(key)}: ${JSON.stringify(inner)}`, hashComment);
			}
			const last = node.items.at(-1);
			return appendYamlBlock(text, (last.value ?? last.key).range, column(text, node.range[0]), stringify({ [key]: inner }));
		}
		if (i < keys.length - 1 && item?.value !== null && item !== null) {
			node = item;
			continue;
		}
		if (op === "restore-form") {
			// Install promotes an empty value or a comma-separated scalar to a
			// flow collection. Restore its old form only when nothing else remains.
			if (!item?.flow || item.anchor || item.tag) return text;
			const members = value === null ? [] : yamlListMembers(value);
			if (item.items.length !== members.length ||
				members.length && (!isSeq(item) || !item.items.every((entry, i) => entry?.value === members[i]))) return text;
			const [start, end] = item.range;
			return configComments("yaml", text.slice(start, end)).length ? text : replace(text, start, end, JSON.stringify(value));
		}
		if (op === "prune" && item?.value !== null && item !== null &&
			(item.items?.length !== 0 || text.slice(item.range[0], item.range[1]).search(hashComment) >= 0)) return text;
		if (op === "delete" || op === "prune") {
			if (node.flow) {
				const spans = node.items.map(pair => [pair.key.range[0], (pair.value ?? pair.key).range[1]]);
				return flowRemove(text, node.range[1] - 1, spans, node.items.indexOf(pair), hashComment);
			}
			const end = (item ?? pair.key).range[1];
			const nextLine = endOfLine(text, end);
			if (/^[\t \r\n]*$/.test(text.slice(end, nextLine))) {
				return replace(text, lineStart(text, pair.key.range[0]), nextLine, "");
			}
			return replace(text, pair.key.range[0], end, "");
		}
		if (op === "remove") {
			if (!isSeq(item)) return text;
			const index = item.items.findIndex(entry => isDeepStrictEqual(entry?.value, value));
			if (index < 0) return text;
			if (item.flow) return flowRemove(text, item.range[1] - 1, item.items.map(entry => entry.range), index, hashComment);
			const entry = item.items[index];
			const end = endOfLine(text, entry.range[1]);
			const blockEnd = /^[\t \r\n]*$/.test(text.slice(entry.range[1], end)) ? end : entry.range[1];
			return replace(text, item.items.length === 1 ? item.range[0] : lineStart(text, entry.range[0]),
				item.items.length === 1 ? entry.range[1] : blockEnd, item.items.length === 1 ? "[]" : "");
		}
		if (item === null || item?.value === null) {
			const inner = nest(keys.slice(i + 1), op === "set" ? value : [value]);
			// A key with no value has a zero-width scalar immediately after the colon.
			const start = item?.range[0] ?? text.indexOf(":", pair.key.range[1]) + 1;
			const end = item?.range[1] ?? start;
			return replace(text, start, end, `${text[start - 1] === ":" ? " " : ""}${JSON.stringify(inner)}${text[end] === "#" ? " " : ""}`);
		}
		if (op === "add" && isSeq(item)) {
			if (at < item.items.length) {
				const entry = item.items[at];
				if (item.flow) return replace(text, entry.range[0], entry.range[0], `${JSON.stringify(value)}, `);
				const dash = item.srcToken.items[at].start.find(token => token.type === "seq-item-ind");
				return replace(text, dash.offset, dash.offset, `- ${JSON.stringify(value)}${newlineOf(text)}${" ".repeat(dash.indent)}`);
			}
			if (at === undefined && item.items.some(entry => isDeepStrictEqual(entry?.value, value))) return text;
			if (item.flow) return flowAppend(text, item.range[1] - 1, item.items.map(entry => entry.range), JSON.stringify(value), hashComment);
			return appendYamlBlock(text, item.items.at(-1).range, column(text, item.range[0]), stringify([value]));
		}
		if (op === "add" && typeof item.value !== "string") throw new Error(`Expected a sequence at ${keys.join(".")}`);
		const old = op === "add" ? yamlListMembers(item.value) : isAlias(item) ? item.toJS(doc) : item.toJSON();
		if (op === "add" && old.includes(value) || op === "set" && isDeepStrictEqual(old, value)) return text;
		if (op === "set" && isSeq(item) && Array.isArray(value)) return setYamlSequence(text, pair.key, item, value);
		return replace(text, item.range[0], item.range[1], JSON.stringify(op === "add" ? [...old, value] : value));
	}
}

const tomlKey = key => /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
const tomlPath = keys => keys.map(tomlKey).join(".");
const tomlKeys = key => key.keys.map(part => part.type === "TOMLBare" ? part.name : part.value);
const tomlValue = value => Array.isArray(value) ? `[${value.map(tomlValue).join(", ")}]` : JSON.stringify(value);
const prefixOf = (prefix, keys) => prefix.every((key, i) => key === keys[i]);

function changeToml(text, keys, value, op) {
	const ast = parseTOML(text);
	const root = ast.body[0];
	const nl = newlineOf(text);
	let scope = { node: root, prefix: [] };
	function visit(node, base, entries) {
		if (prefixOf(base, keys) && base.length > scope.prefix.length) scope = { node, prefix: base };
		for (const [i, pair] of entries.entries()) {
			const local = tomlKeys(pair.key);
			const full = base.concat(local);
			if (!prefixOf(full, keys) && !prefixOf(keys, full)) continue;
			if (full.length === keys.length) return { pair, node, entries, i };
			if (pair.value.type === "TOMLInlineTable" && prefixOf(full, keys)) {
				const found = visit(pair.value, full, pair.value.body);
				if (found) return found;
			} else if (full.length < keys.length) {
				throw new Error(`Expected a TOML table at ${full.join(".")}`);
			} else {
				throw new Error(`Cannot replace a TOML table at ${keys.join(".")}`);
			}
		}
	}
	const direct = root.body.filter(node => node.type === "TOMLKeyValue");
	let found = visit(root, [], direct);
	for (const table of root.body) {
		if (found || table.type !== "TOMLTable") continue;
		const prefix = tomlKeys(table.key);
		if (table.kind === "standard" && prefixOf(prefix, keys)) found = visit(table, prefix, table.body);
	}
	if (found) {
		const { pair, node, entries, i } = found;
		if (op === "delete") {
			if (node.type === "TOMLInlineTable") return flowRemove(text, node.range[1] - 1, entries.map(pair => pair.range), i, hashComment);
			return replace(text, ...pair.range, "");
		}
		const previous = getStaticTOMLValue(ast);
		if (isDeepStrictEqual(keys.reduce((value, key) => value[key], previous), value)) return text;
		return replace(text, ...pair.value.range, tomlValue(value));
	}
	if (op === "delete") return text;
	const rest = keys.slice(scope.prefix.length);
	const entry = `${tomlPath(rest)} = ${tomlValue(value)}`;
	if (scope.node.type === "TOMLInlineTable") {
		return flowAppend(text, scope.node.range[1] - 1, scope.node.body.map(pair => pair.range), entry, hashComment, false);
	}
	// Dotted assignments in an existing table may also define implicit tables.
	// Insert under the nearest explicit table, using the remaining dotted key.
	if (scope.node !== root) {
		const at = endOfLine(text, scope.node.range[1]);
		return replace(text, at, at, (text[at - 1] === "\n" ? "" : nl) + entry + nl);
	}
	const firstTable = root.body.find(node => node.type === "TOMLTable");
	const at = firstTable ? lineStart(text, firstTable.range[0]) : text.length;
	return replace(text, at, at, (at && text[at - 1] !== "\n" ? nl : "") + entry + nl + (firstTable ? nl : ""));
}

export function readConfig(format, text, yamlVersion) {
	if (text === null) return {};
	if (format === "json") return jsonc.getNodeValue(parseJson(text)) ?? {};
	if (format === "yaml") return parseYaml(text, yamlVersion).toJS() ?? {};
	return getStaticTOMLValue(parseTOML(text));
}

export function configComments(format, text) {
	const comments = [];
	if (format === "json") {
		jsonc.visit(text, { onComment: (offset, length) => comments.push(text.slice(offset, offset + length)) });
	} else {
		let scalar = false;
		for (const token of new Lexer().lex(text)) {
			if (!scalar && token.startsWith("#")) comments.push(token.replace(/\r$/, ""));
			scalar = !scalar && token === CST.SCALAR;
		}
	}
	return comments;
}

export function editConfig(format, text, changes, yamlVersion) {
	if (!changes.length) return text;
	const edit = { json: changeJson, yaml: changeYaml, toml: changeToml }[format];
	let next = text ?? "";
	for (const [keys, value, op = "set", at] of changes) next = edit(next, keys, value, op, at, yamlVersion);
	if (next !== text) readConfig(format, next, yamlVersion);
	return next;
}
