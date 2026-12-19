import { TYPES, CONSOLES, migratePlatform, setConfig, available, search, testKeys, enrich, lookupBarcode, isIsbn } from "./sources.js";
import { startCamera, stopCamera, watchBarcodes, barcodeFromFile, frame, readCover, torchAvailable, setTorch } from "./scan.js";
import { syncNow } from "./sync.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const imgOk = (u) => typeof u === "string" && (/^https:\/\/[^\s"'<>]+$/.test(u) || /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(u));
const linkOk = (u) => typeof u === "string" && /^https:\/\/[^\s"'<>]+$/.test(u);
const uid = () => "i" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const color = (t) => `var(--${TYPES[t] ? t : "movie"})`;
const sortKey = (t) => String(t || "").toLowerCase().replace(/^(the|a|an)\s+/, "");
const norm = (t) => sortKey(t).replace(/[^a-z0-9]+/g, " ").trim();
const STATUS = ["Not started", "In progress", "Finished", "Wishlist"];

/* ---------- storage ---------- */
const LS = { items: "mc.items", cfg: "mc.cfg", tab: "mc.tab" };
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { toast("Storage is full. Copy a backup from Settings."); } };

let all = load(LS.items, []).map((i) => (i.platform ? { ...i, platform: migratePlatform(i.platform) } : i)); // includes deleted tombstones (for sync)
let con = load("mc.con", ""); // selected console in Games
let cfg = load(LS.cfg, {});
let tab = load(LS.tab, "all");
setConfig(cfg);
const live = () => all.filter((i) => !i.deleted);
const byId = (id) => all.find((i) => i.id === id && !i.deleted);

let syncT = null;
function commit() {
  save(LS.items, all);
  render();
  if (cfg.worker && cfg.token) { clearTimeout(syncT); syncT = setTimeout(doSync, 1500); }
}
function upsert(it) {
  it.updated = Date.now();
  const i = all.findIndex((x) => x.id === it.id);
  if (i >= 0) all[i] = it; else all.push(it);
  commit();
  return it;
}
function removeItem(id) {
  const it = byId(id); if (!it) return null;
  all = all.map((x) => (x.id === id ? { id, deleted: true, updated: Date.now() } : x));
  commit();
  return it;
}
async function doSync() {
  if (!cfg.worker || !cfg.token) return;
  try {
    const r = await syncNow(cfg, all, { tmdb: cfg.tmdb, omdb: cfg.omdb, rawg: cfg.rawg, cv: cfg.cv, discogs: cfg.discogs });
    all = r.items;
    if (r.settings) { for (const k of ["tmdb", "omdb", "rawg", "cv", "discogs"]) if (r.settings[k] && !cfg[k]) cfg[k] = r.settings[k]; save(LS.cfg, cfg); setConfig(cfg); }
    save(LS.items, all); render();
    $("syncState").textContent = "Synced " + new Date().toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  } catch (e) {
    $("syncState").textContent = "Sync failed. Check the helper address and password.";
  }
}

/* ---------- making items ---------- */
function makeItem(c) {
  const T = TYPES[c.type] || TYPES.book;
  return {
    id: uid(), added: Date.now(), type: TYPES[c.type] ? c.type : "book", title: String(c.title || "").slice(0, 200),
    creator: String(c.creator || "").slice(0, 200), year: String(c.year || "").replace(/\D/g, "").slice(0, 4),
    series: "", format: T.formats.includes(c.format) ? c.format : "", platform: T.platforms?.includes(c.platform) ? c.platform : "",
    status: "Not started", rating: 0, notes: "", cover: imgOk(c.cover) ? c.cover : "", ref: { ...(c.ref || {}) },
  };
}
function findDup(c) {
  return live().find((i) => (c.code && (i.ref?.upc === c.code || i.ref?.isbn === c.code)) ||
    (i.type === c.type && norm(i.title) === norm(c.title) && (!c.platform || !i.platform || i.platform === c.platform)));
}
const enriching = new Set();
let enrichQ = Promise.resolve();
function queueEnrich(id) {
  if (enriching.has(id)) return;
  enriching.add(id); renderOpenItem();
  enrichQ = enrichQ.then(async () => {
    const it = byId(id);
    if (!it) return enriching.delete(id);
    try {
      const r = await enrich(it);
      const cur = byId(id); if (!cur) return;
      const upd = { ...cur, info: r.info, ref: { ...cur.ref, ...(r.ref || {}) } };
      if (!cur.coverLocked && imgOk(r.cover) && (!cur.cover || !cur.cover.startsWith("data:"))) upd.cover = r.cover;
      if (!cur.creator && r.creator) upd.creator = r.creator.slice(0, 200);
      if (!cur.year && r.year) upd.year = r.year;
      if (r.type && r.type !== cur.type && !cur.typeLocked) upd.type = r.type;
      if (!cur.format && r.format && TYPES[upd.type].formats.includes(r.format)) upd.format = r.format;
      if (!cur.series && r.series) upd.series = r.series.slice(0, 200);
      enriching.delete(id); upsert(upd);
    } catch { enriching.delete(id); toast("Couldn't load details. Check your connection."); }
    renderOpenItem();
  });
}
function addCandidate(c, quiet) {
  const dup = findDup(c);
  if (dup) { if (!quiet) toast(`Already in your catalog: ${dup.title}`); return { dup }; }
  const it = upsert(makeItem(c));
  queueEnrich(it.id);
  if (!quiet) toast(`Added to ${TYPES[it.type].label}: ${it.title}`, "Undo", () => removeItem(it.id));
  return { it };
}

