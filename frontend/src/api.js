// api.js — shared fetch + error helpers. Extracted from copy-paste across
// fileStore.js, export.js, schema.svelte.js: 10x fetch-JSON-POST (~90% same),
// 9x verbatim `e instanceof Error ? e.message : String(e)`, 20x flash("err").
export function errMsg(e) {
	return e instanceof Error ? e.message : String(e);
}

// POST/PUT/GET JSON; throws Error(await res.text()) on !ok.
export async function api(path, method = "GET", payload, opts = {}) {
	const hasBody = payload !== undefined;
	// headers is composed LAST so a caller's opts.headers cannot silently drop
	// the JSON content type: spreading opts after headers put opts.headers in
	// front of Content-Type, and the server then read an empty body (415/400
	// from a request that looked correct). apiMeta() always ordered it this
	// way; api() was the one that forgot.
	const headers = {
		...(hasBody ? { "Content-Type": "application/json" } : {}),
		...(opts.headers ?? {}),
	};
	const res = await fetch(path, {
		method,
		...(hasBody ? { body: JSON.stringify(payload) } : {}),
		...opts,
		headers,
	});
	if (!res.ok) throw new Error(await res.text());
	const ct = res.headers?.get?.("content-type") ?? "";
	return ct.includes("json") ? res.json() : res.text();
}

// apiJson GETs and parses JSON; throws Error(await res.text()) on !ok.
// The GET-JSON twin of api(): refreshFiles/openFile used to paste their own
// fetch + res.ok branches; the stubbed-fetch tests serve res.json() with no
// content-type header, so content sniffing (as in api()) cannot pick JSON here.
export async function apiJson(path) {
	const res = await fetch(path);
	if (!res.ok) throw new Error(await res.text());
	return res.json();
}

// apiMeta is api() with the response ETag exposed, for the two file calls that
// need to know which version they are looking at: open (adopt it) and save
// (send it as If-Match, then adopt the one the write produced). Keeping it
// separate leaves api() — used by every other call — untouched.
export async function apiMeta(path, method = "GET", payload, opts = {}) {
	const hasBody = payload !== undefined;
	const headers = {
		...(hasBody ? { "Content-Type": "application/json" } : {}),
		...(opts.headers ?? {}),
	};
	const res = await fetch(path, {
		method,
		...(hasBody ? { body: JSON.stringify(payload) } : {}),
		...opts,
		headers,
	});
	if (!res.ok) throw new Error(await res.text());
	const ct = res.headers?.get?.("content-type") ?? "";
	const value =
		res.status === 204
			? null
			: ct.includes("json")
				? await res.json()
				: await res.text();
	return { value, etag: res.headers?.get?.("etag") ?? "" };
}

// fail flashes a prefixed error: flash(`${prefix}: ${errMsg(e)}`, "err").
export function fail(flash, prefix, e) {
	flash(`${prefix}: ${errMsg(e)}`, "err");
}

// resolveFileName normalizes a prompt result to a .sql name, or "" when empty.
// Path separators and control characters are stripped client-side to match the
// server's containment: the name travels in the DOM (a.download) before it
// reaches safeName, and a browser-sanitized name is not a contract to rely on.
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping C0/C1 controls is the point
const CONTROL_RE = /[\x00-\x1f\x7f-\x9f]/g;
export function resolveFileName(to) {
	to = (to || "").trim();
	if (!to) return "";
	to = to.replace(/[\\/]/g, "").replace(CONTROL_RE, "");
	if (!to) return "";
	return `${to.replace(/\.sql$/i, "")}.sql`;
}
