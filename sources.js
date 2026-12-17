// Free data sources: TMDB, OMDb, RAWG, Open Library, Google Books, Wikipedia,
// UPCitemdb (barcodes) and Comic Vine. Each adapter returns plain objects.

export const TYPES = {
  movie: { label: "Movies", one: "Movie", creator: "Director", formats: ["4K UHD", "Blu-ray", "DVD", "VHS", "Digital"] },
  tv: { label: "TV", one: "TV show", creator: "Creator", formats: ["4K UHD", "Blu-ray", "DVD", "VHS", "Digital"] },
  game: { label: "Games", one: "Game", creator: "Developer", formats: ["Physical", "Digital", "Collector's edition"],
    platforms: [] }, // filled from CONSOLES below
  book: { label: "Books", one: "Book", creator: "Author", formats: ["Hardcover", "Paperback", "Ebook", "Audiobook"] },
  comic: { label: "Comics", one: "Comic", creator: "Writer / artist", formats: ["Single issue", "Trade paperback", "Hardcover", "Omnibus", "Manga volume", "Digital"] },
  vinyl: { label: "Vinyl", one: "Record", creator: "Artist", formats: ["LP", "Double LP", "Triple LP", '7" single', '10"', '12" single', "Box set", "Picture disc"] },
};

// Consoles, grouped by maker, in the order they're shown.
export const CONSOLES = [
  ["Xbox", ["Xbox Series X|S", "Xbox One", "Xbox 360", "Original Xbox"]],
  ["PlayStation", ["PlayStation 5", "PlayStation 4", "PlayStation 3", "PlayStation 2", "PlayStation 1", "PS Vita", "PSP"]],
  ["Nintendo", ["Switch 2", "Nintendo Switch", "Wii U", "Wii", "GameCube", "Nintendo 64", "Super Nintendo", "NES", "Nintendo 3DS", "Nintendo DS", "Game Boy Advance", "Game Boy / Color"]],
  ["Sega", ["Dreamcast", "Sega Saturn", "Sega Genesis"]],
  ["Other", ["PC", "Other"]],
];
TYPES.game.platforms = CONSOLES.flatMap(([, l]) => l);
// Names used by earlier versions, mapped to the new ones.
const OLD = { PS5: "PlayStation 5", PS4: "PlayStation 4", PS3: "PlayStation 3", PS2: "PlayStation 2", PS1: "PlayStation 1", Xbox: "Original Xbox",
  "Nintendo DS / 3DS": "Nintendo DS", "Game Boy": "Game Boy / Color", SNES: "Super Nintendo", "Wii / Wii U": "Wii", "Retro / other": "Other" };
export function migratePlatform(p) { return OLD[p] || p || ""; }

let cfg = {};
export function setConfig(c) { cfg = c || {}; }
export function available() {
  return { movie: !!cfg.tmdb, tv: !!cfg.tmdb, game: !!cfg.rawg, book: true, comic: true, vinyl: true, comicVine: !!(cfg.cv && cfg.worker) };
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
        if (o.BoxOffice && o.BoxOffice !== "N/A") out.info.dyk = [`Earned ${o.BoxOffice} at the US box office.`];
        out.info.sources.push("OMDb");
      }
    } catch {}
  }
  return out;
}

/* ---------- RAWG ---------- */
const PLAT = [[/playstation 5|\bps5\b/i, "PlayStation 5"], [/playstation 4|\bps4\b/i, "PlayStation 4"], [/playstation 3|\bps3\b/i, "PlayStation 3"],
  [/playstation 2|\bps2\b/i, "PlayStation 2"], [/vita/i, "PS Vita"], [/\bpsp\b/i, "PSP"], [/^playstation$|playstation 1|\bps1\b|psone|\bpsx\b/i, "PlayStation 1"],
  [/xbox series/i, "Xbox Series X|S"], [/xbox one/i, "Xbox One"], [/xbox 360/i, "Xbox 360"], [/original xbox|\bxbox\b(?!\s*(360|one|series))/i, "Original Xbox"],
  [/switch 2/i, "Switch 2"], [/nintendo switch|\bswitch\b/i, "Nintendo Switch"], [/wii u/i, "Wii U"], [/\bwii\b/i, "Wii"], [/gamecube/i, "GameCube"],
  [/nintendo 64|\bn64\b/i, "Nintendo 64"], [/\bsnes\b|super nintendo/i, "Super Nintendo"], [/^nes$|nintendo entertainment/i, "NES"],
  [/\b3ds\b/i, "Nintendo 3DS"], [/\bds\b/i, "Nintendo DS"], [/game ?boy advance|\bgba\b/i, "Game Boy Advance"], [/game ?boy/i, "Game Boy / Color"],
  [/dreamcast/i, "Dreamcast"], [/saturn/i, "Sega Saturn"], [/genesis|mega drive/i, "Sega Genesis"], [/\bpc\b|windows|macos|linux/i, "PC"]];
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

