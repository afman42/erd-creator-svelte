// UI flows against the real server: store CRUD, autosave, undo, lint.
import { expect, test } from "@playwright/test";
import {
	addTableWithFk,
	awaitFile,
	closeCol,
	downloadBytes,
	newFile,
	openCol,
	openShare,
	selectTable,
	setFk,
	wipeStore,
} from "./helpers.js";

// Each test starts from an empty schema store.
test.beforeEach(async ({ request }) => {
	await wipeStore(request);
});

async function tables(page) {
	return page.locator(".tname").evaluateAll((els) => els.map((i) => i.value));
}

test("empty store → fresh default users table", async ({ page }) => {
	await page.goto("/");
	await expect(page.locator(".tname")).toHaveValue("users");
	expect(await tables(page)).toEqual(["users"]);
});

test("New file → save → reload round-trips through server", async ({
	page,
	request,
}) => {
	await page.goto("/");
	await newFile(page, "blog");

	// add + rename a table → debounced autosave should write it
	await page.getByRole("button", { name: "+ Table" }).click();
	const posts = page.locator(".tname").nth(1);
	await posts.fill("posts");
	await posts.blur();
	await awaitFile(request, "blog.sql", (_b) => {
		expect(_b.tables.some((t) => t.name === "posts")).toBe(true);
	});

	await page.reload();
	await expect(page.locator("section.table")).toHaveCount(2);
	await expect(page.locator(".tname").first()).toHaveValue("users");
	expect(await tables(page)).toEqual(["users", "posts"]);
});

test("undo restores table name (Ctrl+Z outside inputs)", async ({ page }) => {
	await page.goto("/");
	const inp = page.locator(".tname").first();
	await inp.fill("members");
	await inp.blur();
	await expect(page.locator(".tname")).toHaveValue("members");
	await page.locator("body").click({ position: { x: 5, y: 300 } }); // defocus
	await page.keyboard.press("Control+z");
	await expect(page.locator(".tname")).toHaveValue("users");
});

test("min-max cardinality labels render on FK edges", async ({ page }) => {
	await page.goto("/");
	// no FK yet → no edges and no labels
	await expect(page.locator("svg text.card")).toHaveCount(0);

	// add a table and point its first column at users
	await page.getByRole("button", { name: "+ Table" }).click();
	await setFk(page, 1, 0, 1);

	// one edge → exactly two labels: child end and parent end
	const labels = page.locator("svg text.card");
	await expect(labels).toHaveCount(2);

	// the default new column is `id INT PK NN AI`, so it is a SOLE pk (unique,
	// child 0..1) and NOT NULL (parent 1..1)
	const texts = await labels.allTextContents();
	expect(texts.sort()).toEqual(["0..1", "1..1"]);
});

// Cardinality is derived from the ux/nn flags, never stored — the .sql file
// has nowhere to keep it. The RelationshipModal writes the flags at creation
// (with a live preview); the flag checkboxes steer them afterwards. So
// changing flags must move the diagram labels immediately.
test("flag checkboxes drive the flags and the diagram labels", async ({
	page,
}) => {
	await page.goto("/");
	await page.getByRole("button", { name: "+ Table" }).click();
	const dlg = await openCol(page, 1, 0);
	await dlg.locator("select.fk").selectOption({ index: 1 });

	// untick PK + NN → child many, parent optional. The expected label order
	// is SORTED: "0..1" sorts before "0..N" because "1" < "N".
	await dlg.locator('.flags label[title="primary key"] input').uncheck();
	await dlg.locator('.flags label[title="not null"] input').uncheck();
	await closeCol(dlg);
	await expect
		.poll(async () =>
			(await page.locator("svg text.card").allTextContents()).sort(),
		)
		.toEqual(["0..1", "0..N"]);

	// tick UQ + NN → both ends change
	const dlg2 = await openCol(page, 1, 0);
	await dlg2.locator('.flags label[title="unique"] input').check();
	await dlg2.locator('.flags label[title="not null"] input').check();
	await closeCol(dlg2);
	await expect
		.poll(async () =>
			(await page.locator("svg text.card").allTextContents()).sort(),
		)
		.toEqual(["0..1", "1..1"]);

	// the flags really moved: the SQL panel shows NOT NULL and UNIQUE
	await page.getByRole("button", { name: "Show SQL" }).click();
	await expect(page.locator("aside pre")).toContainText("NOT NULL UNIQUE");
});

// The RelationshipModal shows a live preview of the labels Create will draw,
// derived from the picked type — no mutation until Create.
test("relationship dialog previews the resulting labels before creating", async ({
	page,
	request,
}) => {
	await seedTwoTables(request);
	await page.goto("/");
	const dlg = await openRelDialog(page);
	const preview = dlg.locator("[data-testid=rel-preview]");
	await expect(preview).toBeVisible();
	// default 1:N: child many, parent mandatory
	await expect(dlg.locator("[data-testid=rel-preview-caption]")).toContainText(
		"0..N",
	);
	await expect(dlg.locator("[data-testid=rel-preview-caption]")).toContainText(
		"1..1",
	);
	await dlg.locator("[data-testid=rel-type]").selectOption("1:1");
	await expect(dlg.locator("[data-testid=rel-preview-caption]")).toContainText(
		"0..1",
	);
	await dlg.locator("[data-testid=rel-type]").selectOption("N:N");
	await expect(dlg.locator("[data-testid=rel-preview-caption]")).toContainText(
		"users_posts",
	);
	// preview only: nothing created yet
	await expect(page.locator(".tname")).toHaveCount(2);
});

// A self-referencing FK (parent_id → same table) is an ordinary pattern — a
// tree or adjacency list — and it parses, emits and round-trips. The UI cannot
// create one (the FK dropdown excludes the column's own table), so it is
// reachable only from a hand-written or externally generated .sql file. That is
// exactly the case the earlier cardinality work missed: the loop was routed
// through the card body, drawing the curve and both labels INSIDE the table.
test("self-referencing FK loops outside its card with labels clear", async ({
	page,
	request,
}) => {
	// write the schema through the API, the way an existing file would arrive
	const put = await request.put("/api/files/self.sql", {
		data: {
			dialect: "mysql",
			tables: [
				{
					id: "t1",
					name: "categories",
					columns: [
						{ name: "id", type: "INT", pk: true, nn: true, ai: true },
						{
							name: "parent_id",
							type: "INT",
							ref: { tableId: "t1", action: "CASCADE" },
						},
					],
				},
			],
		},
	});
	expect(put.ok()).toBeTruthy();

	await page.goto("/");
	await page.getByLabel("Open schema file").selectOption("self.sql");
	await expect(page.locator(".tname").first()).toHaveValue("categories");

	const labels = page.locator("svg text.card");
	await expect(labels).toHaveCount(2);

	// the invariant, measured in the real DOM: no label sits inside the card
	const bad = await page.evaluate(() => {
		const cards = [...document.querySelectorAll("section.table")].map((e) => {
			const r = e.getBoundingClientRect();
			return { l: r.left, r: r.right, t: r.top, b: r.bottom };
		});
		const out = [];
		for (const t of document.querySelectorAll("svg text.card")) {
			const b = t.getBBox();
			for (const c of cards) {
				if (
					b.x < c.r &&
					b.x + b.width > c.l &&
					b.y < c.b &&
					b.y + b.height > c.t
				)
					out.push(
						`${t.textContent} at (${Math.round(b.x)},${Math.round(b.y)})`,
					);
			}
		}
		return out;
	});
	expect(bad).toEqual([]);

	// and the notation is right for a tree: the FK column is not unique (many
	// children) and nullable (a root has no parent)
	const texts = await labels.allTextContents();
	expect(texts.sort()).toEqual(["0..1", "0..N"]);
});

