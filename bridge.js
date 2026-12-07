// WebCat Quick Register - scheduler bridge.
// Runs ONLY on the UNH Schedule Studio pages listed in manifest.json (localhost by default).
// When the scheduler posts a schedule, this saves the term + CRNs (and backup CRNs) into the
// extension's settings so the overlay on WebCat is already filled in. It never touches your
// RAC code or any toggle, and it never registers anything.
(() => {
  if (window.__unhssBridge) return;
  window.__unhssBridge = true;

  const ext = globalThis.browser || globalThis.chrome;
  const KEY = 'wqr_settings_v1'; // same key content.js uses
  const MAX_ROWS = 12;           // same cap as the overlay
  console.log('[WQR bridge] loaded on', location.origin);
  const crn = (v) => String(v == null ? '' : v).replace(/\D/g, '').slice(0, 5);

  window.addEventListener('message', async (e) => {
    // Origin check only: Firefox wraps window objects in content scripts, which can make an e.source === window test fail.
    if (e.origin !== location.origin) return;
    const d = e.data;
    if (!d || d.unhss !== 'to-webcat' || !d.payload) return;
    console.log('[WQR bridge] received a schedule from the scheduler');

    const p = d.payload;
    const rows = [];
    const seen = new Set();
    for (const r of Array.isArray(p.classes) ? p.classes : []) {
      const main = crn(r && r.crn);
      if (main.length !== 5 || seen.has(main)) continue;
      seen.add(main);
      let backup = crn(r && r.backup);
      if (backup.length !== 5 || backup === main) backup = '';
      rows.push({ crn: main, backup });
      if (rows.length >= MAX_ROWS) break;
    }
    if (!rows.length) return;

    const patch = { classes: rows };
    const label = String(p.termLabel || '').replace(/\(view only\)/i, '').replace(/[^\w ']/g, '').trim().slice(0, 40);
    if (label) patch.term = label;

    try {
      const stored = (await ext.storage.local.get(KEY))[KEY] || {};
      await ext.storage.local.set({ [KEY]: { ...stored, ...patch } });
      window.postMessage({ unhss: 'ack', count: rows.length, term: patch.term || stored.term || '' }, location.origin);
    } catch (err) {
      console.warn('[WQR bridge] could not save:', err); // no ack -> the scheduler falls back to copying CRNs
    }
  });
})();