/* ---------- Vinyl: MusicBrainz + Cover Art Archive (+ Discogs if a token is set) ---------- */
const MB = "https://musicbrainz.org/ws/2";
const artistOf = (ac) => (ac || []).map((a) => a.name + (a.joinphrase || "")).join("").trim();
const mins = (ms) => (ms ? `${Math.floor(ms / 60000)}:${String(Math.round((ms % 60000) / 1000)).padStart(2, "0")}` : "");
function vinylFormat(media) {
  const v = (media || []).filter((m) => /vinyl/i.test(m.format || ""));
  if (!v.length) return "";
  const f = v.map((m) => m.format).join(" ");
  if (v.length >= 4) return "Box set";
  if (/7"/.test(f)) return '7" single';
  if (/10"/.test(f)) return '10"';
  return v.length === 3 ? "Triple LP" : v.length === 2 ? "Double LP" : "LP";
}
async function searchVinyl(q) {
  const d = await get(`${MB}/release-group/?query=${enc(q)}&limit=8&fmt=json`);
  return (d?.["release-groups"] || []).map((g) => ({
    type: "vinyl", title: g.title, year: yr(g["first-release-date"]), creator: artistOf(g["artist-credit"]),
    cover: `https://coverartarchive.org/release-group/${g.id}/front-250`, sub: [artistOf(g["artist-credit"]), g["primary-type"]].filter(Boolean).join(" · "), ref: { mbg: g.id },
  }));
}
async function discogs(path) {
  return get(`https://api.discogs.com${path}${path.includes("?") ? "&" : "?"}token=${enc(cfg.discogs)}`, { proxy: true });
}
async function enrichVinyl(it) {
  let gid = it.ref?.mbg, rid = it.ref?.mbr;
  if (!gid && !rid) { const s = await searchVinyl(`${it.title} ${it.creator || ""}`.trim()); const m = pick(s, it); if (!m) return null; gid = m.ref.mbg; }
  if (!gid && rid) { const r0 = await get(`${MB}/release/${rid}?inc=release-groups&fmt=json`); gid = r0?.["release-group"]?.id; }
  const g = await get(`${MB}/release-group/${gid}?inc=artist-credits+genres+ratings+releases&fmt=json`);
  if (!g) return null;
  if (!rid) { // prefer a vinyl pressing for the tracklist and label
    const rels = g.releases || [];
    rid = (rels.find((r) => r.status === "Official") || rels[0])?.id;
  }
  const r = rid ? await get(`${MB}/release/${rid}?inc=recordings+labels+media&fmt=json`).catch(() => null) : null;
  const tracks = (r?.media || []).flatMap((m, mi) => (m.tracks || []).map((t) => ({ pos: t.number || `${mi + 1}.${t.position}`, title: t.title, len: mins(t.length) }))).slice(0, 40);
  const label = (r?.["label-info"] || []).map((l) => [l.label?.name, l["catalog-number"]].filter(Boolean).join(" ")).filter(Boolean)[0] || "";
  const total = (r?.media || []).flatMap((m) => m.tracks || []).reduce((s, t) => s + (t.length || 0), 0);
  const artist = artistOf(g["artist-credit"]);
  const q = `${artist} ${it.title}`.trim();
  const out = { cover: `https://coverartarchive.org/release-group/${gid}/front-500`, creator: artist, year: yr(g["first-release-date"]), ref: { mbg: gid, mbr: rid },
    format: vinylFormat(r?.media), series: label,
    info: { tracks, sources: ["MusicBrainz"],
      facts: [["Artist", artist], ["Released", yr(g["first-release-date"])], ["Type", g["primary-type"]], ["Label", label],
        ["Genre", (g.genres || []).sort((a, b) => b.count - a.count).slice(0, 2).map((x) => x.name).join(", ")],
        ["Length", total ? (total >= 3600000 ? `${Math.floor(total / 3600000)}h ${Math.round((total % 3600000) / 60000)}m` : `${Math.round(total / 60000)} min`) : ""],
        ["Listener rating", g.rating?.value ? `${g.rating.value.toFixed(1)}/5` : ""]],
      links: [["Market value on Discogs", `https://www.discogs.com/search/?q=${enc(q)}&type=all&format_exact=Vinyl`],
        ["eBay sold prices", `https://www.ebay.com/sch/i.html?_nkw=${enc(q + " vinyl")}&LH_Sold=1&LH_Complete=1`],
        ["MusicBrainz", `https://musicbrainz.org/release-group/${gid}`]] } };
  if (cfg.discogs) {
    try {
      const s = await discogs(`/database/search?type=release&format=Vinyl&q=${enc(q)}&per_page=1`);
      const hit = s?.results?.[0];
      if (hit) {
        const [st, rel] = await Promise.all([discogs(`/marketplace/stats/${hit.id}`).catch(() => null), discogs(`/releases/${hit.id}`).catch(() => null)]);
        const low = st?.lowest_price?.value;
        out.info.facts.push(["Lowest price on Discogs", low ? `${st.lowest_price.currency === "USD" ? "$" : ""}${low.toFixed(2)}${st.lowest_price.currency !== "USD" ? " " + st.lowest_price.currency : ""}` : ""],
          ["For sale on Discogs", st?.num_for_sale ? String(st.num_for_sale) : ""],
          ["Discogs rating", rel?.community?.rating?.average ? `${rel.community.rating.average.toFixed(1)}/5` : ""],
          ["Collectors who own it", rel?.community?.have ? rel.community.have.toLocaleString("en-US") : ""]);
        if (rel?.community?.want) out.info.dyk = [`${rel.community.want.toLocaleString("en-US")} Discogs collectors have it on their wantlist.`];
        if (hit.uri) out.info.links[0] = ["Market value on Discogs", "https://www.discogs.com" + hit.uri];
        out.info.sources.push("Discogs");
      }
    } catch {}
  }
  return out;
}
async function vinylByBarcode(code) {
  const d = await get(`${MB}/release/?query=barcode:${code}&limit=5&fmt=json`).catch(() => null);
  const rels = d?.releases || [];
  const r = rels.find((x) => (x.media || []).some((m) => /vinyl/i.test(m.format || ""))) || null;
  if (!r) return null;
  const gid = r["release-group"]?.id;
  return { type: "vinyl", title: r.title, year: yr(r.date), creator: artistOf(r["artist-credit"]), format: vinylFormat(r.media),
    cover: gid ? `https://coverartarchive.org/release-group/${gid}/front-250` : "", ref: { mbg: gid, mbr: r.id, upc: code }, code };
}

/* ---------- Wikipedia + Wikidata ("Did you know?") ---------- */
const WP = "https://en.wikipedia.org/w/api.php";
const WD = "https://www.wikidata.org/w/api.php";
const BEHIND = /^(production|development|filming|casting|background|conception|creation|writing|making|design|origins?|inspiration|publication( history)?|composition|recording|music)\b/i;

function firstSentences(t, n) {
  const out = []; let len = 0;
  for (const p of t.split(/\n+/).map((x) => x.trim()).filter((x) => x.length > 60)) {
    for (const sen of p.match(/[^.!?]+[.!?]+(\s|$)/g) || [p]) {
      if (len + sen.length > n && out.length) return out.join("").trim();
      out.push(sen); len += sen.length;
    }
    if (len > n * 0.6) break;
  }
  return out.join("").trim();
}

async function wiki(q) {
  const s = await get(`${WP}?action=query&list=search&srsearch=${enc(q)}&srlimit=1&format=json&origin=*`);
  const t = s?.query?.search?.[0]?.title; if (!t) return null;
  const d = await get(`${WP}?action=query&prop=extracts|pageprops&explaintext=1&exsectionformat=wiki&redirects=1&titles=${enc(t)}&format=json&formatversion=2&origin=*`);
  const pg = d?.query?.pages?.[0]; if (!pg?.extract) return null;
  // Split the article into its top-level sections.
  const parts = pg.extract.split(/\n(={2,})\s*([^=\n]+?)\s*\1\n/);
  const intro = parts[0];
  let behind = null;
  for (let i = 1; i < parts.length; i += 3) {
    if (parts[i] !== "==" || !BEHIND.test(parts[i + 1])) continue;
    let body = parts[i + 2];
    for (let j = i + 3; j < parts.length && parts[j] !== "=="; j += 3) body += "\n" + parts[j + 2]; // include its subsections
    const text = firstSentences(body, 650);
    if (text) { behind = { heading: parts[i + 1], text }; break; }
  }
  const url = `https://en.wikipedia.org/wiki/${enc(pg.title.replace(/ /g, "_"))}`;
  return { text: clip(firstSentences(intro, 700), 700), url, behind, qid: pg.pageprops?.wikibase_item };
}

const P = { filmed: "P915", setIn: "P840", award: "P166", nominated: "P1411", basedOn: "P144", box: "P2142", budget: "P2130",
  series: "P179", follows: "P155", followedBy: "P156", adapted: "P4969", composer: "P86", engine: "P408", narrator: "P2438", producer: "P162", recordedAt: "P483" };
const ids = (c, p) => (c[p] || []).map((x) => x.mainsnak?.datavalue?.value?.id).filter(Boolean);
function money(c, p) {
  const v = (c[p] || []).map((x) => x.mainsnak?.datavalue?.value).find((v) => v?.amount && /Q4917$/.test(v.unit || "")); // US dollars
  if (!v) return "";
  const n = Math.abs(parseFloat(v.amount));
  return n >= 1e9 ? `$${(n / 1e9).toFixed(1)} billion` : n >= 1e6 ? `$${Math.round(n / 1e6)} million` : `$${Math.round(n).toLocaleString("en-US")}`;
}
const list = (a, n = 3) => { a = a.slice(0, n); return a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1]; };

async function wikidataFacts(qid, type) {
  const d = await get(`${WD}?action=wbgetentities&ids=${qid}&props=claims&format=json&origin=*`);
  const c = d?.entities?.[qid]?.claims; if (!c) return [];
  const want = [...new Set([P.filmed, P.setIn, P.award, P.basedOn, P.series, P.follows, P.followedBy, P.adapted, P.composer, P.engine, P.narrator, P.producer, P.recordedAt].flatMap((p) => ids(c, p).slice(0, 6)))].slice(0, 50);
  const names = {};
  if (want.length) {
    const l = await get(`${WD}?action=wbgetentities&ids=${want.join("|")}&props=labels&languages=en&format=json&origin=*`).catch(() => null);
    for (const [k, v] of Object.entries(l?.entities || {})) if (v.labels?.en?.value) names[k] = v.labels.en.value;
  }
  const nm = (p) => ids(c, p).map((x) => names[x]).filter(Boolean);
  const out = [];
  const filmed = nm(P.filmed); if (filmed.length) out.push(`Filmed in ${list(filmed)}.`);
  const set = nm(P.setIn); if (set.length) out.push(`The story is set in ${list(set)}.`);
  const based = nm(P.basedOn); if (based.length) out.push(`Based on ${list(based, 2)}.`);
  const box = money(c, P.box), budget = money(c, P.budget);
  if (box && budget) out.push(`Made on a ${budget} budget and earned ${box} at the box office.`);
  else if (box) out.push(`Earned ${box} at the box office.`);
  else if (budget) out.push(`Had a budget of ${budget}.`);
  const awards = nm(P.award), nAw = (c[P.award] || []).length, nNom = (c[P.nominated] || []).length;
  if (nAw > 3) out.push(`Won ${nAw} major awards, including ${list(awards, 2)}.`);
  else if (awards.length) out.push(`Won the ${list(awards)}.`);
  if (nNom > 1) out.push(`Was nominated for ${nNom} major awards.`);
  const series = nm(P.series); if (series.length) out.push(`Part of the ${series[0]} series.`);
  const prev = nm(P.follows), next = nm(P.followedBy);
  if (prev.length) out.push(`A follow-up to ${prev[0]}.`);
  if (next.length) out.push(`Followed by ${next[0]}.`);
  const adapted = nm(P.adapted); if (adapted.length) out.push(`Adapted into ${list(adapted, 2)}.`);
  const comp = nm(P.composer); if (comp.length && type !== "book") out.push(`The music is by ${list(comp, 2)}.`);
  const eng = nm(P.engine); if (eng.length && type === "game") out.push(`Built on the ${eng[0]} engine.`);
  const narr = nm(P.narrator); if (narr.length) out.push(`Narrated by ${list(narr, 2)}.`);
  if (type === "vinyl") {
    const prod = nm(P.producer); if (prod.length) out.push(`Produced by ${list(prod, 2)}.`);
    const at = nm(P.recordedAt); if (at.length) out.push(`Recorded at ${list(at, 2)}.`);
  }
  return out.slice(0, 8).map((x) => x.replace(/\bthe the\b/gi, "the"));
}

/* ---------- public API ---------- */
const norm = (t) => String(t || "").toLowerCase().replace(/^(the|a|an)\s+/, "").replace(/[^a-z0-9]+/g, " ").trim();
function pick(list, it) {
  if (!list?.length) return null;
  const n = norm(it.title);
  return list.find((r) => norm(r.title) === n && (!it.year || !r.year || r.year === it.year)) || list.find((r) => norm(r.title) === n) || list[0];
}

// Checks each key with one small request. Returns [[name, ok|false|null(not set), message]].
export async function testKeys(c) {
  const t = async (name, key, fn) => {
    if (!key) return [name, null, "Not added"];
    try { const msg = await fn(); return [name, true, msg]; }
    catch (e) { return [name, false, e.message || "Didn't work"]; }
  };
  const check = async (url, opts, ok) => {
    let r;
    try { r = await fetch(url, opts); } catch { throw new Error("Couldn't reach the site. Check your connection."); }
    if (r.status === 401 || r.status === 403) throw new Error("Key was refused. Check it's copied exactly, with no spaces.");
    if (!r.ok) throw new Error(`The site answered with an error (${r.status}). Try again later.`);
    return ok(await r.json());
  };
  const k = (s) => (s || "").trim();
  const tm = k(c.tmdb), bearer = tm.length > 60;
  return Promise.all([
    t("TMDB", tm, () => check(`https://api.themoviedb.org/3/movie/603?${bearer ? "" : "api_key=" + enc(tm)}`, { headers: bearer ? { Authorization: "Bearer " + tm } : {} },
      (d) => { if (!d.title) throw new Error("Unexpected answer"); return `Works: found "${d.title}"`; })),
    t("OMDb", k(c.omdb), () => check(`https://www.omdbapi.com/?apikey=${enc(k(c.omdb))}&i=tt0133093`, {},
      (d) => { if (d.Response === "False") throw new Error(/activate/i.test(d.Error || "") ? "Not activated yet. Tap the link in OMDb's email." : d.Error || "Key was refused"); return `Works: IMDb ${d.imdbRating} for "${d.Title}"`; })),
    t("RAWG", k(c.rawg), () => check(`https://api.rawg.io/api/games?key=${enc(k(c.rawg))}&search=halo%203&page_size=1`, {},
      (d) => { if (!d.results) throw new Error("Unexpected answer"); return `Works: found "${d.results[0]?.name || "a game"}"`; })),
    t("Discogs", k(c.discogs), () => check(`https://api.discogs.com/database/search?q=rumours&type=release&per_page=1&token=${enc(k(c.discogs))}`, {},
      (d) => { if (!d.results) throw new Error("Unexpected answer"); return `Works: found "${d.results[0]?.title || "a record"}"`; })),
    (async () => {
      if (!c.worker || !c.token) return ["eBay prices", null, "Needs the helper address and password"];
      try {
        const d = await ebayPrice({ type: "game", title: "Halo 3", platform: "Xbox 360" }, c);
        const u = d.used || d.new;
        return ["eBay prices", true, u ? `Works: Halo 3 (Xbox 360) is about $${u.typical.toFixed(2)}` : "Works, but no listings matched the test game"];
      } catch (e) {
        return ["eBay prices", false, /401|password/i.test(e.message) ? "Helper password doesn't match SYNC_TOKEN" : e.message];
      }
    })(),
    t("Comic Vine", k(c.cv), async () => { if (!c.worker) throw new Error("Needs the sync helper first (optional)"); return "Saved; it's checked through the helper when you search comics"; }),
  ]);
}

export async function search(type, q) {
  const a = available();
  const jobs = {
    movie: () => (a.movie ? searchTmdb("movie", q) : []),
    tv: () => (a.tv ? searchTmdb("tv", q) : []),
    game: () => (a.game ? searchRawg(q) : []),
    book: () => searchOpenLibrary(q, "book"),
    vinyl: () => searchVinyl(q),
    comic: () => (a.comicVine ? searchComicVine(q).catch(() => searchOpenLibrary(q, "comic")) : searchOpenLibrary(q, "comic")),
  };
  const types = type === "all" ? ["movie", "tv", "game", "book", "vinyl"] : [type];
  const res = await Promise.all(types.map((t) => Promise.resolve().then(jobs[t]).catch(() => [])));
  if (type !== "all") return res[0];
  const out = []; // interleave so each type shows near the top
  for (let i = 0; i < 8; i++) for (const r of res) if (r[i]) out.push(r[i]);
  return out;
}

/* ---------- eBay prices (through the helper) ---------- */
export async function ebayPrice(it, c = cfg) {
  if (!c.worker || !c.token) return null;
  const fmt = it.type === "movie" || it.type === "tv" ? (/blu|4k/i.test(it.format || "") ? (it.format === "4K UHD" ? "4K" : "Blu-ray") : "DVD") : "";
  const extra = { game: it.platform, movie: fmt, tv: fmt, book: (it.creator || "").split(",")[0], comic: "", vinyl: `${it.creator || ""} vinyl` }[it.type] || "";
  const q = it.type === "vinyl" ? `${it.creator || ""} ${it.title} vinyl` : `${it.title} ${extra || ""}`;
  const p = new URLSearchParams({ q: q.replace(/\s+/g, " ").trim(), title: it.title, type: it.type });
  const r = await fetch(c.worker.replace(/\/$/, "") + "/price?" + p, { headers: { Authorization: "Bearer " + c.token } });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || "price " + r.status);
  return d;
}

