// Sends this device's items to the helper, which merges them with the saved copy
// (newest change of each item wins) and sends the merged list back.
export async function syncNow(cfg, items, settings) {
  const r = await fetch(cfg.worker.replace(/\/$/, "") + "/sync", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + cfg.token },
    body: JSON.stringify({ items, settings }),
  });
  if (!r.ok) throw new Error("sync " + r.status);
  const d = await r.json();
  if (!Array.isArray(d.items)) throw new Error("bad sync reply");
  return d;
}
