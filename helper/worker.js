// Catalog helper for Cloudflare Workers (free plan).
// - POST /sync   keeps your catalog in step between devices (stored in KV)
// - GET  /proxy  fetches barcode and Comic Vine data that browsers can't reach directly
// - GET  /lookup what a barcode is, from eBay listings with that barcode (for items the free barcode database lacks)
// - GET  /price  current eBay asking prices for an item (needs EBAY_CLIENT_ID and EBAY_CLIENT_SECRET)
// Setup: bind a KV namespace as CATALOG and add a secret named SYNC_TOKEN (your helper password).
// For prices, also add secrets EBAY_CLIENT_ID and EBAY_CLIENT_SECRET (eBay "Production" keys).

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

/* ---------- eBay prices ---------- */
// eBay US category ids, to keep results to the right kind of item.
const CATS = { game: "139973", movie: "617", tv: "617", book: "261186", comic: "259104", vinyl: "176985" };
const JUNK = /\b(lot|bundle|bulk|set of|empty case|case only|manual only|no game|disc only|artwork only|reproduction|repro|custom|poster|t-?shirt|sticker|replacement case|digital code|code only|cover only|insert only)\b/i;
const STOP = new Set(["the", "a", "an", "of", "and", "for", "to", "in", "on", "with"]);
let ebayToken = null, ebayExp = 0;

async function ebayAuth(env) {
  if (ebayToken && Date.now() < ebayExp) return ebayToken;
  const r = await fetch("https://api.ebay.com/identity/v1/oauth2/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + btoa(env.EBAY_CLIENT_ID + ":" + env.EBAY_CLIENT_SECRET) },
    body: "grant_type=client_credentials&scope=" + encodeURIComponent("https://api.ebay.com/oauth/api_scope"),
  });
  if (!r.ok) throw new Error("eBay sign-in failed (" + r.status + "). Check EBAY_CLIENT_ID and EBAY_CLIENT_SECRET.");
  const d = await r.json();
  ebayToken = d.access_token; ebayExp = Date.now() + (d.expires_in - 120) * 1000;
  return ebayToken;
}
async function ebaySearch(env, q, cat) {
  const p = new URLSearchParams({ q, limit: "100", filter: "buyingOptions:{FIXED_PRICE|AUCTION},priceCurrency:USD,deliveryCountry:US" });
  if (cat) p.set("category_ids", cat);
  const r = await fetch("https://api.ebay.com/buy/browse/v1/item_summary/search?" + p, {
    headers: { Authorization: "Bearer " + (await ebayAuth(env)), "X-EBAY-C-MARKETPLACE-ID": "EBAY_US" },
  });
  if (!r.ok) throw new Error("eBay search failed (" + r.status + ")");
  return (await r.json()).itemSummaries || [];
}
function stats(list) {
  if (!list.length) return null;
  const v = list.map((x) => x.p).sort((a, b) => a - b);
  // Trim the cheapest and priciest 10% so odd listings don't skew the range.
  const cut = v.length >= 10 ? Math.floor(v.length * 0.1) : 0;
  const t = v.slice(cut, v.length - cut);
  const mid = t[Math.floor(t.length / 2)];
  return { typical: Math.round(mid * 100) / 100, low: t[0], high: t[t.length - 1], count: v.length };
}
async function price(env, url) {
  const q = (url.searchParams.get("q") || "").slice(0, 120), title = url.searchParams.get("title") || q;
  const type = url.searchParams.get("type") || "";
  if (!q) return { error: "missing q" };
  let items = await ebaySearch(env, q, CATS[type]);
  if (!items.length && CATS[type]) items = await ebaySearch(env, q, "");
  const words = title.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
  const rows = items
    .filter((x) => x.price?.currency === "USD" && !JUNK.test(x.title || ""))
    .filter((x) => { const t = (x.title || "").toLowerCase(); return words.filter((w) => t.includes(w)).length >= Math.ceil(words.length * 0.75); })
    .map((x) => ({ p: parseFloat(x.price.value), isNew: /^1[05]00$/.test(String(x.conditionId || "")) || /^new/i.test(x.condition || "") }))
    .filter((x) => x.p > 0);
  return {
    used: stats(rows.filter((x) => !x.isNew)), new: stats(rows.filter((x) => x.isNew)),
    url: "https://www.ebay.com/sch/i.html?_nkw=" + encodeURIComponent(q) + (CATS[type] ? "&_sacat=" + CATS[type] : ""),
    asOf: new Date().toISOString().slice(0, 10),
  };
}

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

    if (url.pathname === "/lookup" && req.method === "GET") {
      if (!env.EBAY_CLIENT_ID || !env.EBAY_CLIENT_SECRET) return json({ error: "eBay keys aren't set up on the helper" }, 501, origin);
      const gtin = (url.searchParams.get("gtin") || "").replace(/\D/g, "");
      if (gtin.length < 8) return json({ error: "bad barcode" }, 400, origin);
      try {
        const p = new URLSearchParams({ gtin, limit: "20" });
        const r = await fetch("https://api.ebay.com/buy/browse/v1/item_summary/search?" + p, {
          headers: { Authorization: "Bearer " + (await ebayAuth(env)), "X-EBAY-C-MARKETPLACE-ID": "EBAY_US" },
        });
        const d = r.ok ? await r.json() : {};
        const items = (d.itemSummaries || []).map((x) => ({ title: x.title, category: (x.categories || []).map((c) => c.categoryName).join(" > "), image: x.image?.imageUrl || "" }));
        return json({ items }, 200, origin);
      } catch (e) { return json({ error: e.message }, 502, origin); }
    }

    if (url.pathname === "/price" && req.method === "GET") {
      if (!env.EBAY_CLIENT_ID || !env.EBAY_CLIENT_SECRET) return json({ error: "eBay keys aren't set up on the helper" }, 501, origin);
      try { return json(await price(env, url), 200, origin); }
      catch (e) { return json({ error: e.message }, 502, origin); }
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
