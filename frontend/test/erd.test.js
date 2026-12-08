// node --test test/ — erd.js is DOM-free ESM; no runner deps.
// Go-side grammar already covered by grammar_test.go; UI-e2e by playwright (e2e/).

import assert from "node:assert/strict";
import { test } from "node:test";
import {
	adoptIds,
	baseType,
	cloneTable,
	DEFAULT_DIALECT,
	DEFAULT_SQLITE_TYPES,
	DEFAULT_TYPE,
	DIALECTS,
	isInt,
	isSaveable,
	layout,
	newColumn,
	newSchema,
	newTable,
	SAVEABLE_DIALECTS,
	SQLITE_TYPES,
	shiftColumn,
	TYPES,
	uniqName,
} from "../src/erd.js";
import {
	ADDCOL_H,
	applyCardMetrics,
	BORDER_H,
	BOX_W,
	boxHeight,
	CARDINALITY_STATES,
	cardinality,
	cardinalityState,
	cardMetrics,
	EDGE_SELF_STROKE,
	EDGE_SELF_STROKE_LIGHT,
	EDGE_STROKE,
	EDGE_STROKE_LIGHT,
	GAP,
	HDR_H,
	isSolePk,
	LABEL_FILL,
	LABEL_FILL_LIGHT,
	LABEL_HALO,
	LABEL_HALO_LIGHT,
	ROW_H,
	stackStep,
} from "../src/geometry.js";
import { readSrc } from "./helpers.js";

function col(name, props) {
	return Object.assign(newColumn(), { name }, props);
}

test("newColumn/newTable carry default and comment fields", () => {
	// DEFAULT and table-comment support ride on every model object the UI
	// creates; without them a column edited before being saved would read
	// `undefined` and the server-side omitempty would treat it as absent.
	const c = newColumn();
	assert.equal(c.default, "");
	assert.equal(c.comment, "");
	const t = newTable("users");
	assert.equal(t.comment, "");
	assert.equal(t.columns[0].default, "");
});

test("shiftColumn moves a column and refuses the edges", () => {
	const t = newTable("t"); // one column: id
	t.columns.push(newColumn()); // [id, column]
	const [, c2] = t.columns;
	// move the second column up → [column, id]
	assert.equal(shiftColumn(t, c2.id, -1), true);
	assert.deepEqual(
		t.columns.map((c) => c.name),
		["column", "id"],
	);
	// it is now at the top: another up-move is a no-op
	assert.equal(shiftColumn(t, c2.id, -1), false);
	assert.deepEqual(
		t.columns.map((c) => c.name),
		["column", "id"],
	);
	// down moves it back
	assert.equal(shiftColumn(t, c2.id, 1), true);
	assert.deepEqual(
		t.columns.map((c) => c.name),
		["id", "column"],
	);
	// unknown column ids and out-of-range deltas are refusals, not mutations
	assert.equal(shiftColumn(t, "ghost", -1), false);
	assert.equal(shiftColumn(t, t.columns[0].id, 0), false);
	assert.deepEqual(
		t.columns.map((c) => c.name),
		["id", "column"],
	);
});

test("TYPES and DEFAULT_TYPE expose expected values", () => {
	assert.equal(TYPES.length, 13);
	assert.ok(TYPES.includes("INT"));
	assert.ok(TYPES.includes("ENUM"));
	assert.ok(TYPES.includes("JSON"));
	assert.equal(DEFAULT_TYPE.VARCHAR, "VARCHAR(255)");
	assert.equal(DEFAULT_TYPE.DECIMAL, "DECIMAL(10,2)");
	assert.equal(DEFAULT_TYPE.INT, undefined);
});

// The frontend's SAVEABLE_DIALECTS must match the server's Schema.saveable().
// They disagreed twice — the UI called MariaDB export-only while the server
// saved it, and sqlite was refused until it gained a parser — and both times the
// symptom was a dropdown label contradicting what the server actually did.
// This reads the Go source so the two lists cannot drift again.
test("frontend SAVEABLE_DIALECTS agrees with the Go saveable() switch", () => {
	const go = readSrc("../../grammar.go");
	// slice between the function signature and the next top-level marker; if
	// either renames, that is a test failure — not a silent empty matchAll
	const saveableIdx = go.indexOf("func (s *Schema) saveable() bool");
	const lintIdx = go.indexOf("// Lint reports");
	assert.ok(
		saveableIdx >= 0,
		"signature renamed — 'saveable() bool' not found in grammar.go",
	);
	assert.ok(lintIdx >= 0, "'// Lint reports' marker not found in grammar.go");
	const body = go.slice(saveableIdx, lintIdx);
	// the dialects named in the Go switch's case clause
	const goSaveable = [
		...body.matchAll(/Dialect(Mysql|MariaDB|Postgres|Sqlite)/g),
	].map((m) => m[1].toLowerCase());
	const goSet = [...new Set(goSaveable)].sort();

	assert.deepEqual(
		[...SAVEABLE_DIALECTS].sort(),
		goSet,
		"SAVEABLE_DIALECTS must list exactly the dialects Go's saveable() accepts",
	);
	// every offered dialect must be saveable now; the dropdown labels anything
	// outside SAVEABLE_DIALECTS "(export only)", which would be a lie
	for (const d of DIALECTS) {
		assert.ok(
			isSaveable(d),
			`${d} is offered but not saveable — the dropdown would label it "(export only)"`,
		);
	}
	assert.ok(DIALECTS.includes(DEFAULT_DIALECT));
	assert.ok(isSaveable(DEFAULT_DIALECT));
});

test("baseType strips params", () => {
	assert.equal(baseType("VARCHAR(255)"), "VARCHAR");
	assert.equal(baseType("DECIMAL(10,2)"), "DECIMAL");
	assert.equal(baseType("ENUM('a','b')"), "ENUM");
	assert.equal(baseType("INT"), "INT");
	assert.equal(baseType("TEXT"), "TEXT");
});

test("isInt true for integer families, false otherwise", () => {
	assert.equal(isInt("INT"), true);
	assert.equal(isInt("INT UNSIGNED"), true);
	assert.equal(isInt("BIGINT"), true);
	assert.equal(isInt("SMALLINT"), true);
	assert.equal(isInt("TINYINT"), true);
	assert.equal(isInt("VARCHAR(255)"), false);
	assert.equal(isInt("TEXT"), false);
	assert.equal(isInt("DECIMAL(10,2)"), false);
	assert.equal(isInt("BOOLEAN"), false);
	assert.equal(isInt("ENUM('a','b')"), false);
	assert.equal(isInt("JSON"), false);
});