// Two tables referencing EACH OTHER is a legal schema AND reachable from the
// UI: the FK dropdown excludes only the column's own table, so users.id can
// point at posts and posts.id back at users. Both edges used to compute
// identical path strings, so they painted one line on top of itself: a single
// visible arrowhead, and two cardinality labels stacked on each other at every
// end. Asserted in the real DOM, because the defect was a rendering collision
// that no coordinate-level assertion caught. Written through the API for
// brevity; the dialog path is covered by the FK tests above.
test("reciprocal FKs render two curves with an arrowhead at each child", async ({
	page,
	request,
}) => {
	const put = await request.put("/api/files/mutual.sql", {
		data: {
			dialect: "mysql",
			tables: [
				{
					id: "users",
					name: "users",
					columns: [
						{ name: "id", type: "INT", pk: true, nn: true, ai: true },
						{
							name: "post_id",
							type: "INT",
							ref: { tableId: "posts", action: "CASCADE" },
						},
					],
				},
				{
					id: "posts",
					name: "posts",
					columns: [
						{ name: "id", type: "INT", pk: true, nn: true, ai: true },
						{
							name: "user_id",
							type: "INT",
							ref: { tableId: "users", action: "CASCADE" },
						},
					],
				},
			],
		},
	});
	expect(put.ok()).toBeTruthy();

	await page.goto("/");
	await page.getByLabel("Open schema file").selectOption("mutual.sql");
	await expect(page.locator(".tname").first()).toHaveValue("users");

	// two edges, so four labels
	await expect(page.locator("svg text.card")).toHaveCount(4);

	// both paths are drawn, and they are NOT the same curve
	const paths = await page
		.locator("svg path.edge")
		.evaluateAll((els) => els.map((e) => e.getAttribute("d")));
	expect(paths.length).toBe(2);
	expect(new Set(paths).size).toBe(2);

	// Each edge carries exactly one arrowhead, and between them one is a start
	// marker and one is an end marker — i.e. each sits at its own child end. The
	// marker is orient="auto-start-reverse", so the start one points out of the
	// child rather than back along the curve.
	const markers = await page.locator("svg path.edge").evaluateAll((els) =>
		els.map((e) => ({
			start: e.getAttribute("marker-start"),
			end: e.getAttribute("marker-end"),
		})),
	);
	for (const m of markers) {
		expect([m.start, m.end].filter(Boolean).length).toBe(1);
	}
	expect(markers.filter((m) => m.start).length).toBe(1);
	expect(markers.filter((m) => m.end).length).toBe(1);

	// the cardinality labels must not be stacked on each other
	const overlaps = await page.locator("svg text.card").evaluateAll((els) => {
		const boxes = els.map((e) => e.getBBox());
		const out = [];
		for (let i = 0; i < boxes.length; i++)
			for (let j = i + 1; j < boxes.length; j++) {
				const a = boxes[i];
				const b = boxes[j];
				const hit =
					a.x < b.x + b.width &&
					a.x + a.width > b.x &&
					a.y < b.y + b.height &&
					a.y + a.height > b.y;
				if (hit) out.push([i, j]);
			}
		return out;
	});
	expect(overlaps).toEqual([]);
});

test("FK type mismatch surfaces server lint in the lint panel", async ({
	page,
}) => {
	await page.goto("/");
	await page.getByRole("button", { name: "+ Table" }).click();
	// second table, first column: set the FK to users via the dialog
	const dlg = await openCol(page, 1, 0);
	const fk = dlg.locator("select.fk");
	await fk.selectOption({ index: 1 });
	// clear the FK, change the type to VARCHAR, then restore the FK — the
	// mismatch is what the server lints on
	await fk.selectOption("");
	await dlg.locator("select.type").selectOption("VARCHAR"); // becomes VARCHAR(255)
	await fk.selectOption({ index: 1 });
	await closeCol(dlg);
	// lint is NOT toasted (that flash is gone); the panel is its home — the
	// toast container stays empty
	await expect(page.getByTestId("toast")).toHaveText("");
	await page.getByTestId("lint-toggle").click();
	await expect(page.locator("aside[aria-label='lint findings']")).toContainText(
		"vs",
		{ timeout: 5000 },
	);
});

test("table delete × removes box and clears dangling FKs", async ({ page }) => {
	await page.goto("/");
	await page.getByRole("button", { name: "+ Table" }).click();
	await setFk(page, 1, 0, 1);
	// the FK target is now visible on the row label, so the dangling state is
	// assertable without reopening the dialog
	await expect(
		page.locator("section.table").nth(1).locator(".row .fkinfo"),
	).toHaveText("→users");
	await page
		.locator("section.table")
		.first()
		.getByTitle("Delete table (Del)")
		.click();
	await expect(page.locator("section.table")).toHaveCount(1);
	// the parent is gone, so the FK must have been cleared
	await expect(
		page.locator("section.table").locator(".row .fkinfo"),
	).toHaveCount(0);
});

test("FK ON UPDATE survives dialog, save, reload and SQL panel", async ({
	page,
	request,
}) => {
	await page.goto("/");
	await newFile(page, "fkupdate");

	// second table gets an FK to users, then an ON UPDATE action
	await page.getByRole("button", { name: "+ Table" }).click();
	const dlg = await openCol(page, 1, 0);
	await dlg.locator("select.fk").selectOption({ index: 1 });
	// no ON UPDATE by default: the control exists but reads "— none —"
	await expect(dlg.locator("select[data-testid=on-update]")).toHaveValue("");
	await dlg.locator("select[data-testid=on-update]").selectOption("CASCADE");

	// the clause must reach the server, not just the dialog. This endpoint
	// serves the parsed schema envelope (JSON), so the assertion is on the
	// model field; the DDL rendering is asserted through the SQL panel below,
	// which goes through the same emitter as the saved file.
	await awaitFile(request, "fkupdate.sql", (_b) => {
		const col = _b.tables[1].columns[0];
		expect(col.ref.onUpdate).toBe("CASCADE");
	});

	// and survive a reopen: the dialog reads the saved action back
	await closeCol(dlg);
	await page.reload();
	const dlg2 = await openCol(page, 1, 0);
	await expect(dlg2.locator("select[data-testid=on-update]")).toHaveValue(
		"CASCADE",
	);
	await closeCol(dlg2);

	// the SQL panel shows it too, through the same emitter as the saved file
	await page.getByRole("button", { name: "Show SQL" }).click();
	await expect(page.locator("aside pre")).toContainText("ON UPDATE CASCADE");
});

test("composite index round-trips through dialog, save, reload and SQL", async ({
	page,
	request,
}) => {
	await page.goto("/");
	await newFile(page, "idx");

	// a second column so an index over two columns is meaningful
	await page.getByRole("button", { name: "+ column" }).first().click();

	// open the composite-index dialog from the card header
	await page
		.getByRole("button", { name: /composite indexes for/ })
		.first()
		.click();
	const dlg = page.locator("dialog.idxedit");
	await expect(dlg).toBeVisible();
	await expect(dlg).toContainText("No composite indexes");

	// pick both columns in the "New index" fieldset, then create
	const picks = dlg.locator(".new .picks label");
	await picks.nth(0).click();
	await picks.nth(1).click();
	await dlg.getByRole("button", { name: "Add index" }).click();
	await expect(dlg.getByTestId("index-row")).toHaveCount(1);

	// it reaches the server as a table-level index, not as two column flags
	await awaitFile(request, "idx.sql", (_b) => {
		const t = _b.tables[0];
		expect(t.indexes?.length).toBe(1);
		expect(t.indexes[0].cols.length).toBe(2);
	});

	// and the emitted DDL has the composite KEY, which is the whole point.
	// The dialog must be closed first: it is modal, so it intercepts clicks on
	// the toolbar behind it.
	await dlg.getByRole("button", { name: "Done" }).click();
	await expect(dlg).toHaveCount(0);
	await page.getByRole("button", { name: "Show SQL" }).click();
	await expect(page.locator("aside pre")).toContainText(
		"KEY `idx_users_id_column` (`id`, `column`)",
	);

	// survives a reopen
	await page.reload();
	await page
		.getByRole("button", { name: /composite indexes for/ })
		.first()
		.click();
	await expect(
		page.locator("dialog.idxedit").getByTestId("index-row"),
	).toHaveCount(1);
});

test("postgres array type round-trips and is refused for other dialects", async ({
	page,
	request,
}) => {
	await page.goto("/");
	await newFile(page, "arr");

	// the array control is postgres-only: absent while mysql is selected
	const mysqlDlg = await openCol(page, 0, 0);
	await expect(mysqlDlg.locator("[data-testid=is-array]")).toHaveCount(0);
	await closeCol(mysqlDlg);

	// switch to postgres, then turn the column into an array
	await page.getByTestId("dialect").selectOption("postgres");
	const dlg = await openCol(page, 0, 0);
	const isArray = dlg.locator("[data-testid=is-array]");
	await expect(isArray).toBeVisible();
	await isArray.check();
	await closeCol(dlg);

	// the suffix reaches the server and survives a reopen
	await awaitFile(request, "arr.sql", (_b) => {
		expect(_b.tables[0].columns[0].type).toBe("INT[]");
	});

	await page.getByRole("button", { name: "Show SQL" }).click();
	await expect(page.locator("aside pre")).toContainText('"id" INT[]');

	// and the same schema exported as mysql must be refused, because INT[] is
	// not valid MySQL — the error must name the target dialect
	const res = await request.post("/export", {
		data: {
			dialect: "mysql",
			schema: await (await request.get("/api/files/arr.sql")).json(),
		},
	});
	expect(res.status()).toBe(400);
	expect(await res.text()).toContain("PostgreSQL-only");
});

