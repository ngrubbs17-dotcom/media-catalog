// Camera, barcode reading and cover-text reading (OCR). Everything runs on the device.

const ZXING = "https://cdn.jsdelivr.net/npm/@zxing/library@0.21.3/umd/index.min.js";
const TESS = "https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js";
const FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e"];

const loaded = {};
function loadScript(src) {
  return (loaded[src] ||= new Promise((ok, no) => {
    const s = document.createElement("script");
    s.src = src; s.onload = ok; s.onerror = () => { delete loaded[src]; no(new Error("load " + src)); };
    document.head.appendChild(s);
  }));
}

let stream = null, timer = null, detector = null;

async function nativeDetector() {
  if (detector !== null) return detector;
  try {
    if ("BarcodeDetector" in window) {
      const ok = await BarcodeDetector.getSupportedFormats();
      const f = FORMATS.filter((x) => ok.includes(x));
      if (f.length) return (detector = new BarcodeDetector({ formats: f }));
    }
  } catch {}
  return (detector = false);
}

export async function startCamera(video) {
  stopCamera(video);
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("no-camera");
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
  video.srcObject = stream;
  await video.play().catch(() => {});
  // Ask for continuous focus where the phone allows it (helps with close-up barcodes).
  try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ focusMode: "continuous" }] }); } catch {}
}

export function torchAvailable() {
  try { return !!stream?.getVideoTracks()[0]?.getCapabilities?.().torch; } catch { return false; }
}
export async function setTorch(on) {
  try { await stream.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: on }] }); return true; } catch { return false; }
}

export function stopCamera(video) {
  clearInterval(timer); timer = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  if (video) video.srcObject = null;
}

// ZXing (used on iPhone and other browsers without a built-in barcode reader).
let zr = null;
async function zxing() {
  await loadScript(ZXING);
  const Z = window.ZXing;
  if (!zr) {
    zr = new Z.MultiFormatReader();
    zr.setHints(new Map([
      [Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E]],
      [Z.DecodeHintType.TRY_HARDER, true],
    ]));
  }
  return Z;
}
const work = document.createElement("canvas");
// Draws part of a source onto the work canvas (optionally turned 90°) and tries to read a barcode.
// band/width: how much of the height/width to keep, centered. max: longest side after scaling.
function tryRead(Z, src, sw, sh, { band = 1, width = 1, rotate = false, max = 1280, global = false } = {}) {
  const cw = sw * width, ch = sh * band, x = (sw - cw) / 2, y = (sh - ch) / 2, k = Math.min(1, max / Math.max(cw, ch));
  const w = Math.max(1, Math.round(cw * k)), h = Math.max(1, Math.round(ch * k));
  work.width = rotate ? h : w; work.height = rotate ? w : h;
  const g = work.getContext("2d", { willReadFrequently: true });
  g.save();
  if (rotate) { g.translate(h, 0); g.rotate(Math.PI / 2); }
  g.drawImage(src, x, y, cw, ch, 0, 0, w, h);
  g.restore();
  try {
    const lum = new Z.HTMLCanvasElementLuminanceSource(work);
    const bmp = new Z.BinaryBitmap(global ? new Z.GlobalHistogramBinarizer(lum) : new Z.HybridBinarizer(lum));
    return zr.decodeWithState(bmp).getText();
  } catch { return ""; }
}
// Live camera passes, tried in turn: middle strip, zoomed-in center at full detail (small barcodes),
// whole frame, sideways, and a second way of separating black from white (faded or glossy labels).
const LIVE = [{ band: 0.5 }, { band: 0.35, width: 0.6, max: 2000 }, { max: 960 }, { rotate: true, max: 960 }, { band: 0.5, global: true },
  { band: 0.25, width: 0.45, max: 2000 }, { rotate: true, band: 0.6, width: 0.6, max: 1600 }];
// Photo passes: the same idea, at higher detail, plus the four quarters of the picture.
const PHOTO = [{ max: 1800 }, { band: 0.5, max: 2400 }, { band: 0.4, width: 0.6, max: 2400 }, { rotate: true, max: 1800 }, { max: 1800, global: true },
  { band: 0.3, width: 0.45, max: 2400 }, { max: 900 }, { rotate: true, band: 0.6, width: 0.6, max: 2400 }];

// Calls onCode(code) for every barcode seen; the caller ignores repeats.
export async function watchBarcodes(video, onCode) {
  const det = await nativeDetector();
  let busy = false;
  if (det) {
    timer = setInterval(async () => {
      if (busy || video.readyState < 2) return;
      busy = true;
      try { const r = await det.detect(video); if (r[0]?.rawValue) onCode(r[0].rawValue); } catch {}
      busy = false;
    }, 250);
    return;
  }
  const Z = await zxing();
  let n = 0;
  timer = setInterval(() => {
    if (busy || video.readyState < 2 || !video.videoWidth) return;
    busy = true;
    const code = tryRead(Z, video, video.videoWidth, video.videoHeight, LIVE[n++ % LIVE.length]);
    busy = false;
    if (code) onCode(code);
  }, 140);
}