export async function enrich(it) {
  let r = null;
  if (it.type === "movie" || it.type === "tv") r = cfg.tmdb ? await enrichTmdb(it) : null;
  else if (it.type === "game") r = cfg.rawg ? await enrichRawg(it) : null;
  else if (it.type === "vinyl") r = await enrichVinyl(it);
  else if (it.type === "comic" && it.ref?.cv && cfg.cv && cfg.worker) r = await enrichComicVine(it);
  else r = await enrichBook(it);
  r = r || { info: { facts: [], links: [], sources: [] } };
  const hint = { movie: "film", tv: "TV series", game: "video game", book: "novel", comic: "comic", vinyl: "album" }[it.type];
  const w = await wiki(`${it.title} ${it.type === "vinyl" ? it.creator || "" : it.year || ""} ${hint}`).catch(() => null);
  const dyk = [...(r.info.dyk || [])];
  if (w) {
    if (!r.info.summary) r.info.summary = w.text;
    if (w.behind) r.info.behind = w.behind;
    r.info.links.push(["Wikipedia", w.url]); r.info.sources.push("Wikipedia");
    if (w.qid) { const f = await wikidataFacts(w.qid, it.type).catch(() => []); if (f.length) { dyk.unshift(...f); r.info.sources.push("Wikidata"); } }
  }
  r.info.dyk = [...new Set(dyk)].slice(0, 10);
  if (it.type === "movie" || it.type === "tv") {
    const q = `${it.title} ${it.format || "dvd"}`;
    r.info.links.push(["Market value", `https://www.ebay.com/sch/i.html?_nkw=${enc(q)}&LH_Sold=1&LH_Complete=1`]);
  }
  if (it.type === "comic") r.info.links.push(["Market value", `https://www.ebay.com/sch/i.html?_nkw=${enc(it.title)}&LH_Sold=1&LH_Complete=1`]);
  if (cfg.worker && cfg.token) {
    const pr = await ebayPrice({ ...it, format: it.format || r.format, creator: it.creator || r.creator }).catch(() => null);
    if (pr && (pr.used || pr.new)) { r.info.price = pr; r.info.sources.push("eBay"); }
  }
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
// Asks the helper which eBay listings carry this barcode, and takes the title most of them agree on.
async function ebayByBarcode(code) {
  const r = await fetch(cfg.worker.replace(/\/$/, "") + "/lookup?gtin=" + code, { headers: { Authorization: "Bearer " + cfg.token } });
  if (!r.ok) return null;
  const items = (await r.json()).items || [];
  if (!items.length) return null;
  const count = new Map();
  for (const it of items) { const k = cleanTitle(it.title).toLowerCase().split(" ").slice(0, 4).join(" "); count.set(k, (count.get(k) || 0) + 1); }
  const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const hit = items.find((it) => cleanTitle(it.title).toLowerCase().startsWith(best)) || items[0];
  return { title: hit.title, category: hit.category, images: hit.image ? [hit.image] : [] };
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
  const rec = await vinylByBarcode(code);
  if (rec) return rec;
  const d = await get(`https://api.upcitemdb.com/prod/trial/lookup?upc=${code}`, { proxy: true }).catch(() => null);
  let p = d?.items?.[0];
  if (!p && cfg.worker && cfg.token) p = await ebayByBarcode(code).catch(() => null); // older items the free database lacks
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