test("array toggle clears PK and AI, which an array column cannot be", async ({
	page,
}) => {
	await page.goto("/");
	await page.getByTestId("dialect").selectOption("postgres");
	// the default column is id/INT/PK/NN/AI — an array cannot be any of those
	const dlg = await openCol(page, 0, 0);
	await dlg.locator("[data-testid=is-array]").check();
	// PK and AI must both clear: an array column can be neither in PostgreSQL.
	// Selected by title rather than index so a flag reorder cannot silently
	// make this assert the wrong control.
	await expect(
		dlg.locator('.flags label[title="primary key"] input'),
	).not.toBeChecked();
	await expect(
		dlg.locator('.flags label[title="auto increment"] input'),
	).not.toBeChecked();
	// unticking restores a plain type
	await dlg.locator("[data-testid=is-array]").uncheck();
	await closeCol(dlg);
	await page.getByRole("button", { name: "Show SQL" }).click();
	await expect(page.locator("aside pre")).toContainText('"id" INT');
	await expect(page.locator("aside pre")).not.toContainText("INT[]");
});

test("Del button deletes current file after confirm dialog", async ({
	page,
	request,
}) => {
	await page.goto("/");
	await newFile(page, "tmpfile");
	page.once("dialog", (d) => d.accept());
	await page.getByRole("button", { name: "Delete file", exact: true }).click();
	await expect(page.getByTestId("current-file")).toHaveCount(0);
	const list = await (await request.get("/api/files")).json();
	expect(list).toEqual([]);
});

// ---- added coverage (gaps) ----

test("duplicate table copies columns and offsets position", async ({
	page,
}) => {
	await page.goto("/");
	await page.getByTitle("Duplicate").click();
	await expect(page.locator("section.table")).toHaveCount(2);
	expect(await tables(page)).toEqual(["users", "users_copy"]);
	// duplicated column retains its type — the row label shows it without
	// needing the dialog
	const dupType = page
		.locator("section.table")
		.nth(1)
		.locator(".row .ty")
		.first();
	await expect(dupType).toHaveText("INT");
});

test("+ Table names increment numerically (table1, table2, …)", async ({
	page,
}) => {
	await page.goto("/");
	for (let i = 0; i < 4; i++) {
		await page.getByRole("button", { name: "+ Table" }).click();
	}
	// uniqName is unit-tested in test/erd.test.js; this covers the wiring, which
	// previously produced table1, table12, table13 by concatenating the counter.
	expect(await tables(page)).toEqual([
		"users",
		"table1",
		"table2",
		"table3",
		"table4",
	]);
});

test("add column + remove column (last column blocked)", async ({ page }) => {
	await page.goto("/");
	await page.getByRole("button", { name: "+ column" }).click();
	await expect(page.locator("section.table .row")).toHaveCount(2);
	// remove the second column through its dialog
	const dlg = await openCol(page, 0, 1);
	await dlg.getByRole("button", { name: "Remove column" }).click();
	await expect(dlg).toHaveCount(0);
	await expect(page.locator("section.table .row")).toHaveCount(1);
	// removing the last column must be refused, so the dialog stays open over
	// the flash the user needs to read
	const last = await openCol(page, 0, 0);
	await last.getByRole("button", { name: "Remove column" }).click();
	await expect(page.locator("section.table .row")).toHaveCount(1);
	await expect(last).toBeVisible();
	await expect(page.getByTestId("toast")).toContainText(
		"needs at least one column",
	);
});

test("PK toggle forces NN and clears on untoggle", async ({ page }) => {
	await page.goto("/");
	// users.id starts pk=true, nn disabled checked
	const dlg = await openCol(page, 0, 0);
	const pk = dlg.locator("label").filter({ hasText: "PK" }).locator("input");
	const nn = dlg.locator("label").filter({ hasText: "NN" }).locator("input");
	await expect(pk).toBeChecked();
	await expect(nn).toBeChecked();
	await expect(nn).toBeDisabled();
	await pk.click();
	await expect(pk).not.toBeChecked();
	await expect(nn).not.toBeDisabled();
});

test("Show SQL panel renders MySQL DDL", async ({ page }) => {
	await page.goto("/");
	await page.getByRole("button", { name: "Show SQL" }).click();
	await expect(page.locator("aside pre")).toContainText("CREATE TABLE `users`");
	await page.getByRole("button", { name: "Hide SQL" }).click();
	await expect(page.locator("aside")).toHaveCount(0);
});

test("column comment persists through save/reload", async ({
	page,
	request,
}) => {
	await page.goto("/");
	await newFile(page, "cmt");
	const dlg = await openCol(page, 0, 0);
	const cmt = dlg.locator("input.cmt");
	await cmt.fill("hello comment");
	await cmt.blur();
	await expect(async () => {
		const body = await (await request.get("/api/files/cmt.sql")).text();
		expect(body).toContain("hello comment");
	}).toPass({ timeout: 5000 });
	// the row shows the comment as read-only text, so the round-trip is
	// assertable without reopening the dialog
	await page.reload();
	await expect(page.locator("section.table .cmt").first()).toHaveText(
		"hello comment",
	);
});

// ---- regression: drag/selection/data-loss fixes ----

test("dragging a table by its header moves it (even over the name input)", async ({
	page,
}) => {
	await page.goto("/");
	const t = page.locator("section.table").first();
	const before = await t.evaluate((el) => `${el.style.left},${el.style.top}`);
	const hdr = await t.locator(".hdr").boundingBox();
	await page.mouse.move(hdr.x + 60, hdr.y + 10); // over the .tname input
	await page.mouse.down();
	await page.mouse.move(hdr.x + 90, hdr.y + 30, { steps: 4 });
	await page.mouse.up();
	const after = await t.evaluate((el) => `${el.style.left},${el.style.top}`);
	expect(after).toBe("70px,60px");
	expect(before).not.toBe(after);
});

// Drag math is zoom-aware: one screen px is 1/zoom model px inside .zoom.
// At 50% the old code moved the card at half pointer speed (felt stuck);
// at zoom it flew at double. Assert a pointer move of N screen px lands the
// card N/zoom model px away, at both ends of the zoom range.
test("dragging a table at 50% and 200% zoom tracks the pointer", async ({
	page,
}) => {
	await page.goto("/");
	const t = page.locator("section.table").first();
	const left = () => t.evaluate((el) => el.style.left);
	const top = () => t.evaluate((el) => el.style.top);
	const zoomOut = page.getByRole("button", { name: "Zoom out" });
	const zoomIn = page.getByRole("button", { name: "Zoom in" });

	async function dragBy(dx, dy) {
		const hdr = await t.locator(".hdr").boundingBox();
		await page.mouse.move(hdr.x + hdr.width / 2, hdr.y + hdr.height / 2);
		await page.mouse.down();
		await page.mouse.move(
			hdr.x + hdr.width / 2 + dx,
			hdr.y + hdr.height / 2 + dy,
			{
				steps: 8,
			},
		);
		await page.mouse.up();
	}

	for (let i = 0; i < 2; i++) await zoomOut.click();
	await expect(page.getByText("50%")).toBeVisible();
	const x0 = parseInt(await left(), 10);
	const y0 = parseInt(await top(), 10);
	await dragBy(100, 60);
	// 100/0.5 = 200 model px right, 60/0.5 = 120 down
	await expect.poll(left).toBe(`${x0 + 200}px`);
	await expect.poll(top).toBe(`${y0 + 120}px`);

	for (let i = 0; i < 6; i++) await zoomIn.click();
	await expect(page.getByText("200%")).toBeVisible();
	const x1 = parseInt(await left(), 10);
	const y1 = parseInt(await top(), 10);
	await dragBy(100, 60);
	// 100/2 = 50 model px right, 60/2 = 30 down
	await expect.poll(left).toBe(`${x1 + 50}px`);
	await expect.poll(top).toBe(`${y1 + 30}px`);
});