test("newTable defaults", () => {
	const t = newTable("hello");
	assert.equal(t.name, "hello");
	assert.match(t.id, /^t\d+$/);
	assert.equal(t.x, 0);
	assert.equal(t.y, 0);
	assert.equal(t.columns.length, 1);
	const c = t.columns[0];
	assert.equal(c.name, "id");
	assert.equal(c.type, "INT");
	assert.equal(c.pk, true);
	assert.equal(c.nn, true);
	assert.equal(c.ai, true);
	assert.equal(c.ref, null);
});

test("newColumn defaults: no flags, no ref", () => {
	const c = newColumn();
	assert.equal(c.name, "column");
	assert.equal(c.type, "VARCHAR(255)");
	assert.deepEqual(
		{ pk: c.pk, nn: c.nn, ai: c.ai, ux: c.ux, ix: c.ix, ref: c.ref },
		{ pk: false, nn: false, ai: false, ux: false, ix: false, ref: null },
	);
});

test("newSchema defaults to mysql + native sqlite types", () => {
	// The sqliteTypes default matters: it selects the lossless rendering, and it
	// must be present on a fresh schema or the server would have to guess.
	const s = newSchema();
	assert.equal(s.dialect, DEFAULT_DIALECT);
	assert.equal(s.sqliteTypes, DEFAULT_SQLITE_TYPES);
	assert.equal(s.sqliteTypes, "native");
	assert.deepEqual(s.tables, []);
	// both are carried through explicitly
	const t = newTable("t");
	const s2 = newSchema("sqlite", [t], "portable");
	assert.equal(s2.dialect, "sqlite");
	assert.equal(s2.sqliteTypes, "portable");
	assert.deepEqual(s2.tables, [t]);
	// every mode the UI offers is a real value
	assert.deepEqual(SQLITE_TYPES, ["native", "portable"]);
	assert.ok(SQLITE_TYPES.includes(DEFAULT_SQLITE_TYPES));
});

test("adoptIds keeps table ids, allocates column ids, bumps counters", () => {
	const wire = {
		tables: [{ id: "t7", name: "u", columns: [{ name: "id" }, { name: "p" }] }],
	};
	adoptIds(wire);
	assert.equal(wire.tables[0].id, "t7");
	assert.match(wire.tables[0].columns[0].id, /^c\d+$/);
	assert.notEqual(wire.tables[0].columns[0].id, wire.tables[0].columns[1].id);
	const t = newTable("next"); // must not reuse t7
	assert.notEqual(t.id, "t7");
});

test("cloneTable gives fresh ids, keeps refs shape", () => {
	const src = newTable("a");
	src.columns[0].ref = { tableId: "t9", action: "CASCADE" };
	src.columns.push(
		col("extra", { ref: { tableId: "t9", action: "RESTRICT" } }),
	);
	const c = cloneTable(src);
	assert.notEqual(c.id, src.id);
	assert.notEqual(c.columns[0].id, src.columns[0].id);
	assert.notEqual(c.columns[1].id, src.columns[1].id);
	assert.deepEqual(c.columns[0].ref, { tableId: "t9", action: "CASCADE" });
	assert.deepEqual(c.columns[1].ref, { tableId: "t9", action: "RESTRICT" });
	c.columns[0].ref.action = "RESTRICT"; // immutable: src untouched
	assert.equal(src.columns[0].ref.action, "CASCADE");
	// columns array is new
	c.columns.push(newColumn());
	assert.equal(src.columns.length, 2);
});

test("cloneTable deep-copies columns so mutation does not leak", () => {
	const src = newTable("src");
	src.columns[0].comment = "keep";
	const c = cloneTable(src);
	c.columns[0].comment = "mutated";
	c.columns[0].name = "changed";
	assert.equal(src.columns[0].comment, "keep");
	assert.equal(src.columns[0].name, "id");
});

test("cloneTable carries the FK onUpdate action and keeps it independent", () => {
	// A duplicate must not lose ON UPDATE, and mutating the copy must not reach
	// the original: cloneTable rebuilds the ref per column ({...c.ref}), so both
	// referential actions travel with it.
	const src = newTable("a");
	src.columns[0].ref = {
		tableId: "t9",
		action: "CASCADE",
		onUpdate: "SET NULL",
	};
	const c = cloneTable(src);
	assert.equal(c.columns[0].ref.action, "CASCADE");
	assert.equal(c.columns[0].ref.onUpdate, "SET NULL");
	c.columns[0].ref.onUpdate = "RESTRICT";
	assert.equal(src.columns[0].ref.onUpdate, "SET NULL");
	// an FK with no ON UPDATE keeps the empty value rather than gaining one
	src.columns[0].ref = { tableId: "t9", action: "CASCADE", onUpdate: "" };
	assert.equal(cloneTable(src).columns[0].ref.onUpdate, "");
});

test("layout puts referenced tables left; stacks same layer; cycles terminate", () => {
	const users = newTable("users");
	const posts = newTable("posts");
	posts.columns.push(
		col("user_id", {
			type: "INT",
			ref: { tableId: users.id, action: "CASCADE" },
		}),
	);
	const orphan = newTable("orphan");
	const s = { tables: [users, posts, orphan] };
	layout(s);
	assert.ok(users.x < posts.x, "referenced table leftmost");
	assert.equal(users.y, 40);
	assert.ok(orphan.y > users.y, "same-layer tables stack below");
	const a = newTable("a");
	const b = newTable("b");
	a.columns[0].ref = { tableId: b.id, action: "CASCADE" };
	b.columns[0].ref = { tableId: a.id, action: "CASCADE" };
	layout({ tables: [a, b] }); // cycle guard must terminate
	assert.ok(Number.isFinite(a.x) && Number.isFinite(b.x));
});

test("layout assigns deterministic x by FK depth (40 + layer*340)", () => {
	const c = newTable("c");
	const b = newTable("b");
	const a = newTable("a");
	a.columns[0].ref = { tableId: b.id };
	b.columns[0].ref = { tableId: c.id };
	layout({ tables: [a, b, c] });
	assert.equal(c.x, 40);
	assert.equal(b.x, 40 + 340);
	assert.equal(a.x, 40 + 680);
	assert.ok(c.y === 40);
	assert.ok(b.y === 40);
});

