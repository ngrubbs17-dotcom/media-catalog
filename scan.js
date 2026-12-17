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

let stream = null, timer = null, zx = null, detector = null;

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
  try { zx?.reset(); } catch {}
  zx = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  if (video) video.srcObject = null;
}

// Calls onCode(code) for every barcode seen; the caller ignores repeats.
export async function watchBarcodes(video, onCode) {
  const det = await nativeDetector();
  if (det) {
    let busy = false;
    timer = setInterval(async () => {
      if (busy || video.readyState < 2) return;
      busy = true;
      try { const r = await det.detect(video); if (r[0]?.rawValue) onCode(r[0].rawValue); } catch {}
      busy = false;
    }, 250);
    return;
  }
  await loadScript(ZXING);
  const Z = window.ZXing;
  const hints = new Map([[Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E]]]);
  zx = new Z.BrowserMultiFormatReader(hints, 300);
  zx.decodeFromVideoElementContinuously(video, (res) => { if (res) onCode(res.getText()); });
}

export async function barcodeFromFile(file) {
  const det = await nativeDetector();
  if (det) {
    const bmp = await createImageBitmap(file);
    const r = await det.detect(bmp).catch(() => []);
    bmp.close?.();
    if (r[0]?.rawValue) return r[0].rawValue;
  }
  await loadScript(ZXING);
  const url = URL.createObjectURL(file);
  try { return (await new window.ZXing.BrowserMultiFormatReader().decodeFromImageUrl(url)).getText(); }
  catch { return ""; }
  finally { URL.revokeObjectURL(url); }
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