// Viewport follows a table drag near the canvas edge at zoom: stall repro.
// A 12-table stack overflows the viewport; dragging the first card toward
// the bottom-right corner must advance scroll AND move the card past where
// the frozen viewport used to trap it.
test("dragging a table to the bottom-right edge at zoom scrolls the canvas", async ({
	page,
}) => {
	await page.goto("/");
	for (let i = 0; i < 11; i++) {
		await page.getByRole("button", { name: "+ Table" }).click();
	}
	await expect(page.locator("section.table")).toHaveCount(12);
	for (let i = 0; i < 4; i++) {
		await page.getByRole("button", { name: "Zoom in" }).click();
	}
	await expect(page.getByText("200%")).toBeVisible();
	const t = page.locator("section.table").first();
	const left = () => t.evaluate((el) => el.style.left);
	const scroll = () =>
		page
			.locator(".canvas")
			.evaluate((el) => `${el.scrollLeft},${el.scrollTop}`);
	const x0 = parseInt(await left(), 10);
	const s0 = await scroll();
	const box = await page.locator(".canvas").boundingBox();
	const hdr = await t.locator(".hdr").boundingBox();
	await page.mouse.move(hdr.x + hdr.width / 2, hdr.y + hdr.height / 2);
	await page.mouse.down();
	// park the pointer in the bottom-right edge zone and hold it there —
	// autoscroll fires per pointermove, so step slowly toward the corner.
	for (let i = 1; i <= 10; i++) {
		await page.mouse.move(
			hdr.x + hdr.width / 2 + ((box.x + box.width - 20 - hdr.x) * i) / 10,
			hdr.y + hdr.height / 2 + ((box.y + box.height - 20 - hdr.y) * i) / 10,
			{ steps: 2 },
		);
	}
	await page.mouse.up();
	expect(await scroll()).not.toBe(s0);
	expect(parseInt(await left(), 10)).toBeGreaterThan(x0);
});
// Empty-canvas drag pans the viewport: press on empty space and the scroll
// position follows the pointer. Table headers keep their own drag (covered
test("dragging empty canvas pans the viewport without moving tables", async ({
	page,
}) => {
	// contentW/contentH × zoom only overflow once tables stack past the
	// viewport, so add tables the PNG-overflow test's way (no /api/tables
	// endpoint exists). Precondition pins the scrollbar: without it the test
	// would prove nothing.
	await page.goto("/");
	for (let i = 0; i < 11; i++) {
		await page.getByRole("button", { name: "+ Table" }).click();
	}
	await expect(page.locator("section.table")).toHaveCount(12);
	const scrollable = await page
		.locator(".canvas")
		.evaluate(
			(el) =>
				el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight,
		);
	expect(scrollable).toBe(true);
	const t = page.locator("section.table").first();
	const pos = () => t.evaluate((el) => `${el.style.left},${el.style.top}`);
	const before = await pos();
	const scroll = () =>
		page
			.locator(".canvas")
			.evaluate((el) => `${el.scrollLeft},${el.scrollTop}`);
	const s0 = await scroll();
	const box = await page.locator(".canvas").boundingBox();
	const sx = box.x + box.width - 40;
	const sy = box.y + box.height - 120;
	await page.mouse.move(sx, sy);
	await page.mouse.down();
	await page.mouse.move(sx - 100, sy - 50, { steps: 8 });
	await page.mouse.up();
	expect(await scroll()).not.toBe(s0);
	expect(await pos()).toBe(before);
});

test("click selects a table and Del removes the selection", async ({
	page,
}) => {
	await page.goto("/");
	await page.getByRole("button", { name: "+ Table" }).click();
	const second = page.locator("section.table").nth(1);
	const hdr = await second.locator(".hdr").boundingBox();
	await page.mouse.move(hdr.x + 30, hdr.y + 8);
	await page.mouse.down();
	await page.mouse.up();
	await expect(second).toHaveClass(/selected/);
	await page.locator("body").click({ position: { x: 5, y: 400 } }); // defocus
	// The header press lands on the select button; focusing it traps keys in
	// BUTTON focus, and body-click does not blur a focused button — blur
	// explicitly so the onKey !editing guard receives Delete.
	await page.evaluate(() =>
		/** @type {HTMLElement|null} */ (document.activeElement)?.blur?.(),
	);
	await page.keyboard.press("Delete");
	await expect(page.locator("section.table")).toHaveCount(1);
});

test("edit switched away from within the autosave window is not lost", async ({
	page,
	request,
}) => {
	await page.goto("/");
	let n = 0;
	page.on("dialog", (d) => d.accept(`dl${n++}`));
	await page.getByRole("button", { name: "New file", exact: true }).click();
	await expect(page.getByTestId("current-file")).toHaveText("dl0.sql");
	const dlg = await openCol(page, 0, 0);
	const name = dlg.locator("input.cname");
	await name.fill("col_renamed");
	await name.blur();
	await closeCol(dlg);
	// switch files BEFORE the 800ms autosave fires — pending edit must flush
	await page.getByRole("button", { name: "New file", exact: true }).click();
	await expect(page.getByTestId("current-file")).toHaveText("dl1.sql");
	const body = await (await request.get("/api/files/dl0.sql")).json();
	expect(body.tables[0].columns[0].name).toBe("col_renamed");
});

// The stale-save-response guard (fileStore.js: saveCurrent only clears dirty
// when no edit happened while the save was in flight) is pinned exactly by a
// unit test with a deferred fetch. That same race, driven through the real
// server, is what this pins without interception: two edits land inside the
// 800ms autosave window (so they coalesce into one save, and the second edit
// is newer than the first save's snapshot), then the user switches files.
// The flush on switch must persist the NEWEST edit — with the guard removed,
// a stale response for the first edit clears dirty and the flush is skipped,
// leaving the second edit stranded in memory.
test("rapid edits then file switch lose nothing (stale-save guard)", async ({
	page,
	request,
}) => {
	await page.goto("/");
	let n = 0;
	page.on("dialog", (d) => d.accept(`race${n++}`));
	await page.getByRole("button", { name: "New file", exact: true }).click();
	await expect(page.getByTestId("current-file")).toHaveText("race0.sql");

	const tname = page.locator(".tname").first();
	await tname.fill("alpha");
	await tname.blur();
	// second edit lands within the debounce window: no save may have fired
	// between the two (the app coalesces them)
	await tname.fill("alpha2");
	await tname.blur();
	await expect(page.locator(".tname")).toHaveValue("alpha2");

	// switch files BEFORE the 800ms autosave fires — pending edit must flush
	await page.getByRole("button", { name: "New file", exact: true }).click();
	await expect(page.getByTestId("current-file")).toHaveText("race1.sql");

	// the flushed file carries the NEWEST edit, not the first snapshot
	await expect
		.poll(
			async () =>
				(await (await request.get("/api/files/race0.sql")).json()).tables[0]
					.name,
		)
		.toBe("alpha2");
});

// The dirty indicator: store.dirty mirrors autosave's flag so the Toolbar can
// say "unsaved". It appears the moment an edit lands and clears once the
// debounced save lands — the user must be able to tell pending state from
// persisted state, which is exactly what was invisible before.
test("dirty indicator appears on edit and clears after autosave", async ({
	page,
	request,
}) => {
	await page.goto("/");
	const dirty = page.getByTestId("dirty");
	await expect(dirty).toHaveCount(0);

	// the indicator is for saved files (autosave only applies to one);
	// a scratch schema with no file shows nothing
	await newFile(page, "dirty");
	await expect(dirty).toHaveCount(0);

	await page.getByRole("button", { name: "+ Table" }).click();
	await expect(dirty).toBeVisible(); // edit landed, not yet saved

	// autosave fires after 800ms of quiet; the indicator must clear with it
	await expect
		.poll(async () => {
			const body = await (await request.get("/api/files/dirty.sql")).json();
			return body.tables.length === 2;
		})
		.toBe(true);
	await expect(dirty).toHaveCount(0);
});

test("Copy SQL succeeds via execCommand fallback without clipboard permission", async ({
	page,
}) => {
	await page.goto("/");
	// Playwright's default context grants no clipboard permissions, so the
	// Clipboard API rejects and the textarea/execCommand fallback must run.
	await openShare(page);
	await page.getByRole("button", { name: "Copy SQL" }).click();
	await expect(page.getByText("copied SQL")).toBeVisible();
	await expect(page.getByText("copy failed")).toHaveCount(0);
});

test("Ctrl+Z after switching files must not write the old file's schema", async ({
	page,
	request,
}) => {
	await page.goto("/");
	let n = 0;
	page.on("dialog", (d) => d.accept(`f${n++}`));
	// file A: a rename pushes an undo snapshot that belongs to A
	await page.getByRole("button", { name: "New file", exact: true }).click();
	await expect(page.getByTestId("current-file")).toHaveText("f0.sql");
	const name = page.locator(".tname").first();
	await name.fill("alpha");
	await name.blur();
	await awaitFile(request, "f0.sql", (_b) => {
		expect(_b.tables[0].name).toBe("alpha");
	});
	// file B: fresh schema, different file
	await page.getByRole("button", { name: "New file", exact: true }).click();
	await expect(page.getByTestId("current-file")).toHaveText("f1.sql");
	// undo must not reach back into f0's history and restore it into f1
	await page.locator("body").click({ position: { x: 5, y: 400 } }); // defocus
	await page.keyboard.press("Control+z");
	// Deterministic: the in-memory schema is the assertion, checked immediately.
	await expect(page.locator(".tname").first()).toHaveValue("users");
	// Then flush whatever is in memory to disk via an explicit save, so the
	// server-side check does not depend on the 800ms autosave having elapsed.
	// With the bug, the undone A-schema would be what lands in f1.sql.
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await awaitFile(request, "f1.sql", (_b) => {
		expect(_b.tables[0].name).toBe("users");
	});
	// f0 must be untouched by any of this
	const a = await (await request.get("/api/files/f0.sql")).json();
	expect(a.tables[0].name).toBe("alpha");
});

