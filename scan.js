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
function tryRead(Z, src, sw, sh, { band = 1, rotate = false, max = 1280 } = {}) {
  const cropH = sh * band, y = (sh - cropH) / 2, k = Math.min(1, max / sw);
  const w = Math.round(sw * k), h = Math.round(cropH * k);
  work.width = rotate ? h : w; work.height = rotate ? w : h;
  const g = work.getContext("2d", { willReadFrequently: true });
  g.save();
  if (rotate) { g.translate(h, 0); g.rotate(Math.PI / 2); }
  g.drawImage(src, 0, y, sw, cropH, 0, 0, w, h);
  g.restore();
  try {
    const bmp = new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.HTMLCanvasElementLuminanceSource(work)));
    return zr.decodeWithState(bmp).getText();
  } catch { return ""; }
}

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
    const vw = video.videoWidth, vh = video.videoHeight;
    // Alternate between the middle band, the whole frame, and the frame turned sideways.
    const pass = n++ % 3;
    const code = pass === 0 ? tryRead(Z, video, vw, vh, { band: 0.5 })
      : pass === 1 ? tryRead(Z, video, vw, vh, { band: 1, max: 960 })
      : tryRead(Z, video, vw, vh, { band: 1, rotate: true, max: 960 });
    busy = false;
    if (code) onCode(code);
  }, 180);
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
    for (const o of [{ band: 1, max: 1600 }, { band: 0.5, max: 1600 }, { band: 1, rotate: true, max: 1600 }, { band: 1, max: 900 }]) {
      const c = tryRead(Z, bmp, bmp.width, bmp.height, o);
      if (c) return c;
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
// Reads the biggest, clearest lines of text on a cover and returns a search phrase.
export async function readCover(image, onProgress) {
  await loadScript(TESS);
  if (!tess) tess = await window.Tesseract.createWorker("eng", 1, { logger: (m) => m.status === "recognizing text" && onProgress?.(m.progress) });
  const { data } = await tess.recognize(image);
  const lines = (data.lines || [])
    .map((l) => ({ t: l.text.replace(/[^\p{L}\p{N}'&:!? -]/gu, " ").replace(/\s+/g, " ").trim(), h: l.bbox.y1 - l.bbox.y0, c: l.confidence }))
    .filter((l) => l.c > 55 && (l.t.match(/\p{L}/gu) || []).length >= 3);
  lines.sort((a, b) => b.h - a.h);
  const phrase = lines.slice(0, 2).map((l) => l.t).join(" ").slice(0, 80);
  return { phrase, text: (data.text || "").trim() };
}
