// Catalog helper for Cloudflare Workers (free plan).
// - POST /sync   keeps your catalog in step between devices (stored in KV)
// - GET  /proxy  fetches barcode and Comic Vine data that browsers can't reach directly
// Setup: bind a KV namespace as CATALOG and add a secret named SYNC_TOKEN (your helper password).

const ALLOWED = ["api.upcitemdb.com", "comicvine.gamespot.com", "api.discogs.com"];

const cors = (origin) => ({
  "Access-Control-Allow-Origin": origin || "*",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  Vary: "Origin",
});
const json = (data, status, origin) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", ...cors(origin) } });

function merge(a, b) {
  const m = new Map();
  for (const it of [...(a || []), ...(b || [])]) {
    if (!it || typeof it.id !== "string") continue;
    const cur = m.get(it.id);
    if (!cur || (it.updated || 0) >= (cur.updated || 0)) m.set(it.id, it);
  }
  return [...m.values()];
}

export default {
  async fetch(req, env) {
    const origin = req.headers.get("Origin");
    if (req.method === "OPTIONS") return new Response(null, { headers: cors(origin) });
    const auth = req.headers.get("Authorization") || "";
    if (!env.SYNC_TOKEN || auth !== "Bearer " + env.SYNC_TOKEN) return json({ error: "wrong password" }, 401, origin);
    const url = new URL(req.url);

    if (url.pathname === "/sync" && req.method === "POST") {
      const body = await req.json().catch(() => null);
      if (!body || !Array.isArray(body.items)) return json({ error: "bad request" }, 400, origin);
      const saved = (await env.CATALOG.get("catalog", "json")) || { items: [], settings: {} };
      const items = merge(saved.items, body.items);
      const settings = { ...(saved.settings || {}) };
      for (const [k, v] of Object.entries(body.settings || {})) if (typeof v === "string" && v) settings[k] = v;
      await env.CATALOG.put("catalog", JSON.stringify({ items, settings }));
      return json({ items, settings }, 200, origin);
    }

    if (url.pathname === "/proxy" && req.method === "GET") {
      let target;
      try { target = new URL(url.searchParams.get("url")); } catch { return json({ error: "bad url" }, 400, origin); }
      if (target.protocol !== "https:" || !ALLOWED.includes(target.hostname)) return json({ error: "host not allowed" }, 403, origin);
      const r = await fetch(target, { headers: { "User-Agent": "personal-media-catalog/1.0", Accept: "application/json" } });
      return new Response(r.body, { status: r.status, headers: { "Content-Type": "application/json", ...cors(origin) } });
    }

    return json({ error: "not found" }, 404, origin);
  },
};