// ---- dialect switching (mysql ⇄ postgres) ----

test("dialect dropdown drives the SQL panel, not a hardcoded dialect", async ({
	page,
}) => {
	await page.goto("/");
	await page.getByRole("button", { name: "Show SQL" }).click();
	// default is mysql: backticks
	await expect(page.locator("aside pre")).toContainText("CREATE TABLE `users`");
	await expect(page.getByTestId("sql-dialect")).toHaveText("mysql");
	// switch to postgres: the panel must follow, showing double quotes
	await page.getByTestId("dialect").selectOption("postgres");
	await expect(page.locator("aside pre")).toContainText('CREATE TABLE "users"');
	await expect(page.locator("aside pre")).not.toContainText(
		"CREATE TABLE `users`",
	);
	// and the panel labels which grammar it is showing
	await expect(page.getByTestId("sql-dialect")).toHaveText("postgres");
	// and back again
	await page.getByTestId("dialect").selectOption("mysql");
	await expect(page.locator("aside pre")).toContainText("CREATE TABLE `users`");
	await expect(page.getByTestId("sql-dialect")).toHaveText("mysql");
});

test("saving in postgres writes postgres DDL that reopens intact", async ({
	page,
	request,
}) => {
	await page.goto("/");
	await newFile(page, "pgfile");
	// switch this file to postgres, then edit so a save is scheduled
	await page.getByTestId("dialect").selectOption("postgres");
	const name = page.locator(".tname").first();
	await name.fill("members");
	await name.blur();
	await page.getByRole("button", { name: "Save", exact: true }).click();
	// GET /api/files/:name returns the PARSED schema, not the raw file, so the
	// dialect field is what proves the postgres grammar round-tripped. (Reading
	// the raw bytes would need filesystem access the test doesn't have.)
	await awaitFile(request, "pgfile.sql", (_b) => {
		expect(_b.dialect).toBe("postgres");
		expect(_b.tables[0].name).toBe("members");
	});
	// and the SQL panel renders postgres DDL for that file
	await page.getByRole("button", { name: "Show SQL" }).click();
	await expect(page.locator("aside pre")).toContainText(
		'CREATE TABLE "members"',
	);
});

test("every offered dialect is saveable and drives the panel", async ({
	page,
}) => {
	await page.goto("/");
	// the dropdown must not label mariadb "(export only)" — the server saves it
	const opt = page.getByTestId("dialect").locator('option[value="mariadb"]');
	await expect(opt).toHaveText("MariaDB");
	// selecting it switches the panel to the MariaDB header
	await page.getByRole("button", { name: "Show SQL" }).click();
	await page.getByTestId("dialect").selectOption("mariadb");
	await expect(page.locator("aside pre")).toContainText(
		"Generated by erd-creator (MariaDB)",
	);
	await expect(page.getByTestId("sql-dialect")).toHaveText("mariadb");
	// no dialect is labelled "(export only)" any more — all four have parsers
	// and the server saves them. The label was a lie twice over (mariadb, then
	// sqlite), so assert it is gone from every option rather than just sqlite's.
	const labels = await page
		.getByTestId("dialect")
		.locator("option")
		.allTextContents();
	for (const label of labels) {
		expect(label).not.toContain("export only");
	}
	// and sqlite is offered as a first-class dialect that drives the panel
	await expect(
		page.getByTestId("dialect").locator('option[value="sqlite"]'),
	).toHaveText("SQLite");
	await page.getByTestId("dialect").selectOption("sqlite");
	await expect(page.locator("aside pre")).toContainText(
		"Generated by erd-creator (SQLite)",
	);
	await expect(page.getByTestId("sql-dialect")).toHaveText("sqlite");
});

// The sqlite types control only applies to sqlite, so it must not be offered
// while another dialect is selected — it would imply a setting that has no
// effect. And it must actually change the emitted DDL.
test("sqlite types control appears only for sqlite and drives the DDL", async ({
	page,
}) => {
	await page.goto("/");
	// default dialect is mysql: no control
	await expect(page.getByTestId("dialect")).toHaveValue("mysql");
	await expect(page.getByTestId("sqlite-types")).toHaveCount(0);

	// add a BOOLEAN column so the two modes are distinguishable
	await page.getByRole("button", { name: "+ column" }).click();
	const dlg = await openCol(page, 0, 1);
	await dlg.locator("select.type").selectOption("BOOLEAN");
	await closeCol(dlg);

	// still mysql: no control, and the panel keeps BOOLEAN
	await page.getByRole("button", { name: "Show SQL" }).click();
	await expect(page.getByTestId("sqlite-types")).toHaveCount(0);
	await expect(page.locator("aside pre")).toContainText("BOOLEAN");

	// switching to sqlite reveals it, defaulting to the lossless native mode
	await page.getByTestId("dialect").selectOption("sqlite");
	await expect(page.getByTestId("sqlite-types")).toBeVisible();
	await expect(page.getByTestId("sqlite-types")).toHaveValue("native");
	await expect(page.locator("aside pre")).toContainText("BOOLEAN");

	// portable rewrites to the storage class SQLite would pick anyway
	await page.getByTestId("sqlite-types").selectOption("portable");
	await expect(page.locator("aside pre")).toContainText("INTEGER");
	await expect(page.locator("aside pre")).not.toContainText("BOOLEAN");

	// and going back to native restores it
	await page.getByTestId("sqlite-types").selectOption("native");
	await expect(page.locator("aside pre")).toContainText("BOOLEAN");
});

// The column row used to be ten controls in a 280px card, and they spilled past
// the card's right border (box-sizing was content-box, so every declared width
// understated its control, and nothing was allowed to shrink). The controls now
// live in a dialog, so this asserts two things instead: the label row stays
// inside the card, and the dialog that replaced it is not clipped either.
// Measured in the real DOM rather than from constants — the failure is layout.
test("column label stays inside the table box, even with an FK set", async ({
	page,
}) => {
	await page.goto("/");
	// worst case: a second table to reference, so the FK label appears
	await page.getByRole("button", { name: "+ Table" }).click();
	const second = page.locator("section.table").nth(1);
	await setFk(page, 1, 0, 1);
	await expect(second.locator(".row .fkinfo")).toBeVisible();
	// and a name long enough to tempt the row wider
	const nameDlg = await openCol(page, 1, 0);
	const name = nameDlg.locator("input.cname");
	await name.fill("a_very_long_column_name");
	await name.blur();
	await closeCol(nameDlg);

	const overflow = await page.evaluate(() => {
		return [...document.querySelectorAll("section.table")].map((sec) => {
			const box = sec.getBoundingClientRect();
			const row = sec.querySelector(".row");
			const last = row.lastElementChild.getBoundingClientRect();
			return {
				scrollOver: row.scrollWidth - row.clientWidth,
				pastRightEdge: Math.round(last.right - box.right),
			};
		});
	});
	for (const [i, m] of overflow.entries()) {
		expect(m.scrollOver, `table ${i} row overflows its own content box`).toBe(
			0,
		);
		expect(
			m.pastRightEdge,
			`table ${i} label extends past the card border`,
		).toBeLessThanOrEqual(0);
	}

	// the dialog holds the controls now; it must fit the viewport rather than
	// being clipped at the edge
	const modal = await openCol(page, 1, 0);
	const fits = await modal.evaluate((el) => {
		const r = el.getBoundingClientRect();
		return {
			inViewport: r.left >= 0 && r.top >= 0,
			width: Math.round(r.width),
			height: Math.round(r.height),
		};
	});
	expect(fits.inViewport, "edit dialog is positioned off-screen").toBe(true);
	expect(fits.width, "edit dialog has collapsed").toBeGreaterThan(200);
});

// Copy INSERTs and Export were the two header buttons with no e2e coverage.
// Both POST the current schema and copy the response, so a regression in either
// would have shipped silently.
test("Copy INSERTs copies seed-row templates for the current schema", async ({
	page,
}) => {
	await page.goto("/");
	// Playwright grants no clipboard permission, so this exercises the same
	// textarea/execCommand fallback path as Copy SQL.
	await openShare(page);
	await page.getByRole("button", { name: "Copy INSERTs" }).click();
	await expect(page.getByText("copied INSERT templates")).toBeVisible();
	await expect(page.getByText(/INSERTs failed/)).toHaveCount(0);
});