export async function barcodeFromFile(file) {
  const det = await nativeDetector();
  const bmp = await createImageBitmap(file);
  try {
    if (det) {
      const r = await det.detect(bmp).catch(() => []);
      if (r[0]?.rawValue) return r[0].rawValue;
    }
    const Z = await zxing();
    for (const o of PHOTO) { const c = tryRead(Z, bmp, bmp.width, bmp.height, o); if (c) return c; }
    // Quarters, for a small barcode off to one side.
    const W = bmp.width, H = bmp.height;
    for (const [qx, qy] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]]) {
      const c = document.createElement("canvas"); c.width = Math.round(W / 2); c.height = Math.round(H / 2);
      c.getContext("2d").drawImage(bmp, qx * W / 2, qy * H / 2, W / 2, H / 2, 0, 0, c.width, c.height);
      for (const o of [{ max: 2000 }, { rotate: true, max: 2000 }]) { const r = tryRead(Z, c, c.width, c.height, o); if (r) return r; }
    }
    return "";
  } finally { bmp.close?.(); }
}

export function frame(video) {
  const c = document.createElement("canvas");
  c.width = video.videoWidth; c.height = video.videoHeight;
  c.getContext("2d").drawImage(video, 0, 0);
  return c;
}

let tess = null;
// Cleans up a cover picture for reading: crop, enlarge, grayscale, stretch contrast. Returns [normal, inverted].
function prepCover(src, crop) {
  const sw = src.videoWidth || src.width, sh = src.videoHeight || src.height;
  const [cx, cy, cw, ch] = crop ? [crop.x * sw, crop.y * sh, crop.w * sw, crop.h * sh] : [0, 0, sw, sh];
  const k = Math.min(2.5, 1800 / Math.max(cw, ch));
  const w = Math.round(cw * k), h = Math.round(ch * k);
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(src, cx, cy, cw, ch, 0, 0, w, h);
  const im = g.getImageData(0, 0, w, h), d = im.data, hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) { const v = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0; d[i] = v; hist[v]++; }
  // Stretch so the darkest 2% is black and the brightest 2% is white.
  const n = w * h; let lo = 0, hi = 255, acc = 0;
  while (lo < 255 && (acc += hist[lo]) < n * 0.02) lo++;
  acc = 0; while (hi > 0 && (acc += hist[hi]) < n * 0.02) hi--;
  const span = Math.max(1, hi - lo);
  const inv = new ImageData(w, h);
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / span)) | 0;
    d[i] = d[i + 1] = d[i + 2] = v;
    inv.data[i] = inv.data[i + 1] = inv.data[i + 2] = 255 - v; inv.data[i + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  const c2 = document.createElement("canvas"); c2.width = w; c2.height = h; c2.getContext("2d").putImageData(inv, 0, 0);
  return [c, c2];
}
const JUNKWORDS = new Set(["the", "and", "for", "with", "rated", "esrb", "teen", "mature", "everyone", "only", "edition", "game", "games", "dvd", "blu", "ray",
  "playstation", "xbox", "nintendo", "wii", "pc", "dolby", "digital", "widescreen", "ultra", "disc", "includes", "new", "bonus", "content", "online", "live"]);

// Reads the text on a cover. Returns search phrases (best first) and the words seen, for matching titles.
export async function readCover(image, onProgress, crop = null) {
  await loadScript(TESS);
  let job = 0;
  if (!tess) {
    tess = await window.Tesseract.createWorker("eng", 1, { logger: (m) => m.status === "recognizing text" && onProgress?.((job + m.progress) / 2) });
    await tess.setParameters({ tessedit_pageseg_mode: "11" }); // sparse text: titles scattered over artwork
  }
  const pics = prepCover(image, crop);
  const lines = [], words = new Map();
  for (const pic of pics) {
    const { data } = await tess.recognize(pic);
    job++;
    for (const l of data.lines || []) {
      const ws = (l.words || []).filter((w) => w.confidence > 45 && /\p{L}{2,}|\p{N}/u.test(w.text));
      const t = ws.map((w) => w.text).join(" ").replace(/[^\p{L}\p{N}'&:!? -]/gu, " ").replace(/\s+/g, " ").trim();
      if ((t.match(/\p{L}/gu) || []).length < 3) continue;
      const conf = ws.reduce((s, w) => s + w.confidence, 0) / (ws.length || 1);
      lines.push({ t, h: l.bbox.y1 - l.bbox.y0, conf });
      for (const w of ws) {
        const k = w.text.toLowerCase().replace(/[^a-z0-9']/g, "");
        if (k.length >= 2 && !JUNKWORDS.has(k)) words.set(k, Math.max(words.get(k) || 0, w.confidence));
      }
    }
  }
  // Biggest, most confident text first: on a cover that's usually the title.
  lines.sort((a, b) => b.h * (b.conf / 100) - a.h * (a.conf / 100));
  const seen = new Set(), cands = [];
  for (const l of lines) {
    const t = l.t.split(" ").filter((w) => !JUNKWORDS.has(w.toLowerCase())).join(" ");
    const key = t.toLowerCase();
    if (t.length < 3 || seen.has(key)) continue;
    seen.add(key); cands.push(t.slice(0, 60));
  }
  const top = cands.slice(0, 4);
  if (top.length >= 2) top.splice(1, 0, `${top[0]} ${top[1]}`.slice(0, 80)); // title split over two lines
  return { phrase: top[0] || "", candidates: [...new Set(top)].slice(0, 5), words: [...words.keys()] };
}