test("layout: FK depth 2 layers — a→b→c puts c leftmost, a rightmost", () => {
	const a = newTable("a"),
		b = newTable("b"),
		c = newTable("c");
	a.columns[0].ref = { tableId: b.id };
	b.columns[0].ref = { tableId: c.id };
	layout({ tables: [a, b, c] });
	assert.ok(c.x < b.x && b.x < a.x);
});

test("newTable carries an empty indexes list", () => {
	// Always an array, never undefined, so the UI can push without a guard; the
	// server's omitempty is what keeps it off the wire when empty.
	assert.deepEqual(newTable("t").indexes, []);
});

test("cloneTable deep-copies indexes so the copy is independent", () => {
	// The `...t` spread copies the indexes array by reference, so a duplicated
	// table would share the original's index list without an explicit copy —
	// editing one table's index would silently change the other's.
	const src = newTable("a");
	src.indexes.push({ cols: ["x", "y"] });
	const c = cloneTable(src);
	assert.deepEqual(c.indexes, [{ cols: ["x", "y"] }]);
	assert.notEqual(c.indexes, src.indexes, "index array must be a new array");
	assert.notEqual(
		c.indexes[0].cols,
		src.indexes[0].cols,
		"cols must be copied",
	);
	c.indexes[0].cols.push("z");
	c.indexes[0].name = "renamed";
	assert.deepEqual(src.indexes[0].cols, ["x", "y"], "src cols mutated");
	assert.equal(src.indexes[0].name, undefined, "src name mutated");
	// a table with no indexes field (an older file) clones to an empty list
	assert.deepEqual(
		cloneTable({ ...newTable("b"), indexes: undefined }).indexes,
		[],
	);
});

test("layout stacks tables in same layer vertically by box height", () => {
	const t1 = newTable("t1");
	const t2 = newTable("t2");
	const t3 = newTable("t3");
	layout({ tables: [t1, t2, t3] });
	assert.equal(t1.x, 40);
	assert.equal(t2.x, 40);
	assert.equal(t3.x, 40);
	assert.ok(t2.y > t1.y);
	assert.ok(t3.y > t2.y);
	// spacing comes from geometry.js, so layout() and addTable() cannot drift
	assert.equal(t2.y, t1.y + stackStep(1));
	assert.equal(t3.y, t2.y + stackStep(1));
});

// countCrossings counts inverted edge pairs between two ADJACENT layers
// given their vertical order: for every pair of edges (u1→v1, u2→v2), the
// children's relative order must match the parents' relative order or the
// two curves cross. Edges sharing a node cannot cross and are skipped.
function countCrossings(layerA, layerB, refs) {
	const pi = new Map(layerA.map((t, i) => [t.id, i]));
	const ci = new Map(layerB.map((t, i) => [t.id, i]));
	let n = 0;
	for (let i = 0; i < refs.length; i++) {
		for (let j = i + 1; j < refs.length; j++) {
			const [p1, q1] = refs[i];
			const [p2, q2] = refs[j];
			if (p1 === p2 || q1 === q2) continue;
			if (pi.get(p1) < pi.get(p2) !== ci.get(q1) < ci.get(q2)) n++;
		}
	}
	return n;
}

// The barycenter sweep reorders each layer by its parents' mean position so
// edges stop crossing. With parents [a, b] and children input as [c→b, d→a,
// e→a], the naive order crosses once (b's child on top of a's); the sorted
// order puts both of a's children above b's and crosses zero times.
test("layout orders each layer by parent barycenter to reduce crossings", () => {
	const a = newTable("a");
	const b = newTable("b");
	const c = newTable("c");
	const d = newTable("d");
	const e = newTable("e");
	c.columns[0].ref = { tableId: b.id, action: "CASCADE" };
	d.columns[0].ref = { tableId: a.id, action: "CASCADE" };
	e.columns[0].ref = { tableId: a.id, action: "CASCADE" };
	const refs = [
		[a.id, d.id],
		[a.id, e.id],
		[b.id, c.id],
	];
	// the naive (input) order crosses twice: b's child sits above both of
	// a's children, inverting both edge pairs
	assert.equal(
		countCrossings([a, b], [c, d, e], refs),
		2,
		"fixture must actually cross before sorting, or the test is vacuous",
	);
	const s = { tables: [a, b, c, d, e] };
	layout(s);
	const layer0 = [a, b].sort((x, y) => x.y - y.y);
	const layer1 = [c, d, e].sort((x, y) => x.y - y.y);
	// layer 0 keeps input order (no previous layer to score against)
	assert.deepEqual(
		layer0.map((t) => t.name),
		["a", "b"],
	);
	// a's children (score 0) sit above b's child (score 1)
	assert.deepEqual(
		layer1.map((t) => t.name),
		["d", "e", "c"],
	);
	assert.equal(countCrossings(layer0, layer1, refs), 0);
});

test("adoptIds regenerates foreign/garbage ids, keeps refs resolvable", () => {
	const wire = {
		tables: [
			{
				id: "weird",
				name: "a",
				columns: [{ name: "id", ref: { tableId: "t2" } }],
			},
			{ id: "t2", name: "b", columns: [{ name: "id" }] },
		],
	};
	adoptIds(wire);
	const a = wire.tables[0];
	assert.match(a.id, /^t\d+$/);
	assert.equal(a.columns[0].ref.tableId, "t2"); // refs untouched — parent id stays valid
});

test("adoptIds bumps counter past max id so newTable never collides", () => {
	const wire = {
		tables: [{ id: "t9", name: "a", columns: [{ name: "id", id: "c9" }] }],
	};
	adoptIds(wire);
	for (let i = 0; i < 5; i++) {
		const t = newTable(`x${i}`);
		assert.notEqual(t.id, "t9");
		for (const c of t.columns) assert.notEqual(c.id, "c9");
	}
});

test("adoptIds handles missing column ids and empty schema", () => {
	const empty = { tables: [] };
	adoptIds(empty);
	assert.equal(empty.tables.length, 0);
	const wire = {
		tables: [
			{ id: "t1", name: "x", columns: [{ name: "a" }, { name: "b", id: "" }] },
		],
	};
	adoptIds(wire);
	assert.match(wire.tables[0].columns[0].id, /^c\d+$/);
	assert.match(wire.tables[0].columns[1].id, /^c\d+$/);
	assert.notEqual(wire.tables[0].columns[0].id, wire.tables[0].columns[1].id);
});