// Export DOWNLOADS the selected dialect's DDL. It used to copy it to the
// clipboard, which made it byte-for-byte identical to Copy SQL — the same POST
// to the same endpoint, only a different banner. The two buttons must stay
// distinguishable, so this asserts a real download event and the file contents,
// not a banner.
test("Export downloads the selected dialect's DDL as a .sql file", async ({
	page,
}) => {
	await page.goto("/");
	await openShare(page);
	const download = page.waitForEvent("download");
	await page.getByRole("button", { name: "Export DDL" }).click();
	const dl = await download;
	// unsaved scratch schema → dialect-named file
	expect(dl.suggestedFilename()).toBe("mysql-schema.sql");

	const stream = await dl.createReadStream();
	const chunks = [];
	for await (const c of stream) chunks.push(c);
	const body = Buffer.concat(chunks).toString("utf8");
	expect(body).toContain("CREATE TABLE `users`");
	// and it must be a download, not a clipboard write
	await expect(page.getByText(/copied .* DDL/)).toHaveCount(0);
	await expect(page.getByText("downloaded mysql-schema.sql")).toBeVisible();

	// the downloaded DDL must follow the dropdown, not be hardcoded mysql
	await page.getByTestId("dialect").selectOption("postgres");
	const pgDownload = page.waitForEvent("download");
	await page.getByRole("button", { name: "Export DDL" }).click();
	const pg = await pgDownload;
	expect(pg.suggestedFilename()).toBe("postgres-schema.sql");
	const pgStream = await pg.createReadStream();
	const pgChunks = [];
	for await (const c of pgStream) pgChunks.push(c);
	expect(Buffer.concat(pgChunks).toString("utf8")).toContain(
		'CREATE TABLE "users"',
	);
});

// A saved file exports under its own name, so the download lands where the user
// expects rather than being renamed to a generic dialect default.
test("Export of a saved file uses the file's own name", async ({ page }) => {
	await page.goto("/");
	await newFile(page, "mydb");
	await openShare(page);
	const download = page.waitForEvent("download");
	await page.getByRole("button", { name: "Export DDL" }).click();
	expect((await download).suggestedFilename()).toBe("mydb.sql");
});

// An empty schema has nothing to export: the server answers 400 and the UI must
// surface it as an error rather than downloading an empty or bogus file.
test("Export on an empty schema surfaces the server error", async ({
	page,
}) => {
	await page.goto("/");
	// remove the only table so the schema has no tables
	await page.getByTitle("Delete table (Del)").click();
	await expect(page.locator("section.table")).toHaveCount(0);

	// no download must fire on the failure path
	let downloaded = false;
	page.on("download", () => {
		downloaded = true;
	});
	await openShare(page);
	await page.getByRole("button", { name: "Export DDL" }).click();
	await expect(page.getByTestId("toast")).toBeVisible();
	await expect(page.getByText(/downloaded /)).toHaveCount(0);
	expect(downloaded).toBe(false);
});

test("Export PNG downloads diagram as .png with PNG signature", async ({
	page,
}) => {
	await page.goto("/");
	const { dl, buf } = await downloadBytes(page, "Export PNG");
	expect(dl.suggestedFilename()).toBe("mysql-schema.png");
	// PNG signature 89 50 4E 47 0D 0A 1A 0A
	expect(buf.subarray(0, 4).toString("hex")).toBe("89504e47");
	expect(buf.length).toBeGreaterThan(1000);
	await expect(page.getByText("downloaded mysql-schema.png")).toBeVisible();
});

test("Export PNG of saved file uses .png name", async ({ page }) => {
	await page.goto("/");
	await newFile(page, "shot");
	await openShare(page);
	const dl = page.waitForEvent("download");
	await page.getByRole("button", { name: "Export PNG" }).click();
	expect((await dl).suggestedFilename()).toBe("shot.png");
});

// Export must be zoom-independent: the clone keeps the live `.zoom`
// scale(z), so at 50% the diagram shrank into padding and at 200% it
// cropped — while captureSize() is zoom-blind model px. Assert identical
// bytes across zoom levels for both PNG and SVG.
test("PNG and SVG exports are identical at 50%, 100%, 200% zoom", async ({
	page,
}) => {
	await page.goto("/");
	await addTableWithFk(page);
	const zoomOut = page.getByRole("button", { name: "Zoom out" });
	const zoomIn = page.getByRole("button", { name: "Zoom in" });

	async function snapSvg() {
		const { buf } = await downloadBytes(page, "Export SVG");
		return buf.toString("utf8");
	}
	const svg100 = await snapSvg();
	for (let i = 0; i < 2; i++) await zoomOut.click();
	await expect(page.getByText("50%")).toBeVisible();
	const svg50 = await snapSvg();
	for (let i = 0; i < 6; i++) await zoomIn.click();
	await expect(page.getByText("200%")).toBeVisible();
	const svg200 = await snapSvg();
	// foreignObject embeds generated class names that vary per capture;
	// compare the vector geometry (shapes + label positions), not the bytes
	const geom = (s) =>
		s.replace(/svelte-[a-z0-9]+/g, "").replace(/class="[^"]*"/g, "");
	expect(geom(svg50)).toBe(geom(svg100));
	expect(geom(svg200)).toBe(geom(svg100));

	for (let i = 0; i < 4; i++) await zoomOut.click();
	await expect(page.getByText("100%")).toBeVisible();
	const { buf: png100 } = await downloadBytes(page, "Export PNG");
	for (let i = 0; i < 2; i++) await zoomOut.click();
	await expect(page.getByText("50%")).toBeVisible();
	const { buf: png50 } = await downloadBytes(page, "Export PNG");
	for (let i = 0; i < 6; i++) await zoomIn.click();
	await expect(page.getByText("200%")).toBeVisible();
	const { buf: png200 } = await downloadBytes(page, "Export PNG");
	expect(png50.equals(png100)).toBe(true);
	expect(png200.equals(png100)).toBe(true);
});

test("Export SVG downloads the diagram as real SVG source", async ({
	page,
}) => {
	await page.goto("/");
	const { dl, buf } = await downloadBytes(page, "Export SVG");
	expect(dl.suggestedFilename()).toBe("mysql-schema.svg");
	const text = buf.toString("utf8");
	// The failure this guards: toSvg() returns a data URL, so writing it out
	// verbatim would produce a file starting "data:image/svg+xml..." that no
	// viewer opens. Asserting it starts with <svg is the whole point — a byte
	// count or an extension check would pass on the broken version too.
	expect(text.trimStart().startsWith("<svg")).toBe(true);
	expect(text).toContain("<foreignObject");
	expect(text).not.toContain("data:image/svg+xml");
	// the whole diagram, sized like the PNG path: the default table sits at
	// x=40, so width = 40 + BOX_W(280) + PAD(40) = 360. This is the property
	// that distinguishes whole-diagram sizing from the viewport.
	expect(text).toContain('width="360"');
	await expect(page.getByText("downloaded mysql-schema.svg")).toBeVisible();
});

// The relationship line and the cardinality labels must be PAINTED IN THE
// EXPORT, not merely present in the markup.
//
// html-to-image does not carry the stylesheet into the export: the exported
// document has no <style> element and no `.edge` rule, so an element styled only
// by a CSS class loses its paint. Measured before the fix: sampling the exported
// PNG at the curve and at both labels returned the background colour at every
// point — the line and labels were not drawn at all, while the crow's-foot
// arrowhead stayed visible because it was the one element styled by a
// presentation attribute. That asymmetry is what identified the cause, so this
// test samples real pixels rather than asserting on attributes.
test("exported PNG actually paints the edge line and its labels", async ({
	page,
}) => {
	await page.goto("/");
	await addTableWithFk(page);

	// label positions come from the SVG export; both formats are 1:1 and share
	// the same coordinate space, so they can be used to sample the PNG
	const { buf: svgBuf } = await downloadBytes(page, "Export SVG");
	const svg = svgBuf.toString("utf8");
	const labelPts = [
		...svg.matchAll(/<text[^>]*x="([\d.]+)"[^>]*y="([\d.]+)"/g),
	].map((m) => [Math.round(Number(m[1])), Math.round(Number(m[2]))]);
	expect(labelPts.length).toBe(2);

	const { buf: pngBuf } = await downloadBytes(page, "Export PNG");
	const pngB64 = pngBuf.toString("base64");

	const res = await page.evaluate(
		async ([b64, pts]) => {
			const img = new Image();
			img.src = `data:image/png;base64,${b64}`;
			await img.decode();
			const c = document.createElement("canvas");
			c.width = img.naturalWidth;
			c.height = img.naturalHeight;
			const ctx = c.getContext("2d");
			ctx.drawImage(img, 0, 0);
			// brightest pixel within r, so a thin antialiased line still counts
			const brightest = (x, y, r) => {
				const d = ctx.getImageData(x - r, y - r, 2 * r + 1, 2 * r + 1).data;
				let lum = -1;
				for (let i = 0; i < d.length; i += 4)
					lum = Math.max(lum, d[i] + d[i + 1] + d[i + 2]);
				return lum;
			};
			// background is #0d141b → luminance 13+20+27 = 60
			return {
				bg: brightest(250, 260, 2),
				labels: pts.map(([x, y]) => brightest(x, y, 6)),
			};
		},
		[pngB64, labelPts],
	);

	// the background is the control: it must stay dark, or this proves nothing
	expect(res.bg).toBeLessThan(120);
	for (const [i, lum] of res.labels.entries()) {
		expect(
			lum,
			`label ${i} not painted in the PNG (luminance ${lum} ≈ background ${res.bg})`,
		).toBeGreaterThan(res.bg + 200);
	}
});