/* ---------- main view ---------- */
function filtered() {
  const q = norm($("q").value), st = $("st").value, so = $("sort").value;
  let r = live().filter((i) => (tab === "all" || i.type === tab) && (!st || i.status === st) && (tab !== "game" || !con || (con === "none" ? !i.platform : i.platform === con)));
  if (q) r = r.filter((i) => norm([i.title, i.creator, i.series, i.platform, i.format, i.notes, i.year].join(" ")).includes(q));
  const by = { added: (a, b) => (b.added || 0) - (a.added || 0), title: (a, b) => sortKey(a.title).localeCompare(sortKey(b.title)),
    year: (a, b) => (+b.year || 0) - (+a.year || 0), rating: (a, b) => (b.rating || 0) - (a.rating || 0) };
  return r.sort(by[so]);
}
function coverHTML(i, cls = "cv") {
  return imgOk(i.cover)
    ? `<div class="${cls}${i.type === "vinyl" ? " sq" : ""}" style="--c:${color(i.type)}"><img src="${esc(i.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.classList.add('ph');this.remove()"><span class="dot"></span><b></b></div>`
    : `<div class="${cls} ph${i.type === "vinyl" ? " sq" : ""}" style="--c:${color(i.type)}"><b>${esc(i.title)}</b></div>`;
}
function render() {
  const items = live(), owned = (t) => items.filter((i) => (t === "all" || i.type === t) && i.status !== "Wishlist").length;
  $("tabs").innerHTML = [["all", "All"], ...Object.entries(TYPES).map(([k, v]) => [k, v.label])].map(([k, l]) =>
    `<button class="chip" role="tab" type="button" data-k="${k}" aria-selected="${tab === k}">${k !== "all" ? `<i style="background:${color(k)}"></i>` : ""}${l} <span>${owned(k)}</span></button>`).join("");
  renderConsoles();
  const r = filtered();
  const total = r.reduce((s, i) => s + (i.status === "Wishlist" ? 0 : valueOf(i)), 0), priced = r.filter((i) => valueOf(i) && i.status !== "Wishlist").length;
  $("count").textContent = items.length ? `${r.length} ${r.length === 1 ? "item" : "items"}${total ? ` · worth about ${usd(total)} (${priced} priced, eBay)` : ""}` : "";
  if (!items.length) {
    $("grid").innerHTML = `<div class="empty"><h2>Start your catalog</h2><p>Scan a barcode or search by title, and covers and details fill in automatically.</p>
      <div class="row"><button class="btn pri" type="button" data-act="scan">Scan a barcode</button><button class="btn" type="button" data-act="add">Search by title</button></div>
      ${!cfg.tmdb || !cfg.rawg ? `<p class="hint">Add your free keys in <button class="link" type="button" data-act="settings">Settings</button> to turn on movies, TV and games.</p>` : ""}</div>`;
    return;
  }
  if (!r.length) { $("grid").innerHTML = `<div class="empty"><h2>Nothing matches</h2><p>Try another search or filter.</p></div>`; return; }
  const card = (i) => `<button class="card" type="button" data-id="${esc(i.id)}" aria-label="${esc(i.title)}">${coverHTML(i)}
    <span class="t">${esc(i.title)}</span><span class="m">${esc([i.platform || i.format, i.year].filter(Boolean).join(" · ") || TYPES[i.type].one)}${valueOf(i) ? ` · <b>${usd(valueOf(i))}</b>` : ""}${i.rating ? ` <span class="stars">${"★".repeat(i.rating)}</span>` : ""}</span></button>`;
  if (tab === "game" && !con) {
    // Group games under a heading for each console, in console order.
    const order = [...TYPES.game.platforms, ""];
    const groups = order.map((p) => [p, r.filter((i) => (i.platform || "") === p)]).filter(([, l]) => l.length);
    $("grid").innerHTML = groups.map(([p, l]) => `<h2 class="grp">${esc(p || "No console set")} <span>${l.length}</span></h2>${l.map(card).join("")}`).join("");
  } else $("grid").innerHTML = r.map(card).join("");
}
function renderConsoles() {
  const row = $("consoles");
  if (tab !== "game") { row.hidden = true; return; }
  const games = live().filter((i) => i.type === "game");
  const n = (p) => games.filter((i) => (p === "none" ? !i.platform : i.platform === p)).length;
  const chip = (k, l, c) => `<button class="chip" type="button" data-c="${esc(k)}" aria-pressed="${con === k}">${esc(l)} <span>${c}</span></button>`;
  const owned = TYPES.game.platforms.filter((p) => n(p) || p === con);
  row.hidden = false;
  row.innerHTML = chip("", "All consoles", games.length) + owned.map((p) => chip(p, p, n(p))).join("") + (n("none") ? chip("none", "No console set", n("none")) : "") +
    `<select id="conPick" aria-label="Show another console"><option value="">More consoles…</option>${CONSOLES.map(([m, l]) => `<optgroup label="${esc(m)}">${l.filter((p) => !n(p)).map((p) => `<option>${esc(p)}</option>`).join("")}</optgroup>`).join("")}</select>`;
}

