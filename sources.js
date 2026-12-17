// Free data sources: TMDB, OMDb, RAWG, Open Library, Google Books, Wikipedia,
// UPCitemdb (barcodes) and Comic Vine. Each adapter returns plain objects.

export const TYPES = {
  movie: { label: "Movies", one: "Movie", creator: "Director", formats: ["4K UHD", "Blu-ray", "DVD", "VHS", "Digital"] },
  tv: { label: "TV", one: "TV show", creator: "Creator", formats: ["4K UHD", "Blu-ray", "DVD", "VHS", "Digital"] },
  game: { label: "Games", one: "Game", creator: "Developer", formats: ["Physical", "Digital", "Collector's edition"],
    platforms: ["PS5", "PS4", "PS3", "PS2", "PS1", "Xbox Series X|S", "Xbox One", "Xbox 360", "Xbox", "Nintendo Switch", "Switch 2", "Wii U", "Wii", "GameCube", "Nintendo 64", "SNES", "NES", "Nintendo DS / 3DS", "Game Boy", "PC", "Other"] },
  book: { label: "Books", one: "Book", creator: "Author", formats: ["Hardcover", "Paperback", "Ebook", "Audiobook"] },
  comic: { label: "Comics", one: "Comic", creator: "Writer / artist", formats: ["Single issue", "Trade paperback", "Hardcover", "Omnibus", "Manga volume", "Digital"] },
};

let cfg = {};
export function setConfig(c) { cfg = c || {}; }
export function available() {
  return { movie: !!cfg.tmdb, tv: !!cfg.tmdb, game: !!cfg.rawg, book: true, comic: true, comicVine: !!(cfg.cv && cfg.worker) };
}