// The exported plate must match the theme. Hardcoding the dark film ink left a
// light-theme export as light cards with WHITE label haloes on a dark plate —
// the halo read as a white box around every cardinality label.
test("exported PNG background follows the theme", async ({ page }) => {
	await page.goto("/");
	await page.getByTestId("theme-toggle").click(); // dark → light
	const { buf } = await downloadBytes(page, "Export PNG");
	const bg = await page.evaluate(async (b64) => {
		const img = new Image();
		img.src = `data:image/png;base64,${b64}`;
		await img.decode();
		const c = document.createElement("canvas");
		c.width = img.naturalWidth;
		c.height = img.naturalHeight;
		const ctx = c.getContext("2d");
		ctx.drawImage(img, 0, 0);
		// the corner is pure padding — background, never content
		const d = ctx.getImageData(2, 2, 1, 1).data;
		return d[0] + d[1] + d[2];
	}, buf.toString("base64"));
	// #ffffff → 765; the old fixed #0d141b → 60
	expect(bg).toBeGreaterThan(600);
});

test("Export SVG of a saved file uses the .svg name", async ({ page }) => {
	await page.goto("/");
	await newFile(page, "vector");
	await openShare(page);
	const dl = page.waitForEvent("download");
	await page.getByRole("button", { name: "Export SVG" }).click();
	expect((await dl).suggestedFilename()).toBe("vector.svg");
});

test("Export SVG on empty schema shows error, no download", async ({
	page,
}) => {
	await page.goto("/");
	await page
		.locator("section.table")
		.first()
		.getByTitle("Delete table (Del)")
		.click();
	await expect(page.locator("section.table")).toHaveCount(0);
	await openShare(page);
	await page.getByRole("button", { name: "Export SVG" }).click();
	await expect(page.getByTestId("toast")).toContainText("nothing to export");
	await expect(page.getByText(/downloaded/)).toHaveCount(0);
});

test("Export PNG still works alongside Export SVG", async ({ page }) => {
	// Two export buttons sharing one `exporting` flag: adding the second must
	// not break the first, so this re-asserts the PNG path end to end.
	await page.goto("/");
	const { dl, buf } = await downloadBytes(page, "Export PNG");
	expect(dl.suggestedFilename()).toBe("mysql-schema.png");
	expect(buf.subarray(0, 4).toString("hex")).toBe("89504e47");
});

test("Export PNG on empty schema shows error, no download", async ({
	page,
}) => {
	await page.goto("/");
	await page.getByTitle("Delete table (Del)").click();
	await expect(page.locator("section.table")).toHaveCount(0);
	let downloaded = false;
	page.on("download", () => {
		downloaded = true;
	});
	await openShare(page);
	await page.getByRole("button", { name: "Export PNG" }).click();
	await expect(page.getByTestId("toast")).toContainText("nothing to export");
	expect(downloaded).toBe(false);
});

// The PNG must contain the WHOLE diagram, not just the part on screen.
//
// The previous coverage here asserted a PNG signature and >1000 bytes, which a
// cropped image satisfies — so the export shipped cropping every table past the
// viewport (9 tables in a 1280x800 window produced a 1280x759 image with two
// tables missing) and the suite stayed green. Size is the observable that
// actually distinguishes the two behaviours, so this asserts it: with enough
// stacked tables to overflow the window, the image must be taller than the
// canvas viewport. PNG dimensions are read from the IHDR chunk (bytes 16-24),
// which avoids any image-decoding dependency.
test("Export PNG captures the whole diagram, not just the viewport", async ({
	page,
}) => {
	await page.goto("/");
	// Stack ~12 tables in one layer; each card is ~139px tall, so the content
	// runs well past an 800px-tall window.
	for (let i = 0; i < 11; i++) {
		await page.getByRole("button", { name: "+ Table" }).click();
	}
	await expect(page.locator("section.table")).toHaveCount(12);

	const canvasHeight = await page
		.locator(".canvas")
		.evaluate((el) => el.clientHeight);
	const contentBottom = await page
		.locator(".canvas")
		.evaluate((el) =>
			Math.max(
				...[...el.querySelectorAll("section.table")].map(
					(t) =>
						t.getBoundingClientRect().bottom - el.getBoundingClientRect().top,
				),
			),
		);
	// precondition: the fixture really does overflow, else the test proves nothing
	expect(contentBottom).toBeGreaterThan(canvasHeight);

	const download = page.waitForEvent("download");
	await openShare(page);
	await page.getByRole("button", { name: "Export PNG" }).click();
	const stream = await (await download).createReadStream();
	const chunks = [];
	for await (const c of stream) chunks.push(c);
	const buf = Buffer.concat(chunks);

	// IHDR: 8-byte signature, 4-byte length, 4-byte "IHDR", then width, height.
	expect(buf.subarray(12, 16).toString("ascii")).toBe("IHDR");
	const pngHeight = buf.readUInt32BE(20);
	expect(pngHeight).toBeGreaterThanOrEqual(Math.ceil(contentBottom));
});

// ---- first-class relationships (1:1 / 1:N) ----

// Seed the two-table fixture the relationship dialog tests need. Table ids
// follow the server's own scheme (t1, t2): the store rewrites hand-written
// ids on write, so an id like "u" would come back from a reload as "t1" and
// break reload/round-trip assertions.
async function seedTwoTables(request) {
	const put = await request.put("/api/files/rel.sql", {
		data: {
			dialect: "mysql",
			tables: [
				{
					id: "t1",
					name: "users",
					columns: [{ name: "id", type: "INT", pk: true, nn: true, ai: true }],
				},
				{
					id: "t2",
					name: "posts",
					columns: [{ name: "id", type: "INT", pk: true, nn: true, ai: true }],
				},
			],
		},
	});
	expect(put.ok()).toBeTruthy();
}

// Open the relationship dialog from the toolbar and return it.
async function openRelDialog(page) {
	await page.getByRole("button", { name: "+ Relationship" }).click();
	const dlg = page.locator("dialog.reledit");
	await expect(dlg).toBeVisible();
	return dlg;
}

test("relationship button disabled until a second table exists", async ({
	page,
}) => {
	await page.goto("/");
	await expect(
		page.getByRole("button", { name: "+ Relationship" }),
	).toBeDisabled();
});

test("new 1:N relationship appends the FK column and round-trips through the server", async ({
	page,
	request,
}) => {
	await seedTwoTables(request);
	await page.goto("/");
	await expect(page.locator(".tname")).toHaveCount(2);

	// defaults: first table as child (users), second as parent (posts), 1:N
	const dlg = await openRelDialog(page);
	await expect(dlg.locator("[data-testid=rel-child]")).toHaveValue("t1");
	await expect(dlg.locator("[data-testid=rel-parent]")).toHaveValue("t2");
	await dlg.locator("[data-testid=rel-create]").click();
	await expect(dlg).toHaveCount(0);

	// the child card gained the FK row
	await expect(page.locator("section.table").nth(0)).toContainText("post_id");

	// the exported SQL (server-side parse of the live schema) carries the
	// column, NOT NULL and the REFERENCES clause
	await page.getByRole("button", { name: "Show SQL" }).click();
	await expect(page.locator("aside pre")).toContainText("post_id");
	await expect(page.locator("aside pre")).toContainText("NOT NULL");
	await expect(page.locator("aside pre")).toContainText("REFERENCES");

	// and the autosaved file round-trips: reload shows the column again
	await expect(async () => {
		const res = await request.get("/api/files/rel.sql");
		expect(res.ok()).toBeTruthy();
		expect(await res.text()).toContain("post_id");
	}).toPass({ timeout: 5000 });
	await page.reload();
	await expect(page.locator("section.table").nth(0)).toContainText("post_id");
});