// TableCard.svelte / ColumnRow.svelte size the real box from geometry.js via
// --card-* custom properties written by applyCardMetrics(), so the numbers
// cannot be hand-copied and drift. The old version of this test re-asserted
// px literals in the CSS, which is why it passed while the CSS said something
// else entirely: ROW_H claimed 42 (row 26 + comment 16) but the real
// row+comment was 47, so FK edges attached progressively lower down the table
// — 14px off by the fourth column. These tests assert the var() wiring plus
// the written values instead.
const CARD_SRC = readSrc("../src/TableCard.svelte");
let STYLE = CARD_SRC.slice(
	CARD_SRC.indexOf("<style>"),
	CARD_SRC.lastIndexOf("</style>"),
).replace(/\/\*[\s\S]*?\*\//g, "");
// ColumnRow now owns .row/.cmt — merge its style so geometry checks still pass
const ROW_SRC = readSrc("../src/ColumnRow.svelte");
const rowStyle = ROW_SRC.slice(
	ROW_SRC.indexOf("<style>"),
	ROW_SRC.lastIndexOf("</style>"),
).replace(/\/\*[\s\S]*?\*\//g, "");
STYLE += rowStyle;

function ruleBody(selector) {
	const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const m = STYLE.match(new RegExp(`${esc}\\s*\\{([^}]*)\\}`));
	return m ? m[1] : null;
}

function decl(selector, prop) {
	const body = ruleBody(selector);
	if (body === null) return null;
	const m = body.match(new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`));
	return m ? m[1].trim() : null;
}

const px = (v, what) => {
	const n = Number.parseFloat(v);
	if (Number.isNaN(n)) {
		throw new Error(
			`could not read ${what ?? "a width"} from TableCard.svelte's <style> — ` +
				`if the selector or property was renamed, update this test with it`,
		);
	}
	return n;
};

test("TableCard CSS reads the geometry.js box metrics via --card-* vars", () => {
	// geometry.js owns the numbers; the stylesheets only reference them via
	// var(), and applyCardMetrics() writes the values onto each card element
	// (var() inherits into ColumnRow, so no per-row call). A literal here
	// means the single-source wiring was bypassed and the two can drift again.
	assert.equal(decl("section.table", "width"), "var(--card-boxW)");
	assert.equal(decl(".hdr", "height"), "var(--card-hdr)");
	assert.equal(decl(".row", "height"), "var(--card-row)");
	assert.equal(decl(".cmt", "height"), "var(--card-cmt)");
	assert.equal(decl(".cmt", "line-height"), "var(--card-cmt)");
	assert.equal(decl(".addcol", "height"), "var(--card-addcol)");
	assert.equal(
		decl("section.table", "border"),
		"var(--card-bw) solid var(--color-border)",
	);
	// without border-box the borders push the real box past the declared
	// width, and every child's own padding understates its rendered width
	assert.equal(
		decl("section.table", "box-sizing"),
		"border-box",
		"section.table needs box-sizing:border-box so the declared width is the real width",
	);
	// the row is the unit ROW_H counts, so it must not be content-sized
	assert.equal(decl(".row", "box-sizing"), "border-box");
	// the written values must equal the JS constants the model computes with
	const stub = {
		style: {
			setProperty(k, v) {
				this[k] = v;
			},
		},
	};
	applyCardMetrics(stub);
	assert.equal(stub.style["--card-boxW"], `${BOX_W}px`);
	assert.equal(stub.style["--card-hdr"], `${HDR_H}px`);
	assert.equal(stub.style["--card-addcol"], `${ADDCOL_H}px`);
	assert.equal(stub.style["--card-bw"], `${BORDER_H / 2}px`);
	// row + comment line: the per-column step used to walk down the table
	assert.equal(
		Number.parseFloat(stub.style["--card-row"]) +
			Number.parseFloat(stub.style["--card-cmt"]),
		ROW_H,
		"row + comment height must equal ROW_H or FK edges drift down the table",
	);
	// cardMetrics() itself composes ROW_H from its two parts
	const m = cardMetrics();
	assert.equal(m.row + m.cmt, ROW_H);
});

// The connect handle is revealed on hover/focus-within only, which a phone
// never fires: without a coarse-pointer rule it is permanently invisible and
// pointer-events:none, so drag-to-connect silently did not exist on touch.
test("ColumnRow keeps the connect handle reachable on a coarse pointer", () => {
	const m = rowStyle.match(
		/@media\s*\(pointer:\s*coarse\)\s*\{([\s\S]*?)\n\t\}/,
	);
	assert.ok(m, "ColumnRow.svelte has no @media (pointer: coarse) block");
	assert.match(m[1], /\.conn\s*\{[^}]*opacity:\s*1/);
	assert.match(m[1], /\.conn\s*\{[^}]*pointer-events:\s*auto/);
});

// content-visibility skips offscreen cards, so the intrinsic size is what
// reserves their room in the scroll range. Spelled out against the geometry
// numbers: the old shorthand said 183px for a 3-column card that boxHeight()
// puts at 181, so every reveal nudged the scrollbar.
test("TableCard's intrinsic size matches the geometry box", () => {
	assert.equal(decl("section.table", "contain-intrinsic-width"), `${BOX_W}px`);
	// `auto` is the remembered last-rendered height; the length is the fallback
	assert.equal(
		decl("section.table", "contain-intrinsic-height"),
		`auto ${boxHeight(3)}px`,
	);
});

test("boxHeight / stackStep match the real rendered card", () => {
	// The height model, spelled out: header + columns + footer + borders.
	assert.equal(boxHeight(0), HDR_H + ADDCOL_H + BORDER_H);
	assert.equal(boxHeight(3), HDR_H + 3 * ROW_H + ADDCOL_H + BORDER_H);
	// one card plus the gap between cards in a layer
	assert.equal(stackStep(2), boxHeight(2) + GAP);
	// and the two callers of stackStep must agree: layout() and addTable() both
	// place cards this far apart. They used to use different constants (24+GAP
	// vs a bare 36), so this equality is the regression guard.
	const t1 = newTable("t1");
	const t2 = newTable("t2");
	layout({ tables: [t1, t2] });
	assert.equal(t2.y - t1.y, stackStep(1));
});

test("TableCard column row fits inside BOX_W", () => {
	// The row is a label now — name, type, active-flag badges, FK target, edit
	// button — five flex children where there used to be ten controls. It is
	// still a genuine space budget: if the type, flags or FK label grows, the
	// name is squeezed and the assertion on its resulting width fails.
	//
	// The controls themselves moved to ColumnEditModal.svelte, which is sized by
	// its own dialog rather than by BOX_W; the test below covers that.
	const GAP = px(decl(".row", "gap"), ".row gap");
	const PAD = 2 * 2; // .row padding: 1px 2px
	const NAME_MIN = px(decl(".row .cname", "min-width"), ".cname min-width");
	const TYPE_MAX = px(decl(".row .ty", "max-width"), ".ty max-width");
	const FLAGS_MAX = px(decl(".row .flags", "max-width"), ".flags max-width");
	const FK_MAX = px(decl(".row .fkinfo", "max-width"), ".fkinfo max-width");
	const EDIT_W = px(decl(".row .edit", "width"), ".edit width");

	const fixed = NAME_MIN + TYPE_MAX + FLAGS_MAX + FK_MAX + EDIT_W;

	// 5 flex children in the widest row => 4 gaps
	const needed = fixed + 4 * GAP + PAD;
	assert.ok(
		needed <= BOX_W,
		`widest column row needs ${needed}px but the box is ${BOX_W}px ` +
			`(${needed - BOX_W}px over) — the label would spill outside the card`,
	);
	// the name gets whatever is left; it must stay usable
	const nameActual = NAME_MIN + (BOX_W - needed);
	assert.ok(
		nameActual >= 28,
		`name would be squeezed to ${nameActual}px — below a usable width`,
	);
	// and the type must stay wide enough to read the type names
	assert.ok(
		TYPE_MAX >= 60,
		`type label is ${TYPE_MAX}px — too narrow to read the type names`,
	);
});

// The ten controls that used to live in the 26px row are only actually gone if
// they are somewhere else. This pins the destination rather than trusting that
// the row rewrite did not simply delete them.
const MODAL_SRC = readSrc("../src/ColumnEditModal.svelte");

// Read once and shared by the export-paint and marker tests below.
const APP_SRC = readSrc("../src/App.svelte");
const TOKENS_SRC = readSrc("../src/tokens.css");

// ---- cardinality states: flags → labels ----
//
// Cardinality is DERIVED from the ux/nn flags, never stored or written through
// a select: the RelationshipModal writes the flags at creation, the flag
// checkboxes in ColumnEditModal steer them afterwards, and cardinality() reads
// them back. These pin the read side, which is the property that keeps the
// diagram honest: for every flag combination, the labels must be the same
// ones the flags imply.

test("cardinalityState reads all four states from the flags", () => {
	const mk = (flags) => {
		const c = { pk: false, nn: false, ux: false, ...flags };
		return { t: { columns: [c] }, c };
	};
	const cases = [
		[{}, "0..N / 0..1"],
		[{ nn: true }, "0..N / 1..1"],
		[{ ux: true }, "0..1 / 0..1"],
		[{ ux: true, nn: true }, "0..1 / 1..1"],
	];
	for (const [flags, want] of cases) {
		const { t, c } = mk(flags);
		assert.equal(
			cardinalityState(t, c),
			want,
			`flags ${JSON.stringify(flags)}`,
		);
	}
});

// The flag vocabulary is the whole write API now: ux decides the child end,
// nn (or pk, which every emitter writes NOT NULL for) decides the parent end.
// Pin the map directly — no writer pair to round-trip through.
test("ux/nn flags map to the four states", () => {
	const t = (c) => ({ columns: [c] });
	const cases = [
		[{ ux: false, nn: false, pk: false }, "0..N / 0..1"],
		[{ ux: false, nn: true, pk: false }, "0..N / 1..1"],
		[{ ux: true, nn: false, pk: false }, "0..1 / 0..1"],
		[{ ux: true, nn: true, pk: false }, "0..1 / 1..1"],
	];
	for (const [flags, want] of cases) {
		const c = { pk: false, nn: false, ux: false, ...flags };
		assert.equal(
			cardinalityState(t(c), c),
			want,
			`flags ${JSON.stringify(flags)}`,
		);
	}
});

// A sole PK pins the relationship: unique (one child) and emitted NOT NULL
// (mandatory parent), so 0..1 / 1..1 is the only state it can read as. The
// flags still steer the labels around it — clearing the PK is a flag edit
// now, not a select pick.
test("a sole PK reads as 0..1 / 1..1", () => {
	const c = { pk: true, nn: true, ux: false };
	const t = { columns: [c] };
	assert.equal(cardinalityState(t, c), "0..1 / 1..1");
	assert.equal(isSolePk(t, c), true);
	// unsetting ux/nn/pk by hand moves the labels, same rule as any column
	const plain = { pk: false, nn: false, ux: false };
	const tt = { columns: [plain] };
	assert.equal(cardinalityState(tt, plain), "0..N / 0..1");
});

// A composite-PK member is NOT unique on its own, so its child end is 0..N and
// stays steerable via ux — that is what makes a junction table expressible.
// Its PARENT end is pinned to 1..1 though, because every emitter writes NOT
// NULL for any PK column (`c.Nn || c.Pk`), not just a sole one.
test("a composite-PK member reads 0..N / 1..1 and steers via ux", () => {
	const a = { pk: true, nn: true, ux: false };
	const b = { pk: true, nn: true, ux: false };
	const t = { columns: [a, b] };
	assert.equal(isSolePk(t, a), false);
	assert.equal(cardinalityState(t, a), "0..N / 1..1");
	// ux flips the child end without touching the PK
	a.ux = true;
	assert.equal(a.pk, true);
	assert.equal(cardinalityState(t, a), "0..1 / 1..1");
	// clearing pk+nn relaxes the parent end
	a.pk = false;
	a.nn = false;
	assert.equal(cardinalityState(t, a), "0..1 / 0..1");
});

test("CARDINALITY_STATES lists the four derivable states", () => {
	assert.deepEqual(CARDINALITY_STATES.map((s) => s.id).sort(), [
		"0..1 / 0..1",
		"0..1 / 1..1",
		"0..N / 0..1",
		"0..N / 1..1",
	]);
});

// The bug the column work uncovered: a hand-written file can parse to
// `pk=true, nn=false` (`id INT, PRIMARY KEY (id)`), and every emitter writes
// NOT NULL for a PK regardless. Reading `nn` alone made the diagram say 0..1
// where the DDL said 1..1 — the diagram lied.
test("a PK column reads as 1..1 even when nn was never set", () => {
	const c = { pk: true, nn: false, ux: false };
	const t = { columns: [c] };
	// this is the regression: nn is false, but the DDL is NOT NULL
	assert.equal(cardinality(t, c).parent, "1..1");
	assert.equal(cardinalityState(t, c), "0..1 / 1..1");
});

// ---- relationship edge visibility ----
//
// html-to-image does not carry the stylesheet into an export: the exported
// document has no <style> element and no `.edge` rule. Anything styled ONLY by
// a CSS class therefore loses its paint and renders invisible. Measured before
// the fix: a PNG sampled at the curve and at both cardinality labels returned
// the background colour at every point, while the crow's-foot arrowhead stayed
// visible — because it was the one element styled by a presentation attribute.
//
// The values live in geometry.js and are written as attributes in App.svelte, so
// these read both sources. The e2e test samples real PNG pixels; this one is the
// cheap guard that the wiring has not been dropped.
test("edge and label paint is applied as SVG attributes, not class-only", () => {
	// the path carries stroke and stroke-width attributes, picking the
	// palette per theme (dark constants vs light twins from geometry.js)
	assert.match(
		APP_SRC,
		/<path[^>]*stroke=\{e\.self \? \(dark \? EDGE_SELF_STROKE : EDGE_SELF_STROKE_LIGHT\) : \(dark \? EDGE_STROKE : EDGE_STROKE_LIGHT\)\}/s,
		"edge path has no stroke attribute — it would be invisible in an export",
	);
	assert.match(
		APP_SRC,
		/stroke-width=\{EDGE_STROKE_WIDTH\}/,
		"no stroke-width attribute",
	);
	// the labels carry fill and font attributes
	assert.match(
		APP_SRC,
		/fill=\{dark \? LABEL_FILL : LABEL_FILL_LIGHT\}/,
		"labels have no fill attribute",
	);
	assert.match(APP_SRC, /font-size="10"/, "labels have no font-size attribute");
	assert.match(
		APP_SRC,
		/text-anchor=\{LABEL_ANCHOR\}/,
		"labels have no text-anchor",
	);
	// and the halo, so a label is legible over its own line
	assert.match(
		APP_SRC,
		/stroke=\{dark \? LABEL_HALO : LABEL_HALO_LIGHT\}/,
		"labels have no halo stroke",
	);
});

// The constants duplicate tokens.css values on purpose: a CSS custom property
// does not resolve in the exported document either, so they cannot be shared.
// That duplication is load-bearing, so it is pinned here — for BOTH themes:
// :root holds the dark values (first in the file, so the regex below keeps
// matching them) and [data-theme="light"] the light ones.
test("SVG paint constants match their tokens.css values", () => {
	const token = (name) =>
		new RegExp(`${name}:\\s*(#[0-9a-fA-F]{3,8})`)
			.exec(TOKENS_SRC)?.[1]
			?.toLowerCase();
	assert.equal(
		EDGE_STROKE.toLowerCase(),
		token("--color-edge"),
		"EDGE_STROKE != --color-edge",
	);
	assert.equal(
		EDGE_SELF_STROKE.toLowerCase(),
		token("--color-accent"),
		"EDGE_SELF_STROKE != --color-accent",
	);
	assert.equal(
		LABEL_FILL.toLowerCase(),
		token("--color-text-muted"),
		"LABEL_FILL != --color-text-muted",
	);
	assert.equal(
		LABEL_HALO.toLowerCase(),
		token("--color-bg"),
		"LABEL_HALO != --color-bg",
	);
});

// The light palette lives in its own block; first-occurrence matching above
// cannot see it, so it gets its own assertions.
test("light paint constants match the [data-theme=light] tokens", () => {
	const lightToken = (name) =>
		new RegExp(
			`\\[data-theme="light"\\][\\s\\S]*?${name}:\\s*(#[0-9a-fA-F]{3,8})`,
		)
			.exec(TOKENS_SRC)?.[1]
			?.toLowerCase();
	assert.ok(lightToken("--color-edge"), "light block missing from tokens.css");
	assert.equal(
		EDGE_STROKE_LIGHT.toLowerCase(),
		lightToken("--color-edge"),
		"EDGE_STROKE_LIGHT != light --color-edge",
	);
	assert.equal(
		EDGE_SELF_STROKE_LIGHT.toLowerCase(),
		lightToken("--color-accent"),
		"EDGE_SELF_STROKE_LIGHT != light --color-accent",
	);
	assert.equal(
		LABEL_FILL_LIGHT.toLowerCase(),
		lightToken("--color-text-muted"),
		"LABEL_FILL_LIGHT != light --color-text-muted",
	);
	assert.equal(
		LABEL_HALO_LIGHT.toLowerCase(),
		lightToken("--color-bg"),
		"LABEL_HALO_LIGHT != light --color-bg",
	);
});

// ---- relationship edge visibility ----
//
// The crow's-foot arrowhead EXISTED in the exported SVG but could not be SEEN:
// it was a 7x7 marker whose path carried no stroke-width — a marker's contents
// do not inherit the referencing path's — so it drew at 1px, in the same #888
// grey as its own line. Measured in the export: 22 differing pixels in a 6x7
// box. These read the real sources, because the failure is a rendering property
// that no coordinate assertion can catch.
const crowMarker = () =>
	APP_SRC.slice(APP_SRC.indexOf('id="crow"'), APP_SRC.indexOf("</marker>"));

test("crow's-foot marker is large enough and stroked to be visible", () => {
	const marker = crowMarker();
	assert.ok(marker, "crow marker not found in App.svelte");
	const w = Number(/markerWidth="(\d+)"/.exec(marker)?.[1]);
	const h = Number(/markerHeight="(\d+)"/.exec(marker)?.[1]);
	assert.ok(w >= 10 && h >= 10, `marker is ${w}x${h}, too small to see at 1x`);
	const sw = Number(/stroke-width="([\d.]+)"/.exec(marker)?.[1]);
	assert.ok(sw >= 1.5, `marker stroke-width ${sw} is a hairline`);
});

// context-stroke is the documented way for a marker to inherit its path's
// paint, but it does NOT resolve when that paint comes from a CSS class — the
// marker keeps the literal string and paints NOTHING. Verified in the browser:
// it turned a faint arrow into no arrow, worse than the bug it was fixing.
test("crow's-foot marker does not rely on context-stroke", () => {
	assert.ok(
		!crowMarker().includes("context-stroke"),
		"marker uses context-stroke, which does not resolve against a class-styled path",
	);
});

// The marker's colour is theme-aware: it is a presentation attribute, so it
// cannot read the CSS var, and the palette is picked the same way the edge
// line's is (geometry.js dark/light twins). A literal hex here would freeze
// one theme and disagree with the other. The actual token equality for both
// themes is the constants test above; this checks the wiring survived.
test("marker stroke is theme-aware and uses the edge constants", () => {
	const marker = crowMarker();
	assert.match(
		marker,
		/stroke=\{dark \? EDGE_STROKE : EDGE_STROKE_LIGHT\}/,
		"marker stroke is not picked from the edge constants",
	);
	// and the line still consumes the token on screen
	assert.match(APP_SRC, /\.edge\s*\{[^}]*stroke:\s*var\(--color-edge\)/s);
});

// The edge must stay brighter than the old #888, and distinct from both the
// self-edge accent and the label colour, or the arrowhead merges into its line.
test("edge colour is brighter than the old grey and distinct from its neighbours", () => {
	const edge = /--color-edge:\s*(#[0-9a-fA-F]{3,8})/.exec(TOKENS_SRC)?.[1];
	const accent = /--color-accent:\s*(#[0-9a-fA-F]{3,8})/.exec(TOKENS_SRC)?.[1];
	const muted = /--color-text-muted:\s*(#[0-9a-fA-F]{3,8})/.exec(
		TOKENS_SRC,
	)?.[1];
	assert.ok(edge && accent && muted);
	assert.notEqual(edge, "#888888", "edge colour is the old invisible grey");
	assert.notEqual(
		edge,
		accent,
		"edge colour collides with the self-edge accent",
	);
	assert.notEqual(edge, muted, "edge colour collides with the label colour");
});

test("ColumnEditModal holds every control the row gave up", () => {
	// name, type and comment inputs, plus the FK and action selects
	assert.match(MODAL_SRC, /class="cname"/, "name input missing from modal");
	assert.match(MODAL_SRC, /class="type"/, "type select missing from modal");
	assert.match(MODAL_SRC, /class="cmt"/, "comment input missing from modal");
	assert.match(MODAL_SRC, /class="fk"/, "FK select missing from modal");
	assert.match(MODAL_SRC, /class="act"/, "ON DELETE select missing from modal");
	assert.match(MODAL_SRC, /class="dflt"/, "default input missing from modal");
	assert.match(
		MODAL_SRC,
		/commitDefault/,
		"the default input is not wired to its mutation",
	);
	// ON UPDATE is a second select, so the single class="act" match above cannot
	// see it: pin the label and the mutation, or a missing ON UPDATE control
	// passes this test by virtue of its sibling existing.
	assert.match(MODAL_SRC, /ON UPDATE/, "ON UPDATE control missing from modal");
	assert.match(
		MODAL_SRC,
		/setRefOnUpdate/,
		"ON UPDATE is not wired in the modal",
	);
	// the array control must exist AND be gated on the postgres dialect: the
	// server refuses to emit an array type for any other dialect, so offering
	// the control elsewhere would let the user build a schema that cannot save
	assert.match(MODAL_SRC, /class="isarray"/, "array toggle missing from modal");
	assert.match(
		MODAL_SRC,
		/toggleArray/,
		"array toggle is not wired in the modal",
	);
	assert.match(
		MODAL_SRC,
		/dialect === "postgres"/,
		"array toggle is not gated on the postgres dialect",
	);
	// all five flags still wired to their mutations
	assert.match(MODAL_SRC, /togglePk/, "PK is not wired in the modal");
	assert.match(MODAL_SRC, /toggleFlag/, "the flag toggles are not wired");
	// removing a column is still reachable, or the row lost its delete affordance
	assert.match(MODAL_SRC, /rmColumn/, "remove-column is not reachable");
	// the modal must not reintroduce what the row was freed from: it is a
	// dialog so BOX_W does not bind it, but it must use no inline styles —
	// the CSP is style-src 'self' and would block them
	assert.ok(
		!MODAL_SRC.includes('style="'),
		"ColumnEditModal uses an inline style attribute, which the CSP blocks",
	);
	// and it must be a native <dialog>, which is what provides the top layer,
	// focus trapping and Escape-to-close without an overlay reimplementation
	assert.match(MODAL_SRC, /<dialog\b/, "modal is not a native <dialog>");
	assert.match(MODAL_SRC, /showModal\(\)/, "modal never calls showModal()");
});

// uniqName increments a trailing number instead of appending to it. The old
// `base + ++i` produced table1, table12, table13 — skipping table2..table11,
// which is what a user sees as "why did my table numbers jump?".
test("uniqName increments the trailing number rather than appending", () => {
	assert.equal(uniqName("table1", ["users"]), "table1");
	assert.equal(uniqName("table1", ["users", "table1"]), "table2");
	assert.equal(uniqName("table1", ["users", "table1", "table2"]), "table3");
	// the regression: with 1..11 taken, the next must be 12 — not "table12" from
	// concatenation, and not a jump past 11.
	const many = [
		"table1",
		...Array.from({ length: 10 }, (_, i) => `table${i + 2}`),
	];
	assert.equal(uniqName("table1", many), "table12");
});

test("uniqName appends a number when the base has no trailing digits", () => {
	assert.equal(uniqName("users_copy", ["users"]), "users_copy");
	assert.equal(uniqName("users_copy", ["users", "users_copy"]), "users_copy2");
	assert.equal(
		uniqName("users_copy", ["users_copy", "users_copy2"]),
		"users_copy3",
	);
});

test("uniqName fills the first free number, not just max+1", () => {
	// table2 freed by deletion → reused, keeping names dense
	assert.equal(uniqName("table1", ["table1", "table3"]), "table2");
});

test("uniqName handles multi-digit suffixes and empty taken sets", () => {
	assert.equal(uniqName("table9", ["table9"]), "table10");
	assert.equal(uniqName("table10", ["table10"]), "table11");
	assert.equal(uniqName("t1", []), "t1");
});

import {
	captureBg,
	captureOptions,
	captureRoot,
	captureSize,
	decodeSvgDataUrl,
	pngFilename,
	svgFilename,
} from "../src/capture.js";

test("pngFilename mirrors exportFilename with .png", () => {
	assert.equal(pngFilename("mydb.sql", "mysql"), "mydb.png");
	assert.equal(pngFilename("MYDB.SQL", "mysql"), "MYDB.png");
	assert.equal(pngFilename("", "mysql"), "mysql-schema.png");
	assert.equal(pngFilename("", "postgres"), "postgres-schema.png");
	assert.equal(pngFilename(null, "sqlite"), "sqlite-schema.png");
	assert.equal(pngFilename("", ""), "erd-schema.png");
});

test("svgFilename mirrors pngFilename with .svg", () => {
	assert.equal(svgFilename("mydb.sql", "mysql"), "mydb.svg");
	assert.equal(svgFilename("MYDB.SQL", "mysql"), "MYDB.svg");
	assert.equal(svgFilename("", "mysql"), "mysql-schema.svg");
	assert.equal(svgFilename(null, "postgres"), "postgres-schema.svg");
	assert.equal(svgFilename("", ""), "erd-schema.svg");
});

// toSvg() returns a data URL, and writing that straight to a .svg file would
// produce a file starting "data:image/svg+xml..." that no viewer opens. These
// pin the unwrapping, which is the part of the SVG path with a failure mode.
test("decodeSvgDataUrl unwraps an encodeURIComponent data URL to SVG source", () => {
	const src = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="5"/></svg>';
	const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(src)}`;
	assert.equal(decodeSvgDataUrl(dataUrl), src);
	// the decoded form must actually start with the tag, which is the property
	// that makes the output a valid .svg file
	assert.ok(decodeSvgDataUrl(dataUrl).startsWith("<svg"));
});

test("decodeSvgDataUrl handles base64 and rejects non-SVG payloads", () => {
	const src = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
	const b64 = Buffer.from(src, "utf8").toString("base64");
	assert.equal(
		decodeSvgDataUrl(`data:image/svg+xml;base64,${b64}`),
		src,
		"base64 data URL must decode too",
	);
	// not a data URL at all → the capture contract was broken
	assert.throws(() => decodeSvgDataUrl("<svg></svg>"), /no data URL/);
	// a data URL that decodes to something other than SVG must not be written
	// out as a .svg file
	assert.throws(
		() => decodeSvgDataUrl("data:text/plain,not%20svg"),
		/did not decode to SVG/,
	);
	assert.throws(() => decodeSvgDataUrl("data:image/svg+xml"), /malformed/);
});

test("captureSize measures the whole diagram, not the viewport", () => {
	const s = {
		tables: [
			{ x: 40, y: 40, columns: [{}, {}] },
			{ x: 380, y: 200, columns: [{}] },
		],
	};
	// widest right edge: 380 + BOX_W(280) = 660, plus 40 pad
	// lowest bottom edge: 200 + boxHeight(1)=97 = 297, plus 40 pad
	assert.deepEqual(captureSize(s), { width: 700, height: 337 });
});

// The bug this pins: html-to-image sized its output from the canvas's
// clientHeight — the *viewport* — because captureSize() existed but was never
// passed to it. A 9-table diagram in a 1280x800 window exported 1280x759 with
// the last two tables cropped off, and the e2e test passed anyway because it
// only asserted a PNG signature and >1000 bytes. Sizing from the cards makes
// the result independent of any viewport, so this asserts a card below the fold
// is still counted.
test("captureSize includes cards below the fold", () => {
	const far = { x: 40, y: 5000, columns: [{}, {}] };
	const size = captureSize({ tables: [far] });
	assert.equal(size.height, 5000 + 139 + 40);
	assert.ok(size.height > 800, "a card below the fold must still be counted");
});

test("captureSize returns null with nothing to draw", () => {
	assert.equal(captureSize({ tables: [] }), null);
	assert.equal(captureSize(null), null);
});

test("captureOptions neutralizes zoom and sizes to the diagram", () => {
	assert.equal(captureOptions({ width: 360, height: 337 }).width, 360);
	assert.equal(captureOptions({ width: 360, height: 337 }).height, 337);
	// the clone copies `.zoom`'s scale(z): without this the export follows zoom
	assert.equal(
		captureOptions({ width: 360, height: 337 }).style.transform,
		"none",
	);
});

// The exported plate must follow the theme. Hardcoding the dark ink painted a
// light-theme diagram (light cards, white label haloes) on a dark background.
test("captureOptions takes the theme background, not a fixed ink", () => {
	assert.equal(
		captureOptions({ width: 360, height: 337 }, "#ffffff").backgroundColor,
		"#ffffff",
	);
	// no document under node --test: the dark fallback keeps exports opaque
	assert.match(captureBg(), /^#[0-9a-f]{6}$/i);
});

test("captureRoot targets the zoom layer when present", () => {
	const zoom = { cls: "zoom" };
	const canvas = { querySelector: (sel) => (sel === ".zoom" ? zoom : null) };
	assert.equal(captureRoot(canvas), zoom);
	// markup drift / plain-element tests: fall back to the given element
	const bare = { querySelector: () => null };
	assert.equal(captureRoot(bare), bare);
	assert.equal(captureRoot(null), null);
});

test("layout is idempotent — second run moves nothing (arrange no-op guard premise)", () => {
	const s = newSchema("mysql", [newTable("users"), newTable("posts")]);
	s.tables[0].columns.push({
		id: "c9",
		name: "post_id",
		type: "INT",
		pk: false,
		nn: true,
		ai: false,
		ux: false,
		ix: false,
		comment: "",
		default: "",
		ref: { tableId: s.tables[1].id, action: "CASCADE", onUpdate: "" },
	});
	layout(s);
	const after1 = s.tables.map((t) => `${t.x},${t.y}`).join("|");
	layout(s);
	assert.equal(
		s.tables.map((t) => `${t.x},${t.y}`).join("|"),
		after1,
		"layout must be a fixed point or Arrange would never report no-op",
	);
});