/* ---------- prices ---------- */
const usd = (n) => "$" + (n >= 100 ? Math.round(n).toLocaleString("en-US") : n.toFixed(2));
function priceHTML(p) {
  if (!p || (!p.used && !p.new)) return "";
  const box = (label, s) => s ? `<div class="pbox"><small>${label}</small><b>${usd(s.typical)}</b><span>${usd(s.low)}–${usd(s.high)} · ${s.count} listing${s.count === 1 ? "" : "s"}</span></div>` : "";
  return `<div class="price">${box("Used", p.used)}${box("New / sealed", p.new)}
    <p>Typical current asking price on eBay${p.asOf ? ", " + esc(new Date(p.asOf + "T12:00").toLocaleDateString()) : ""}.${linkOk(p.url) ? ` <a href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">See listings ↗</a>` : ""}</p></div>`;
}
const valueOf = (i) => { const p = i.info?.price; const s = (/^(New|Sealed)/i.test(i.notes || "") ? p?.new : null) || p?.used || p?.new; return s?.typical || 0; };

/* ---------- item sheet ---------- */
let openId = null;
function openItem(id) { openId = id; renderOpenItem(true); $("itemDlg").open || $("itemDlg").showModal(); $("itemDlg").scrollTop = 0; }
function renderOpenItem(force) {
  if (!openId || (!force && !$("itemDlg").open)) return;
  const it = byId(openId); if (!it) { $("itemDlg").close(); return; }
  const T = TYPES[it.type], d = it.info || {}, busy = enriching.has(it.id);
  const sel = (id, opts, v) => `<select id="${id}">${["", ...opts].map((o) => `<option${o === v ? " selected" : ""} value="${esc(o)}">${esc(o || "—")}</option>`).join("")}</select>`;
  const facts = (d.facts || []).map(([k, v]) => `<div class="fact"><small>${esc(k)}</small><b>${esc(v)}</b></div>`).join("");
  const cast = (d.cast || []).map((c) => `<div>${imgOk(c.img) ? `<img src="${esc(c.img)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="ph"></span>`}<b>${esc(c.name)}</b>${c.role ? `<br><small>${esc(c.role)}</small>` : ""}</div>`).join("");
  const links = (d.links || []).filter(([, u]) => linkOk(u)).map(([l, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(l)} ↗</a>`).join("");
  $("itemBody").innerHTML = `
    <div class="sh-head"><span class="tag" style="--c:${color(it.type)}">${esc(T.one)}</span><button class="icon x" type="button" data-close aria-label="Close">×</button></div>
    <div class="it-top">${coverHTML(it)}<div><h2 id="itTitle">${esc(it.title)}</h2>
      <div class="it-meta">${esc([it.creator, it.year, it.platform, it.format].filter(Boolean).join(" · "))}</div>
      ${d.awards ? `<p class="it-meta">${esc(d.awards)}</p>` : ""}</div></div>
    ${priceHTML(d.price)}
    ${facts ? `<div class="facts">${facts}</div>` : ""}
    ${d.summary ? `<div class="it-sec"><h3>About</h3><p class="about">${esc(d.summary)}</p></div>` : ""}
    ${d.dyk?.length || d.behind ? `<div class="it-sec dyk"><h3>Did you know?</h3>${d.dyk?.length ? `<ul>${d.dyk.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
      ${d.behind ? `<h4>Behind the scenes</h4><p class="about">${esc(d.behind.text)}</p>` : ""}</div>` : ""}
    ${d.tracks?.length ? `<div class="it-sec"><h3>Tracklist</h3><ol class="tracks">${d.tracks.map((t) => `<li><span>${esc(t.pos)}</span><b>${esc(t.title)}</b><span>${esc(t.len)}</span></li>`).join("")}</ol></div>` : ""}
    ${cast ? `<div class="it-sec"><h3>Cast</h3><div class="cast">${cast}</div></div>` : ""}
    ${links ? `<div class="it-sec"><h3>More</h3><div class="links">${links}</div></div>` : ""}
    <div class="it-sec"><h3>My copy</h3></div>
    <div class="mine">
      <label>Status${sel("mStatus", STATUS, it.status)}</label>
      <label>Format${sel("mFmt", T.formats, it.format)}</label>
      ${T.platforms ? `<label>Platform${sel("mPlat", T.platforms, it.platform)}</label>` : ""}
      <label>My rating<div class="rate" id="mRate">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-r="${n}" class="${n <= (it.rating || 0) ? "on" : ""}" aria-label="${n} star${n > 1 ? "s" : ""}">★</button>`).join("")}</div></label>
      <label class="full">Notes<textarea id="mNotes" placeholder="Condition, edition, who borrowed it…">${esc(it.notes)}</textarea></label>
    </div>
    <div class="it-foot">
      ${busy ? `<span class="spin" aria-hidden="true"></span><span class="hint" style="margin:0">Getting cover and details…</span>` : `<button class="btn" type="button" id="mRefresh">${d.checked ? "Refresh details" : "Get details"}</button>`}
      <span class="sp"></span><button class="btn" type="button" id="mEdit">Edit</button>
    </div>
    ${d.sources?.length ? `<p class="src">From ${esc(d.sources.join(", "))}${d.checked ? ` · ${new Date(d.checked).toLocaleDateString()}` : ""}</p>` : ""}`;
}
$("itemDlg").addEventListener("change", (e) => {
  const it = byId(openId); if (!it) return;
  const map = { mStatus: "status", mFmt: "format", mPlat: "platform" };
  if (map[e.target.id]) upsert({ ...it, [map[e.target.id]]: e.target.value });
  if (e.target.id === "mNotes") upsert({ ...it, notes: e.target.value.slice(0, 2000) });
});
$("itemDlg").addEventListener("click", (e) => {
  const it = byId(openId); if (!it) return;
  const r = e.target.closest("[data-r]");
  if (r) { const n = +r.dataset.r; upsert({ ...it, rating: n === it.rating ? 0 : n }); renderOpenItem(); return; }
  if (e.target.id === "mRefresh") { queueEnrich(it.id); return; }
  if (e.target.id === "mEdit") openEdit(it);
});

/* ---------- edit ---------- */
let editId = null, editCover = null;
function fillEditType(t, it = {}) {
  const T = TYPES[t];
  $("eCreatorL").textContent = T.creator;
  $("eFmt").innerHTML = ["", ...T.formats].map((f) => `<option${f === it.format ? " selected" : ""}>${esc(f)}</option>`).join("");
  $("ePlatW").hidden = !T.platforms;
  $("ePlat").innerHTML = ["", ...(T.platforms || [])].map((f) => `<option${f === it.platform ? " selected" : ""}>${esc(f)}</option>`).join("");
}
function openEdit(it) {
  editId = it?.id || null; editCover = null;
  const t = it?.type || (tab !== "all" ? tab : "movie");
  $("edTitle").textContent = it ? "Edit" : "Add by hand";
  $("eType").innerHTML = Object.entries(TYPES).map(([k, v]) => `<option value="${k}"${k === t ? " selected" : ""}>${v.one}</option>`).join("");
  fillEditType(t, it || {});
  $("eTitle").value = it?.title || ""; $("eCreator").value = it?.creator || ""; $("eYear").value = it?.year || "";
  $("eSeries").value = it?.series || ""; $("eCover").value = it?.cover?.startsWith("https") ? it.cover : "";
  $("eDel").hidden = !it;
  $("editDlg").showModal();
}
$("eType").addEventListener("change", () => fillEditType($("eType").value, { format: $("eFmt").value, platform: $("ePlat").value }));
$("eCoverFile").addEventListener("change", async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  try {
    const bmp = await createImageBitmap(f), k = Math.min(1, 600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    editCover = c.toDataURL("image/jpeg", 0.8); $("eCover").value = ""; toast("Photo set as cover. Save to keep it.");
  } catch { toast("Couldn't use that photo"); }
});
$("editForm").addEventListener("submit", (e) => {
  e.preventDefault();
  const title = $("eTitle").value.trim(); if (!title) return;
  const old = editId ? byId(editId) : null, type = $("eType").value;
  const url = $("eCover").value.trim();
  const cover = editCover || (imgOk(url) ? url : old?.cover || "");
  const base = old || makeItem({ type, title });
  const it = { ...base, type, title, creator: $("eCreator").value.trim(), year: $("eYear").value.replace(/\D/g, "").slice(0, 4),
    series: $("eSeries").value.trim(), format: $("eFmt").value, platform: TYPES[type].platforms ? $("ePlat").value : "", cover,
    coverLocked: !!(editCover || (url && url !== old?.cover)) || old?.coverLocked, typeLocked: old ? old.typeLocked || type !== old.type : true };
  if (old && (old.title !== title || old.type !== type)) it.ref = {};
  upsert(it); $("editDlg").close();
  if (!old || old.title !== title || old.type !== type) queueEnrich(it.id);
  if (!old) { $("addDlg").close(); openItem(it.id); }
  else renderOpenItem();
});
$("eDel").addEventListener("click", () => {
  const it = removeItem(editId); $("editDlg").close(); $("itemDlg").close();
  if (it) toast(`Deleted ${it.title}`, "Undo", () => { all = all.filter((x) => x.id !== it.id); upsert(it); });
});

/* ---------- add by search ---------- */
let addType = "all", results = [];
function renderAddTypes() {
  const a = available();
  $("addTypes").innerHTML = [["all", "Everything"], ...Object.entries(TYPES).map(([k, v]) => [k, v.label])].map(([k, l]) =>
    `<button class="chip" type="button" data-t="${k}" aria-pressed="${k === addType}">${k !== "all" ? `<i style="background:${color(k)}"></i>` : ""}${l}${k !== "all" && !a[k] ? " <span>needs key</span>" : ""}</button>`).join("");
}
function openAdd(q = "") {
  renderAddTypes(); $("addQ").value = q; $("results").innerHTML = "";
  $("addMsg").textContent = "Tap a result to add it. It goes in the right section by itself.";
  $("addDlg").showModal();
  if (q) runSearch(); else setTimeout(() => $("addQ").focus(), 50);
}
async function runSearch() {
  const q = $("addQ").value.trim(); if (!q) return;
  if (addType !== "all" && !available()[addType]) { $("addMsg").textContent = `Searching ${TYPES[addType].label.toLowerCase()} needs a free key. Add it in Settings.`; return; }
  $("addMsg").innerHTML = `<span class="spin" style="display:inline-block;vertical-align:middle"></span> Searching…`;
  results = await search(isIsbn(q.replace(/[-\s]/g, "")) ? "book" : addType, q).catch(() => []);
  showResults();
}
function showResults(msg = "Tap the right one to add it.") {
  if (!results.length) { $("addMsg").textContent = "No results. Try fewer words, or pick a type above."; $("results").innerHTML = ""; return; }
  $("addMsg").textContent = msg;
  $("results").innerHTML = results.map((r, k) => `<li><button type="button" data-k="${k}">${imgOk(r.cover) ? `<img src="${esc(r.cover)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `<span class="ph"></span>`}
    <span class="tx"><span class="tag" style="--c:${color(r.type)}">${esc(TYPES[r.type].one)}</span><b>${esc(r.title)}</b>${r.year ? ` (${esc(r.year)})` : ""}<small>${esc(r.sub || r.creator || "")}</small></span></button></li>`).join("");
}
$("addForm").addEventListener("submit", (e) => { e.preventDefault(); runSearch(); });
$("addTypes").addEventListener("click", (e) => { const b = e.target.closest("[data-t]"); if (!b) return; addType = b.dataset.t; renderAddTypes(); runSearch(); });
$("results").addEventListener("click", (e) => {
  const b = e.target.closest("[data-k]"); if (!b) return;
  const c = results[+b.dataset.k], r = addCandidate(c);
  if (r.it || r.dup) { $("addDlg").close(); openItem((r.it || r.dup).id); }
});
$("manualBtn").addEventListener("click", () => { openEdit(null); $("eTitle").value = $("addQ").value; });

/* ---------- scanning ---------- */
let mode = "barcode", seen = new Map(), scanning = false;
const video = $("video");
async function openScan() {
  $("scanLog").innerHTML = ""; seen.clear();
  $("scanDlg").showModal(); setMode(mode);
}
async function setMode(m) {
  mode = m;
  document.querySelectorAll("#scanDlg .seg button").forEach((b) => b.setAttribute("aria-selected", b.dataset.mode === m));
  $("aim").className = "aim" + (m === "cover" ? " cover" : "");
  $("snapBtn").hidden = m !== "cover";
  $("codeForm").hidden = m !== "barcode";
  $("scanHint").textContent = m === "barcode" ? "Point at the barcode on the back. Items are added as they're scanned. Keep going."
    : "Fill the white box with the whole front cover, title and art, then tap Read cover. The words find matches and the art helps pick the right one.";
  $("camMsg").textContent = "Starting camera…";
  try {
    await startCamera(video); $("camMsg").textContent = "";
    $("torchBtn").hidden = !torchAvailable(); $("torchBtn").setAttribute("aria-pressed", "false");
    if (m === "barcode") { scanning = true; await watchBarcodes(video, onCode); }
  } catch (e) {
    $("camMsg").textContent = !window.Capacitor && location.protocol !== "https:" && location.hostname !== "localhost" ? "The camera needs the app's https address." : "Camera unavailable. Allow camera access, or use a photo.";
  }
}
function closeScan() { scanning = false; stopCamera(video); }
$("scanDlg").addEventListener("close", closeScan);
document.querySelector("#scanDlg .seg").addEventListener("click", (e) => { const b = e.target.closest("[data-mode]"); if (b && b.dataset.mode !== mode) { stopCamera(video); setMode(b.dataset.mode); } });

function logRow(html) { const li = document.createElement("li"); li.innerHTML = html; $("scanLog").prepend(li); return li; }
async function onCode(code) {
  code = String(code).trim();
  const last = seen.get(code); if (last && Date.now() - last < 8000) return;
  seen.set(code, Date.now());
  $("aim").classList.add("hit"); setTimeout(() => $("aim").classList.remove("hit"), 600);
  navigator.vibrate?.(60);
  const li = logRow(`<span class="spin"></span><span class="tx">Looking up ${esc(code)}…</span>`);
  let c = null;
  try { c = await lookupBarcode(code); } catch {}
  if (!c) { li.innerHTML = `<span class="ph"></span><span class="tx">No match for ${esc(code)}<small>Try Cover text, or search by title.</small></span><button class="btn" type="button" data-search="">Search</button>`; return; }
  if (c.unknown) { li.innerHTML = `<span class="ph"></span><span class="tx">${esc(c.title)}<small>Not sure what kind of item this is.</small></span><button class="btn" type="button" data-search="${esc(c.title)}">Pick</button>`; return; }
  const r = addCandidate(c, true), it = r.it || r.dup;
  li.innerHTML = `${imgOk(it.cover) ? `<img src="${esc(it.cover)}" alt="" referrerpolicy="no-referrer">` : `<span class="ph"></span>`}<span class="tx"><span class="tag" style="--c:${color(it.type)}">${esc(TYPES[it.type].one)}</span><b>${esc(it.title)}</b>
    <small>${r.dup ? "Already in your catalog" : `Added to ${esc(TYPES[it.type].label)}`}</small></span>${r.it ? `<button class="btn" type="button" data-undo="${esc(it.id)}">Undo</button>` : ""}`;
}
$("scanLog").addEventListener("click", (e) => {
  const u = e.target.closest("[data-undo]");
  if (u) { removeItem(u.dataset.undo); u.closest("li").querySelector("small").textContent = "Removed"; u.remove(); return; }
  const s = e.target.closest("[data-search]");
  if (s) { $("scanDlg").close(); openAdd(s.dataset.search); }
});
$("codeForm").addEventListener("submit", (e) => { e.preventDefault(); const v = $("codeIn").value.replace(/[^\dXx]/g, ""); if (v.length >= 8) { $("codeIn").value = ""; onCode(v); } });
// Which part of the camera picture is inside the white box (as fractions of the video).
function aimCrop() {
  const v = video.getBoundingClientRect(), a = $("aim").getBoundingClientRect(), vw = video.videoWidth, vh = video.videoHeight;
  if (!vw || !v.width) return null;
  const s = Math.max(v.width / vw, v.height / vh); // object-fit: cover
  const ox = (vw * s - v.width) / 2, oy = (vh * s - v.height) / 2;
  const x = (a.left - v.left + ox) / s / vw, y = (a.top - v.top + oy) / s / vh;
  const w = a.width / s / vw, h = a.height / s / vh;
  const c = (n) => Math.max(0, Math.min(1, n));
  return { x: c(x), y: c(y), w: Math.min(w, 1 - c(x)), h: Math.min(h, 1 - c(y)) };
}
// Close words still count, so a slightly garbled read ("HAL0", "Combat Evolvd") still matches.
function near(a, b) {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1 || a.length < 4) return false;
  let i = 0, j = 0, d = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++d > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return d + (a.length - i) + (b.length - j) <= 1;
}
function scoreTitle(title, words) {
  const t = norm(title).split(" ").filter((w) => w.length >= 2 && !["the", "of", "and", "a", "an"].includes(w));
  if (!t.length) return 0;
  const hit = t.filter((w) => words.some((x) => near(w, x.replace(/'/g, "")))).length;
  return hit / t.length + hit * 0.15;
}
/* Cover art matching: a small "fingerprint" of a picture (rough shapes in gray, plus its mix of colors),
   compared with the cover pictures of the possible matches. */
function artSig(src, crop) {
  const sw = src.videoWidth || src.width, sh = src.videoHeight || src.height;
  const [x, y, w, h] = crop ? [crop.x * sw, crop.y * sh, crop.w * sw, crop.h * sh] : [0, 0, sw, sh];
  const c = document.createElement("canvas"); c.width = 18; c.height = 24;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(src, x, y, w, h, 0, 0, 18, 24);
  const d = g.getImageData(0, 0, 18, 24).data, gray = [], hist = new Float32Array(64);
  for (let i = 0; i < d.length; i += 4) {
    gray.push(d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114);
    hist[(d[i] >> 6) * 16 + (d[i + 1] >> 6) * 4 + (d[i + 2] >> 6)]++;
  }
  const m = gray.reduce((a, b) => a + b, 0) / gray.length;
  const sd = Math.sqrt(gray.reduce((a, b) => a + (b - m) ** 2, 0) / gray.length) || 1;
  return { gray: gray.map((v) => (v - m) / sd), hist: hist.map((v) => v / gray.length) };
}
function artSim(a, b) {
  let ncc = 0, hi = 0;
  for (let i = 0; i < a.gray.length; i++) ncc += a.gray[i] * b.gray[i];
  for (let i = 0; i < 64; i++) hi += Math.min(a.hist[i], b.hist[i]);
  return 0.6 * ((ncc / a.gray.length + 1) / 2) + 0.4 * hi; // 0 (nothing alike) to 1 (same picture)
}
async function coverSig(url) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 5000);
  try {
    const r = await fetch(url, { mode: "cors", signal: ctl.signal });
    if (!r.ok) return null;
    const bmp = await createImageBitmap(await r.blob());
    const s = artSig(bmp); bmp.close?.(); return s;
  } catch { return null; } finally { clearTimeout(t); }
}

async function coverToSearch(img, crop) {
  $("camMsg").textContent = "Reading cover… (first time takes a bit longer)";
  try {
    const r = await readCover(img, (p) => ($("camMsg").textContent = `Reading cover… ${Math.round(p * 100)}%`), crop);
    $("camMsg").textContent = "";
    if (!r.phrase) { $("camMsg").textContent = "Couldn't read a title. Fill the box with the cover, in good light."; return; }
    $("scanDlg").close();
    openAdd(""); $("addQ").value = r.phrase;
    $("addMsg").innerHTML = `<span class="spin" style="display:inline-block;vertical-align:middle"></span> Matching the cover…`;
    // Search with several readings of the cover, then rank every result by how many of its words were on the cover.
    const lists = await Promise.all(r.candidates.slice(0, 4).map((q) => search(addType, q).catch(() => [])));
    const seen = new Set(), all = [];
    for (const l of lists) for (const x of l) { const k = x.type + "|" + norm(x.title) + "|" + x.year; if (!seen.has(k)) { seen.add(k); all.push(x); } }
    all.forEach((x, i) => (x._s = scoreTitle(x.title, r.words) - i * 0.001));
    results = all.filter((x) => x._s > 0.2).sort((a, b) => b._s - a._s).slice(0, 12);
    if (!results.length) results = all.slice(0, 8);
    // Then let the artwork break ties: compare your photo with each match's cover picture.
    $("addMsg").innerHTML = `<span class="spin" style="display:inline-block;vertical-align:middle"></span> Comparing cover art…`;
    try {
      const mine = artSig(img, crop);
      const sigs = await Promise.all(results.map((x) => (imgOk(x.cover) && x.cover.startsWith("https") ? coverSig(x.cover) : null)));
      results.forEach((x, i) => { x._art = sigs[i] ? artSim(mine, sigs[i]) : 0.5; x._s += (x._art - 0.5) * 1.2; });
      results.sort((a, b) => b._s - a._s);
    } catch {}
    showResults(results.length ? "Best matches for your cover first. Tap the right one, or fix the words above and search." : "");
  } catch { $("camMsg").textContent = "Couldn't read the cover. Try again or search by title."; }
}
$("snapBtn").addEventListener("click", () => { if (video.readyState >= 2) coverToSearch(frame(video), aimCrop()); });
$("torchBtn").addEventListener("click", async () => {
  const on = $("torchBtn").getAttribute("aria-pressed") !== "true";
  if (await setTorch(on)) $("torchBtn").setAttribute("aria-pressed", on);
});
$("scanFile").addEventListener("change", async (e) => {
  const f = e.target.files[0]; e.target.value = ""; if (!f) return;
  if (mode === "barcode") {
    const code = await barcodeFromFile(f).catch(() => "");
    if (code) onCode(code); else logRow(`<span class="ph"></span><span class="tx">No barcode found in that photo<small>Fill the photo with the barcode, hold steady, and avoid glare. Or type the numbers under the barcode below.</small></span>`);
  } else { try { coverToSearch(await createImageBitmap(f), null); } catch { $("camMsg").textContent = "Couldn't open that photo."; } }
});

/* ---------- settings & backup ---------- */
const KEYS = { kTmdb: "tmdb", kOmdb: "omdb", kRawg: "rawg", kCv: "cv", kDiscogs: "discogs", kWorker: "worker", kToken: "token" };
function openSettings() {
  for (const [id, k] of Object.entries(KEYS)) $(id).value = cfg[k] || "";
  $("bk").value = "";
  $("setDlg").showModal();
}
$("testBtn").addEventListener("click", async () => {
  const c = {}; for (const [id, k] of Object.entries(KEYS)) c[k] = $(id).value.trim();
  $("testOut").innerHTML = `<li><span class="spin"></span> Checking each key…</li>`;
  const res = await testKeys(c);
  $("testOut").innerHTML = res.map(([n, ok, msg]) => `<li class="${ok ? "ok" : ok === false ? "bad" : "skip"}"><b>${ok ? "✓" : ok === false ? "✕" : "–"} ${esc(n)}</b> ${esc(msg)}</li>`).join("");
});
$("priceAll").addEventListener("click", () => {
  if (!cfg.worker || !cfg.token) return toast("Set up the helper first, then Save");
  const l = live(); l.forEach((i) => queueEnrich(i.id));
  toast(`Updating ${l.length} item${l.length === 1 ? "" : "s"}. This runs in the background.`);
});
$("setForm").addEventListener("submit", (e) => {
  e.preventDefault();
  for (const [id, k] of Object.entries(KEYS)) cfg[k] = $(id).value.trim();
  if (cfg.worker && !/^https:\/\//.test(cfg.worker)) cfg.worker = "https://" + cfg.worker.replace(/^\w+:\/\//, "");
  save(LS.cfg, cfg); setConfig(cfg); render();
  toast("Settings saved");
  if (cfg.worker && cfg.token) { doSync(); live().filter((i) => !i.info?.price).forEach((i) => queueEnrich(i.id)); }
});
function backupText() { return JSON.stringify(live().map(({ updated, ...r }) => r)); }
$("bkCopy").addEventListener("click", async () => {
  $("bk").value = backupText();
  try { await navigator.clipboard.writeText($("bk").value); toast(`Backup of ${live().length} items copied`); }
  catch { $("bk").select(); toast("Select all the text and copy it"); }
});
$("bkImp").addEventListener("click", () => {
  let arr; try { arr = JSON.parse($("bk").value); } catch { return toast("That text isn't a valid backup"); }
  if (!Array.isArray(arr)) return toast("That text isn't a valid backup");
  let n = 0;
  for (const r of arr) {
    if (!r || !r.title || !TYPES[r.type]) continue;
    const it = { ...makeItem(r), id: String(r.id || uid()), added: +r.added || Date.now(), series: String(r.series || ""),
      status: STATUS.includes(r.status) ? r.status : "Not started", rating: Math.max(0, Math.min(5, +r.rating || 0)), notes: String(r.notes || "").slice(0, 2000),
      cover: imgOk(r.cover) ? r.cover : "", ref: r.ref && typeof r.ref === "object" ? r.ref : {}, coverLocked: !!r.coverLocked, typeLocked: !!r.typeLocked,
      updated: Date.now() };
    if (r.info?.facts) it.info = r.info; // only the new app's details format
    const i = all.findIndex((x) => x.id === it.id); if (i >= 0) all[i] = it; else all.push(it);
    n++;
  }
  save(LS.items, all); commit();
  toast(`Imported ${n} item${n === 1 ? "" : "s"}. Getting covers…`);
  for (const it of live()) if (!it.info?.checked) queueEnrich(it.id);
});

/* ---------- toast ---------- */
let toastT, toastFn;
function toast(msg, act = "", fn = null) {
  $("toastMsg").textContent = msg; $("toastAct").textContent = act; toastFn = fn;
  $("toast").hidden = false; clearTimeout(toastT); toastT = setTimeout(() => ($("toast").hidden = true), act ? 6000 : 2800);
}
$("toastAct").addEventListener("click", () => { toastFn?.(); toastFn = null; $("toast").hidden = true; });

/* ---------- wiring ---------- */
$("tabs").addEventListener("click", (e) => { const b = e.target.closest("[data-k]"); if (!b) return; tab = b.dataset.k; save(LS.tab, tab); render(); });
const setCon = (c) => { con = c; save("mc.con", con); render(); };
$("consoles").addEventListener("click", (e) => { const b = e.target.closest("[data-c]"); if (b) setCon(b.dataset.c === con ? "" : b.dataset.c); });
$("consoles").addEventListener("change", (e) => { if (e.target.id === "conPick" && e.target.value) setCon(e.target.value); });
$("grid").addEventListener("click", (e) => {
  const a = e.target.closest("[data-act]");
  if (a) return a.dataset.act === "scan" ? openScan() : a.dataset.act === "add" ? openAdd() : openSettings();
  const c = e.target.closest("[data-id]"); if (c) openItem(c.dataset.id);
});
$("scanBtn").addEventListener("click", openScan);
$("addBtn").addEventListener("click", () => openAdd());
$("setBtn").addEventListener("click", openSettings);
for (const id of ["q", "st", "sort"]) $(id).addEventListener("input", render);
document.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) e.target.closest("dialog")?.close(); });
for (const d of document.querySelectorAll("dialog")) d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
$("itemDlg").addEventListener("close", () => (openId = null));
window.addEventListener("storage", (e) => { if (e.key === LS.items) { all = load(LS.items, []); render(); } });

render();
if (cfg.worker && cfg.token) doSync();
if ("serviceWorker" in navigator && location.protocol === "https:" && !window.Capacitor?.isNativePlatform?.()) navigator.serviceWorker.register("sw.js").catch(() => {});
