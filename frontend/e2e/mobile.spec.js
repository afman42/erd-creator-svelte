// Phone-width surface: 375x667 with touch, the width every other spec skips.
//
// The app has breakpoints at 1100/768/320 px (Toolbar, App) and touch-only
// paths (startPan bails on pointerType === "touch" and leaves panning to the
// browser; the toolbar scrolls horizontally). None of that was exercised
// before, so a regression that only breaks at phone width would ship green.
import { expect, test } from "@playwright/test";
import { wipeStore } from "./helpers.js";

test.use({
	viewport: { width: 375, height: 667 },
	hasTouch: true,
	isMobile: true,
});

test.beforeEach(async ({ request }) => {
	await wipeStore(request);
});

test("375px: the page never scrolls sideways", async ({ page }) => {
	await page.goto("/");
	// The canvas scrolls internally by design (cards sit at model x/y), so the
	// property to pin is the PAGE: documentElement must not gain a horizontal
	// scrollbar, or the whole toolbar drifts sideways under the thumb.
	const m = await page.evaluate(() => ({
		scrollW: document.documentElement.scrollWidth,
		clientW: document.documentElement.clientWidth,
	}));
	expect(m.scrollW).toBeLessThanOrEqual(m.clientW);
});

test("375px: toolbar and canvas still work by touch", async ({ page }) => {
	await page.goto("/");
	const before = await page.locator("section.table").count();

	// The toolbar is `overflow-x: auto` at this width; Playwright scrolls the
	// button into view before tapping, the same way a thumb would.
	await page.getByRole("button", { name: "+ Table" }).tap();
	await expect(page.locator("section.table")).toHaveCount(before + 1);

	// Touch selection: the header press must land on the real <button>, not be
	// swallowed by the drag surface.
	await page
		.locator("section.table")
		.nth(1)
		.getByRole("button", { name: /Select table/ })
		.tap();
	await expect(page.locator("section.table").nth(1)).toHaveClass(/selected/);
});

test("375px: the column dialog fits inside the viewport", async ({ page }) => {
	await page.goto("/");
	await page
		.locator("section.table")
		.first()
		.locator(".row .edit")
		.first()
		.tap();
	const dlg = page.locator("dialog.coledit");
	await expect(dlg).toBeVisible();
	const box = await dlg.boundingBox();
	// A dialog wider than the phone is unusable: "Done" ends up off-screen and
	// the native top layer cannot be scrolled away.
	expect(box.width).toBeLessThanOrEqual(375);
	expect(box.x).toBeGreaterThanOrEqual(0);
	expect(box.y).toBeGreaterThanOrEqual(0);
	expect(box.y + box.height).toBeLessThanOrEqual(667);
});