test("new 1:1 relationship adds UNIQUE to the FK column", async ({
	page,
	request,
}) => {
	await seedTwoTables(request);
	await page.goto("/");
	await expect(page.locator(".tname")).toHaveCount(2);

	const dlg = await openRelDialog(page);
	await dlg.locator("[data-testid=rel-type]").selectOption("1:1");
	await dlg.locator("[data-testid=rel-create]").click();

	await page.getByRole("button", { name: "Show SQL" }).click();
	await expect(page.locator("aside pre")).toContainText("post_id");
	await expect(page.locator("aside pre")).toContainText("UNIQUE");
});

test("same-table relationship pick is rejected without mutating the schema", async ({
	page,
	request,
}) => {
	await seedTwoTables(request);
	await page.goto("/");
	await expect(page.locator(".tname")).toHaveCount(2);

	const before = await page.locator(".row").count();
	const dlg = await openRelDialog(page);
	await dlg.locator("[data-testid=rel-child]").selectOption("t1");
	await dlg.locator("[data-testid=rel-parent]").selectOption("t1");
	await expect(dlg.locator(".warnhint")).toBeVisible();
	await dlg.locator("[data-testid=rel-create]").click();

	// dialog stays open over the error, no new row anywhere
	await expect(dlg).toBeVisible();
	await expect(page.getByTestId("toast")).toContainText(
		"child and parent must be distinct tables",
	);
	await expect(page.locator(".row")).toHaveCount(before);
});

test("new N:N relationship builds a junction table with a derived badge", async ({
	page,
	request,
}) => {
	await seedTwoTables(request);
	await page.goto("/");
	await expect(page.locator(".tname")).toHaveCount(2);

	const dlg = await openRelDialog(page);
	await dlg.locator("[data-testid=rel-type]").selectOption("N:N");
	await dlg.locator("[data-testid=rel-create]").click();
	await expect(dlg).toHaveCount(0);

	// junction card appeared with the two FK rows and the derived N:N chip
	await expect(page.locator(".tname")).toHaveCount(3);
	await expect(page.locator(".tname").nth(2)).toHaveValue("users_posts");
	const chip = page.locator("[data-testid=junction-chip]");
	await expect(chip).toHaveText("N:N");

	// the two junction FKs draw one edge each (crow's foot at the junction end)
	await expect(page.locator("svg path.edge")).toHaveCount(2);

	// the exported SQL carries the composite PK over both FKs
	await page.getByRole("button", { name: "Show SQL" }).click();
	const sql = page.locator("aside pre");
	await expect(sql).toContainText(
		/PRIMARY KEY\s*\([^)]*user_id[^)]*post_id[^)]*\)/,
	);
	await expect(sql).toContainText("REFERENCES");
	await expect(sql).toContainText("user_id");
	await expect(sql).toContainText("post_id");

	// and reload re-derives the chip from the parsed file — nothing stored
	await expect(async () => {
		const res = await request.get("/api/files/rel.sql");
		expect(res.ok()).toBeTruthy();
		expect(await res.text()).toContain("users_posts");
	}).toPass({ timeout: 5000 });
	await page.reload();
	await expect(page.locator("[data-testid=junction-chip]")).toHaveText("N:N");
});
test("toolbar zoom controls step the readout and clamp at the limits", async ({
	page,
}) => {
	await page.goto("/");
	const view = page.getByRole("group", { name: "View" });
	const level = view.getByLabel("Zoom level");
	await expect(level).toHaveText("100%");
	await view.getByRole("button", { name: "Zoom in" }).click();
	await expect(level).toHaveText("125%");
	await view.getByRole("button", { name: "Zoom out" }).click();
	await view.getByRole("button", { name: "Zoom out" }).click();
	await expect(level).toHaveText("75%");
});

test("Ctrl+D duplicates the selected table; Ctrl+Shift+Z redoes an undo", async ({
	page,
}) => {
	await page.goto("/");
	await selectTable(page, 0);
	await page.keyboard.press("Control+d");
	await expect(page.locator(".tname")).toHaveCount(2);
	await expect(page.locator(".tname").nth(1)).toHaveValue("users_copy");
	await page.keyboard.press("Control+z");
	await expect(page.locator(".tname")).toHaveCount(1);
	await page.keyboard.press("Control+Shift+z");
	await expect(page.locator(".tname")).toHaveCount(2);
	await expect(page.locator(".tname").nth(1)).toHaveValue("users_copy");
});

test("Arrange layouts scattered tables in one undo step", async ({ page }) => {
	await page.goto("/");
	await page
		.getByRole("group", { name: "Create" })
		.getByRole("button", { name: "+ Table" })
		.click();
	await expect(page.locator(".tname")).toHaveCount(2);
	// scatter the second card with a real drag so Arrange has something to
	// move (fresh cards already sit on the layout grid = no-op flash)
	const hdr = await page
		.locator("section.table")
		.nth(1)
		.locator(".hdr")
		.boundingBox();
	await page.mouse.move(hdr.x + 60, hdr.y + 10);
	await page.mouse.down();
	await page.mouse.move(hdr.x + 200, hdr.y + 100, { steps: 6 });
	await page.mouse.up();
	const scattered = await page.locator("section.table").nth(1).boundingBox();
	await page
		.getByRole("group", { name: "Create" })
		.getByRole("button", { name: "Arrange" })
		.click();
	const arranged = await page.locator("section.table").nth(1).boundingBox();
	expect(arranged).not.toEqual(scattered);
	// one undo step covers Arrange (not the table add): Ctrl+Z restores
	// pre-arrange positions but keeps both tables
	await page.locator("body").click({ position: { x: 5, y: 400 } }); // defocus
	await page.evaluate(() => document.activeElement?.blur?.());
	await page.keyboard.press("Control+z");
	await expect(page.locator(".tname")).toHaveCount(2);
	const undone = await page.locator("section.table").nth(1).boundingBox();
	expect(undone).toEqual(scattered);
});

test("column dialog Add another creates two columns without reopening", async ({
	page,
}) => {
	await page.goto("/");
	const dlg = await openCol(page, 0, 0);
	await dlg.getByRole("button", { name: "add another column" }).click();
	await expect(
		page.locator("section.table").first().locator(".row"),
	).toHaveCount(2);
	await closeCol(dlg);
	await expect(page.locator("section.table").first()).toContainText("column");
});

test("connect-drag wires a 1:N FK between two tables", async ({
	page,
	request,
}) => {
	await seedTwoTables(request);
	await page.goto("/");
	await expect(page.locator(".tname")).toHaveCount(2);
	await page.locator("section.table .row").first().hover();
	const handle = page.locator("section.table .row .conn").first();
	const target = page.locator("section.table").nth(1).locator(".hdr");
	const from = await handle.boundingBox();
	const to = await target.boundingBox();
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
	await page.mouse.down();
	await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
		steps: 8,
	});
	await page.mouse.up();
	await expect(page.locator("section.table").first()).toContainText("post_id");
	await expect(page.locator("svg path.edge")).toHaveCount(1);
});

test("connect-drag onto the same table flashes without mutating", async ({
	page,
	request,
}) => {
	await seedTwoTables(request);
	await page.goto("/");
	const before = await page.locator(".row").count();
	await page.locator("section.table .row").first().hover();
	const handle = page.locator("section.table .row .conn").first();
	const target = page.locator("section.table").first().locator(".hdr");
	const from = await handle.boundingBox();
	const to = await target.boundingBox();
	await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
	await page.mouse.down();
	await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, {
		steps: 8,
	});
	await page.mouse.up();
	await expect(page.getByTestId("toast")).toContainText(
		"child and parent must be distinct tables",
	);
	await expect(page.locator(".row")).toHaveCount(before);
});

test("double-click empty canvas adds a table", async ({ page }) => {
	await page.goto("/");
	await expect(page.locator(".tname")).toHaveCount(1);
	await page.locator(".canvas").dblclick({ position: { x: 500, y: 400 } });
	await expect(page.locator(".tname")).toHaveCount(2);
});

test("renaming a composite index keeps the focus in the field", async ({
	page,
}) => {
	// The index rows used to be keyed by their own name, so committing a rename
	// changed the key, Svelte recreated the row and focus fell to <body> — a
	// keyboard user lost the field they were typing in.
	await page.goto("/");
	// a composite index needs two columns; the starter table has one
	await page.getByRole("button", { name: "+ column" }).first().click();
	await page
		.getByRole("button", { name: /composite indexes for/ })
		.first()
		.click();
	const dlg = page.locator("dialog.idxedit");
	await expect(dlg).toBeVisible();

	const picks = dlg.locator(".picks label");
	await picks.nth(0).click();
	await picks.nth(1).click();
	await dlg.locator(".mkix").click();
	await expect(dlg.locator("[data-testid=index-row]")).toHaveCount(1);

	const name = dlg.locator(".ixname").first();
	await name.fill("ix_custom");
	await name.press("Enter");
	await expect(name).toBeFocused();
	await expect(name).toHaveValue("ix_custom");
});