const https = (u) => (typeof u === "string" ? u.replace(/^http:\/\//, "https://") : "");
const yr = (d) => (String(d || "").match(/\d{4}/) || [""])[0];
const clip = (s, n = 900) => { s = String(s || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n).replace(/\s\S*$/, "") + "…" : s; };
const enc = encodeURIComponent;

async function get(url, { headers = {}, proxy = false } = {}) {
  const viaProxy = async () => {
    if (!cfg.worker) throw new Error("no-proxy");
    const r = await fetch(cfg.worker.replace(/\/$/, "") + "/proxy?url=" + enc(url), { headers: { Authorization: "Bearer " + (cfg.token || "") } });
    if (!r.ok) throw new Error("proxy " + r.status);
    return r.json();
  };
  if (proxy === "only") return viaProxy();
  try {
    const r = await fetch(url, { headers });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error("http " + r.status);
    return await r.json();
  } catch (e) {
    if (proxy && cfg.worker) return viaProxy();
    throw e;
  }
}

/* ---------- TMDB ---------- */
const TMDB = "https://api.themoviedb.org/3";
const IMG = (p, s = "w342") => (p ? `https://image.tmdb.org/t/p/${s}${p}` : "");
function tmdb(path, params = "") {
  const k = cfg.tmdb || "";
  const bearer = k.length > 60; // v4 read access token
  const url = `${TMDB}${path}?${params}${bearer ? "" : "&api_key=" + enc(k)}`;
  return get(url, { headers: bearer ? { Authorization: "Bearer " + k } : {} });
}
async function searchTmdb(type, q) {
  const kind = type === "tv" ? "tv" : "movie";
  const d = await tmdb(`/search/${kind}`, `query=${enc(q)}&include_adult=false`);
  return (d?.results || []).slice(0, 8).map((r) => ({
    type, title: r.title || r.name, year: yr(r.release_date || r.first_air_date), cover: IMG(r.poster_path),
    sub: clip(r.overview, 90), ref: { tmdb: r.id },
  }));
}
async function enrichTmdb(it) {
  const tv = it.type === "tv";
  let id = it.ref?.tmdb;
  if (!id) { const s = await searchTmdb(it.type, it.title); const m = pick(s, it); if (!m) return null; id = m.ref.tmdb; }
  const d = await tmdb(`/${tv ? "tv" : "movie"}/${id}`, `append_to_response=${tv ? "aggregate_credits,external_ids,content_ratings" : "credits,external_ids,release_dates"}`);
  if (!d) return null;
  const crew = d.credits?.crew || [];
  const castSrc = tv ? d.aggregate_credits?.cast : d.credits?.cast;
  const cast = (castSrc || []).slice(0, 10).map((c) => ({ name: c.name, role: tv ? c.roles?.[0]?.character : c.character, img: IMG(c.profile_path, "w185") }));
  const us = tv ? d.content_ratings?.results?.find((r) => r.iso_3166_1 === "US")?.rating
    : d.release_dates?.results?.find((r) => r.iso_3166_1 === "US")?.release_dates?.find((x) => x.certification)?.certification;
  const who = tv ? (d.created_by || []).map((c) => c.name).join(", ") : crew.filter((c) => c.job === "Director").map((c) => c.name).join(", ");
  const imdb = d.imdb_id || d.external_ids?.imdb_id;
  const facts = [
    [TYPES[it.type].creator, who],
    ["Released", tv ? [yr(d.first_air_date), yr(d.last_air_date)].filter(Boolean).join("–") : yr(d.release_date)],
    ["Rated", us],
    [tv ? "Seasons" : "Runtime", tv ? d.number_of_seasons : d.runtime ? `${Math.floor(d.runtime / 60)}h ${d.runtime % 60}m` : ""],
    ["Genre", (d.genres || []).slice(0, 2).map((g) => g.name).join(", ")],
    [tv ? "Network" : "", tv ? (d.networks || []).map((n) => n.name).slice(0, 2).join(", ") : ""],
    ["TMDB score", d.vote_average ? d.vote_average.toFixed(1) + "/10" : ""],
  ];
  const links = [[ "TMDB", `https://www.themoviedb.org/${tv ? "tv" : "movie"}/${id}` ]];
  if (imdb) links.unshift(["IMDb", `https://www.imdb.com/title/${imdb}/`], ["IMDb trivia", `https://www.imdb.com/title/${imdb}/trivia/`]);
  const out = { cover: IMG(d.poster_path, "w500"), creator: who, year: yr(d.release_date || d.first_air_date), ref: { tmdb: id, imdb },
    info: { summary: clip(d.overview), facts, cast, links, sources: ["TMDB"] } };
  if (cfg.omdb && imdb) {
    try {
      const o = await get(`https://www.omdbapi.com/?apikey=${enc(cfg.omdb)}&i=${enc(imdb)}`);
      if (o && o.Response !== "False") {
        const rt = (o.Ratings || []).find((r) => r.Source === "Rotten Tomatoes")?.Value;
        out.info.facts.unshift(["IMDb", o.imdbRating && o.imdbRating !== "N/A" ? `${o.imdbRating}/10` : ""], ["Rotten Tomatoes", rt]);
        if (o.Metascore && o.Metascore !== "N/A") out.info.facts.push(["Metascore", o.Metascore]);
        if (o.Awards && o.Awards !== "N/A") out.info.awards = o.Awards;
        out.info.sources.push("OMDb");
      }
    } catch {}
  }
  return out;
}

/* ---------- RAWG ---------- */
const PLAT = [[/playstation 5|\bps5\b/i, "PS5"], [/playstation 4|\bps4\b/i, "PS4"], [/playstation 3|\bps3\b/i, "PS3"], [/playstation 2|\bps2\b/i, "PS2"], [/^playstation$|\bps1\b|psone/i, "PS1"],
  [/xbox series/i, "Xbox Series X|S"], [/xbox one/i, "Xbox One"], [/xbox 360/i, "Xbox 360"], [/^xbox$/i, "Xbox"], [/switch 2/i, "Switch 2"], [/nintendo switch|\bswitch\b/i, "Nintendo Switch"],
  [/wii u/i, "Wii U"], [/\bwii\b/i, "Wii"], [/gamecube/i, "GameCube"], [/nintendo 64|\bn64\b/i, "Nintendo 64"], [/\bsnes\b|super nintendo/i, "SNES"], [/^nes$|nintendo entertainment/i, "NES"],
  [/\b3ds\b|\bds\b/i, "Nintendo DS / 3DS"], [/game boy/i, "Game Boy"], [/\bpc\b|windows/i, "PC"]];
export function platformOf(s) { for (const [re, p] of PLAT) if (re.test(s || "")) return p; return ""; }
async function searchRawg(q) {
  const d = await get(`https://api.rawg.io/api/games?key=${enc(cfg.rawg)}&search=${enc(q)}&page_size=8`);
  return (d?.results || []).map((r) => ({
    type: "game", title: r.name, year: yr(r.released), cover: https(r.background_image),
    sub: (r.platforms || []).map((p) => p.platform.name).slice(0, 4).join(", "), ref: { rawg: r.id },
    platforms: (r.platforms || []).map((p) => platformOf(p.platform.name)).filter(Boolean),
  }));
}
async function enrichRawg(it) {
  let id = it.ref?.rawg;
  if (!id) { const s = await searchRawg(it.title); const m = pick(s, it); if (!m) return null; id = m.ref.rawg; }
  const d = await get(`https://api.rawg.io/api/games/${id}?key=${enc(cfg.rawg)}`);
  if (!d) return null;
  const dev = (d.developers || []).map((x) => x.name).slice(0, 2).join(", ");
  const q = `${it.title} ${it.platform || ""}`.trim();
  return { cover: https(d.background_image), creator: dev, year: yr(d.released), ref: { rawg: id },
    info: { summary: clip(d.description_raw), sources: ["RAWG"],
      facts: [["Developer", dev], ["Publisher", (d.publishers || []).map((x) => x.name).slice(0, 2).join(", ")], ["Released", yr(d.released)],
        ["Age rating", d.esrb_rating?.name ? "ESRB " + d.esrb_rating.name : ""], ["Metacritic", d.metacritic ? d.metacritic + "/100" : ""],
        ["Player rating", d.rating ? `${d.rating.toFixed(1)}/5` : ""], ["Genre", (d.genres || []).slice(0, 2).map((g) => g.name).join(", ")]],
      links: [["Instruction manual", `https://archive.org/search?query=${enc(q + " manual")}`],
        ["Market value", `https://www.pricecharting.com/search-products?q=${enc(q)}&type=prices`],
        ["eBay sold prices", `https://www.ebay.com/sch/i.html?_nkw=${enc(q)}&LH_Sold=1&LH_Complete=1`],
        ["RAWG", `https://rawg.io/games/${d.slug || id}`]] } };
}

/* ---------- Books: Open Library + Google Books ---------- */
const OL = "https://openlibrary.org";
const isComicSubj = (subs) => (subs || []).some((s) => /comic|graphic novel|manga|superhero/i.test(s));
async function searchOpenLibrary(q, type = "book") {
  const isbn = q.replace(/[-\s]/g, "");
  const p = /^(97[89])?\d{9}[\dX]$/i.test(isbn) ? `isbn=${isbn}` : `q=${enc(q)}`;
  const d = await get(`${OL}/search.json?${p}&limit=8&fields=key,title,author_name,first_publish_year,cover_i,isbn,subject`);
  return (d?.docs || []).map((r) => ({
    type: type === "comic" || isComicSubj(r.subject) ? "comic" : "book", title: r.title, year: String(r.first_publish_year || ""),
    creator: (r.author_name || []).slice(0, 2).join(", "), cover: r.cover_i ? `https://covers.openlibrary.org/b/id/${r.cover_i}-L.jpg` : "",
    sub: (r.author_name || []).slice(0, 2).join(", "), ref: { ol: r.key, isbn: /^\d/.test(isbn) && isbn.length >= 10 ? isbn : (r.isbn || [])[0] },
  }));
}
async function googleBook(q) {
  const d = await get(`https://www.googleapis.com/books/v1/volumes?q=${enc(q)}&maxResults=1`);
  return d?.items?.[0]?.volumeInfo || null;
}
async function enrichBook(it) {
  let olKey = it.ref?.ol, isbn = it.ref?.isbn;
  if (!olKey) { const s = await searchOpenLibrary(isbn || `${it.title} ${it.creator || ""}`.trim()).catch(() => []); const m = isbn ? s[0] : pick(s, it); if (m) { olKey = m.ref.ol; isbn = isbn || m.ref.isbn; } }
  const [work, ratings, gb] = await Promise.all([
    olKey ? get(`${OL}${olKey}.json`).catch(() => null) : null,
    olKey ? get(`${OL}${olKey}/ratings.json`).catch(() => null) : null,
    googleBook(isbn ? `isbn:${isbn}` : `intitle:${it.title}${it.creator ? "+inauthor:" + it.creator.split(",")[0] : ""}`).catch(() => null),
  ]);
  if (!work && !gb) return null;
  const desc = typeof work?.description === "string" ? work.description : work?.description?.value || gb?.description || "";
  const olAvg = ratings?.summary?.average, olN = ratings?.summary?.count;
  const comic = it.type === "comic" || isComicSubj(work?.subjects) || (gb?.categories || []).some((c) => /comic|graphic/i.test(c));
  const author = (gb?.authors || []).slice(0, 2).join(", ") || it.creator;
  const cover = isbn ? `https://covers.openlibrary.org/b/isbn/${isbn}-L.jpg` : https(gb?.imageLinks?.thumbnail);
  const gq = `${it.title} ${author || ""}`.trim();
  return { cover: it.cover || cover, creator: author, year: yr(gb?.publishedDate) || it.year, ref: { ol: olKey, isbn }, type: comic ? "comic" : it.type,
    info: { summary: clip(desc), sources: [work && "Open Library", gb && "Google Books"].filter(Boolean),
      facts: [[comic ? "Writer / artist" : "Author", author], ["Published", yr(gb?.publishedDate)], ["Publisher", gb?.publisher], ["Pages", gb?.pageCount],
        ["Google rating", gb?.averageRating ? `${gb.averageRating}/5 (${gb.ratingsCount || 0})` : ""],
        ["Open Library rating", olAvg ? `${olAvg.toFixed(1)}/5 (${olN})` : ""], ["Genre", (gb?.categories || []).slice(0, 2).join(", ")]],
      links: [["Reviews on Goodreads", `https://www.goodreads.com/search?q=${enc(isbn || gq)}`],
        olKey && ["Open Library", `${OL}${olKey}`], gb?.infoLink && ["Google Books", https(gb.infoLink)]].filter(Boolean) } };
}

/* ---------- Comic Vine (through the helper) ---------- */
async function searchComicVine(q) {
  const d = await get(`https://comicvine.gamespot.com/api/search/?api_key=${enc(cfg.cv)}&format=json&resources=volume&limit=8&query=${enc(q)}`, { proxy: "only" });
  return (d?.results || []).map((r) => ({ type: "comic", title: r.name, year: String(r.start_year || ""), cover: https(r.image?.medium_url),
    sub: [r.publisher?.name, r.count_of_issues && r.count_of_issues + " issues"].filter(Boolean).join(" · "), ref: { cv: r.id } }));
}
async function enrichComicVine(it) {
  const d = await get(`https://comicvine.gamespot.com/api/volume/4050-${it.ref.cv}/?api_key=${enc(cfg.cv)}&format=json`, { proxy: "only" });
  const r = d?.results; if (!r) return null;
  return { cover: https(r.image?.super_url || r.image?.medium_url), year: String(r.start_year || ""),
    info: { summary: clip(r.deck || r.description), sources: ["Comic Vine"],
      facts: [["Publisher", r.publisher?.name], ["Started", r.start_year], ["Issues", r.count_of_issues]],
      links: [["Comic Vine", https(r.site_detail_url)], ["Reviews on Goodreads", `https://www.goodreads.com/search?q=${enc(it.title)}`]] } };
}

/* ---------- Wikipedia (extra summary for anything) ---------- */
async function wiki(q) {
  const s = await get(`https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${enc(q)}&srlimit=1&format=json&origin=*`);
  const t = s?.query?.search?.[0]?.title; if (!t) return null;
  const d = await get(`https://en.wikipedia.org/api/rest_v1/page/summary/${enc(t.replace(/ /g, "_"))}`);
  return d?.extract ? { text: clip(d.extract, 700), url: d.content_urls?.desktop?.page } : null;
}

/* ---------- public API ---------- */
const norm = (t) => String(t || "").toLowerCase().replace(/^(the|a|an)\s+/, "").replace(/[^a-z0-9]+/g, " ").trim();
function pick(list, it) {
  if (!list?.length) return null;
  const n = norm(it.title);
  return list.find((r) => norm(r.title) === n && (!it.year || !r.year || r.year === it.year)) || list.find((r) => norm(r.title) === n) || list[0];
}

export async function search(type, q) {
  const a = available();
  const jobs = {
    movie: () => (a.movie ? searchTmdb("movie", q) : []),
    tv: () => (a.tv ? searchTmdb("tv", q) : []),
    game: () => (a.game ? searchRawg(q) : []),
    book: () => searchOpenLibrary(q, "book"),
    comic: () => (a.comicVine ? searchComicVine(q).catch(() => searchOpenLibrary(q, "comic")) : searchOpenLibrary(q, "comic")),
  };
  const types = type === "all" ? ["movie", "tv", "game", "book"] : [type];
  const res = await Promise.all(types.map((t) => jobs[t]().catch(() => [])));
  if (type !== "all") return res[0];
  const out = []; // interleave so each type shows near the top
  for (let i = 0; i < 8; i++) for (const r of res) if (r[i]) out.push(r[i]);
  return out;
}

export async function enrich(it) {
  let r = null;
  if (it.type === "movie" || it.type === "tv") r = cfg.tmdb ? await enrichTmdb(it) : null;
  else if (it.type === "game") r = cfg.rawg ? await enrichRawg(it) : null;
  else if (it.type === "comic" && it.ref?.cv && cfg.cv && cfg.worker) r = await enrichComicVine(it);
  else r = await enrichBook(it);
  r = r || { info: { facts: [], links: [], sources: [] } };
  if (!r.info.summary || it.type !== "book") {
    const hint = { movie: "film", tv: "TV series", game: "video game", book: "novel", comic: "comic" }[it.type];
    const w = await wiki(`${it.title} ${it.year || ""} ${hint}`).catch(() => null);
    if (w) { if (!r.info.summary) r.info.summary = w.text; r.info.links.push(["Wikipedia", w.url]); r.info.sources.push("Wikipedia"); }
  }
  if (it.type === "movie" || it.type === "tv") {
    const q = `${it.title} ${it.format || "dvd"}`;
    r.info.links.push(["Market value", `https://www.ebay.com/sch/i.html?_nkw=${enc(q)}&LH_Sold=1&LH_Complete=1`]);
  }
  if (it.type === "comic") r.info.links.push(["Market value", `https://www.ebay.com/sch/i.html?_nkw=${enc(it.title)}&LH_Sold=1&LH_Complete=1`]);
  r.info.facts = (r.info.facts || []).filter(([k, v]) => k && v !== undefined && v !== null && String(v).trim());
  r.info.checked = Date.now();
  return r;
}

/* ---------- barcodes ---------- */
const FORMAT_RE = [[/4k|uhd/i, "4K UHD"], [/blu-?ray/i, "Blu-ray"], [/\bdvd\b/i, "DVD"], [/\bvhs\b/i, "VHS"]];
function cleanTitle(t) {
  return String(t || "")
    .replace(/\[[^\]]*\]|\([^)]*\)/g, " ")
    .replace(/\b(blu-?ray|dvd|4k|uhd|ultra hd|digital( copy| code)?|widescreen|full ?screen|special edition|collector'?s edition|steelbook|combo pack|sealed|video ?game|playstation ?\d?|ps\d|xbox( one| 360| series [xs]+)?|nintendo( switch)?|switch|wii u?|pc|dvd-rom|region \w+|ntsc|pal|import)\b/gi, " ")
    .replace(/[-–—:,|/]+\s*$/g, "").replace(/\s{2,}/g, " ").trim();
}
export function isIsbn(code) { return /^(97[89]\d{10}|\d{9}[\dX])$/i.test(code); }

export async function lookupBarcode(code) {
  code = String(code).replace(/\D/g, (c) => (c.toUpperCase() === "X" ? "X" : ""));
  if (isIsbn(code)) {
    let r = (await searchOpenLibrary(code).catch(() => []))[0];
    if (!r) {
      const g = await googleBook(`isbn:${code}`).catch(() => null);
      if (g) r = { type: (g.categories || []).some((c) => /comic|graphic/i.test(c)) ? "comic" : "book", title: g.title + (g.subtitle ? ": " + g.subtitle : ""),
        year: yr(g.publishedDate), creator: (g.authors || []).join(", "), cover: https(g.imageLinks?.thumbnail), ref: {} };
    }
    if (r) { r.ref = { ...r.ref, isbn: code }; r.code = code; }
    return r || null;
  }
  const d = await get(`https://api.upcitemdb.com/prod/trial/lookup?upc=${code}`, { proxy: true });
  const p = d?.items?.[0];
  if (!p) return null;
  const raw = p.title || "", cat = p.category || "";
  let type = /video game/i.test(cat) || /video game|playstation|xbox|nintendo|\bps[2-5]\b/i.test(raw) ? "game"
    : /book/i.test(cat) ? "book" : /movie|dvd|blu|film|tv/i.test(cat + " " + raw) ? "movie" : "";
  if (type === "movie" && /season|series|complete|episodes|box set/i.test(raw)) type = "tv";
  if (!type) return { unknown: true, title: cleanTitle(raw) || raw, code };
  const title = cleanTitle(raw).replace(/\b(the )?complete (series|season.*)|season \d+.*$/i, "").trim() || raw;
  const fmt = FORMAT_RE.find(([re]) => re.test(raw))?.[1] || (type === "game" ? "Physical" : "");
  const base = { type, title, format: fmt, platform: type === "game" ? platformOf(raw) : "", code, ref: { upc: code } };
  try {
    const hits = await search(type, title);
    const m = hits?.[0];
    if (m) return { ...base, title: m.title, year: m.year, cover: m.cover, creator: m.creator || "", ref: { ...base.ref, ...m.ref },
      platform: base.platform || (m.platforms?.length === 1 ? m.platforms[0] : "") };
  } catch {}
  return { ...base, cover: https(p.images?.[0]) };
}
