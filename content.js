// WebCat Quick Register - content script (no build step, no dependencies).
// Adds a small toggleable overlay to UNH WebCat registration pages. It can autofill
//   term -> RAC code -> Continue -> CRNs (with backups) -> Add to Summary,
// and a "Check classes" dialog shows what each CRN is (name, instructor, times, seats).
// It only clicks Submit if you tick the "Click Submit" option (off by default);
// otherwise the final registration click is always yours.
(() => {
  'use strict';
  if (window.top !== window.self) return;
  if (window.__wqrLoaded) return;
  window.__wqrLoaded = true;

  const ext = globalThis.browser || globalThis.chrome;
  const KEY = 'wqr_settings_v1';
  const FORCE_KEY = 'wqr_force_until'; // sessionStorage: "Run now" stays active across page loads
  const ADDED_KEY = 'wqr_added_sig';   // sessionStorage: classes already added in this tab
  const MAX_ROWS = 12;
  const emptyRow = () => ({ crn: '', backup: '' });
  const DEFAULTS = {
    enabled: true,          // autofill on/off
    open: true,             // overlay panel open/closed
    term: '',
    rac: '',
    classes: [emptyRow()],  // [{ crn: main CRN, backup: backup CRN }]
    autoContinue: true,     // click Continue after the RAC is filled
    autoAddToSummary: true, // click Add to Summary after the CRNs are filled
    useBackup: true,        // use the backup CRN when the main one is full
    autoSubmit: false,      // ALSO click Submit after Add to Summary (registers right away). Off by default.
  };
  let cfg = { ...DEFAULTS };

  // ---------------------------------------------------------------- helpers
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function waitForElement(fn, { timeout = 8000, interval = 150 } = {}) {
    return new Promise((resolve) => {
      const start = Date.now();
      const check = () => {
        const el = fn();
        if (el) { resolve(el); return; }
        if (Date.now() - start >= timeout) { resolve(null); return; }
        setTimeout(check, interval);
      };
      check();
    });
  }

  function setInputValue(el, value) {
    const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, value); else el.value = value;
    // Banner's widgets listen for the full event lifecycle
    for (const type of ['focus', 'keydown', 'input', 'keyup', 'change', 'blur']) {
      el.dispatchEvent(new Event(type, { bubbles: true }));
    }
  }

  const normTermText = (s) => String(s || '').toLowerCase().replace(/\(view only\)/g, '').replace(/\s+/g, ' ').trim();
  const cleanCrn = (v) => String(v || '').replace(/\D/g, '').slice(0, 5);
  const validCrn = (v) => /^\d{5}$/.test(v);

  function normalizeRows(rows) {
    let out = Array.isArray(rows) ? rows.map((r) => ({ crn: cleanCrn(r && r.crn), backup: cleanCrn(r && r.backup) })) : [];
    out = out.slice(0, MAX_ROWS);
    return out.length ? out : [emptyRow()];
  }

  // Rows that have a valid main CRN. Duplicate mains are dropped; a backup equal to its main is ignored.
  function getClasses() {
    const seen = new Set();
    const out = [];
    for (const r of cfg.classes || []) {
      if (!validCrn(r.crn) || seen.has(r.crn)) continue;
      seen.add(r.crn);
      out.push({ crn: r.crn, backup: validCrn(r.backup) && r.backup !== r.crn ? r.backup : '' });
    }
    return out;
  }

  const ss = {
    get(k) { try { return window.sessionStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { window.sessionStorage.setItem(k, v); } catch (e) { /* ignore */ } },
    del(k) { try { window.sessionStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };
  const isForced = () => Number(ss.get(FORCE_KEY) || 0) > Date.now();
  const isActive = () => cfg.enabled || isForced();

  // -------- term codes (UNH codes use the ACADEMIC year: Fall 2026 = 202610, Spring 2027 = 202650)
  function termCodeFromLabel(label) {
    const L = String(label || '').toLowerCase().trim().replace(/\(view only\)/g, '').replace(/\s+/g, ' ');
    const y = parseInt((L.match(/(20\d\d)/) || [])[1], 10);
    if (!y) return null;
    let codeYear, season;
    if (/fall/.test(L)) { season = '10'; codeYear = y; }
    else if (/january|j[-\s]?term|winter/.test(L)) { season = '30'; codeYear = y - 1; }
    else if (/spring/.test(L)) { season = '50'; codeYear = y - 1; }
    else if (/summer/.test(L)) { season = '70'; codeYear = y - 1; }
    else return null;
    if (codeYear < 2010) return null;
    return String(codeYear) + season;
  }

  function termLabelFromCode(code) {
    const s = String(code || '');
    const year = parseInt(s.slice(0, 4), 10);
    const season = { '10': 'Fall', '30': 'January', '50': 'Spring', '70': 'Summer' }[s.slice(4)];
    if (!year || !season) return s;
    return season + ' ' + (s.slice(4) === '10' ? year : year + 1);
  }

  function domTermCode() {
    const t = document.getElementById('txt_term');
    if (!t) return null;
    const m = String(t.getAttribute('listofsearchterms') || t.value || '').match(/\d{6}/);
    return m ? m[0] : null;
  }

  // On the registration page the page itself knows the real term; elsewhere trust the saved label.
  function getTermCode() {
    const fromDom = domTermCode();
    const fromLabel = cfg.term ? termCodeFromLabel(cfg.term) : null;
    const onPage2 = !!(document.getElementById('enterCRNs-tab') || document.getElementById('tabs-classSearch'));
    return onPage2 ? (fromDom || fromLabel) : (fromLabel || fromDom);
  }

  // -------- time formatting and conflict detection
  const DAY_LETTERS = { M: 0, T: 1, W: 2, R: 3, F: 4, S: 5, U: 6 };
  const DAY_NAMES = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  function toMinutes(hhmm) {
    const s = String(hhmm || '').replace(/[^0-9]/g, '');
    if (s.length !== 4) return null;
    return parseInt(s.slice(0, 2), 10) * 60 + parseInt(s.slice(2, 4), 10);
  }
  function formatTime(hhmm) {
    const mins = toMinutes(hhmm);
    if (mins === null) return '';
    let h = Math.floor(mins / 60);
    const m = mins % 60;
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return h + ':' + String(m).padStart(2, '0') + ' ' + ampm;
  }
  function scheduleLabel(sec) {
    const days = Array.isArray(sec.days) ? sec.days.join('') : '';
    const start = formatTime(sec.start);
    const end = formatTime(sec.end);
    if (!days && !start) return 'Time to be announced';
    return [days, start && end ? start + '\u2013' + end : ''].filter(Boolean).join(' ');
  }
  function computeTimeConflicts(list) {
    const items = (list || []).filter((s) => s && Array.isArray(s.days) && s.days.length && s.start && s.end);
    const out = [];
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i];
        const b = items[j];
        const shared = a.days.filter((d) => b.days.includes(d));
        const [as, ae, bs, be] = [toMinutes(a.start), toMinutes(a.end), toMinutes(b.start), toMinutes(b.end)];
        if (!shared.length || as === null || ae === null || bs === null || be === null) continue;
        if (as < be && bs < ae) out.push({ a, b, dayLabel: shared.map((d) => DAY_NAMES[DAY_LETTERS[d]]).join(', ') });
      }
    }
    return out;
  }

  // ---------------------------------------------------------------- storage
  function adoptStored(stored) {
    stored = stored || {};
    const next = { ...DEFAULTS, ...stored };
    if (!Array.isArray(stored.classes)) { // migrate the old "one CRN per line" text box
      const legacy = String(stored.crnsText || '').split(/[\s,;]+/).filter(validCrn);
      next.classes = legacy.map((c) => ({ crn: c, backup: '' }));
    }
    next.classes = normalizeRows(next.classes);
    delete next.crnsText;
    cfg = next;
  }

  async function loadCfg() {
    try {
      const r = await ext.storage.local.get(KEY);
      adoptStored(r && r[KEY]);
    } catch (e) {
      console.warn('[WQR] could not read settings:', e);
    }
  }

  function saveCfg(patch) {
    cfg = { ...cfg, ...patch };
    syncUi();
    try {
      return Promise.resolve(ext.storage.local.set({ [KEY]: cfg })).catch((e) => console.warn('[WQR] save failed:', e));
    } catch (e) {
      console.warn('[WQR] save failed:', e);
      return Promise.resolve();
    }
  }

  // ------------------------------------------------- class info (names, seats)
  const infoCache = new Map();    // "termCode:crn" -> section from the catalog, or { error }
  const infoPending = new Set();  // keys currently being looked up
  const seatCache = new Map();    // "termCode:crn" -> { t, data }

  async function fetchSection(termCode, crn, fresh) {
    try {
      const res = await ext.runtime.sendMessage({ type: 'WQR_FETCH_SECTION', termCode, crn, fresh: !!fresh });
      return res || { crn, error: 'No answer from the extension background script.' };
    } catch (e) {
      return { crn, error: 'Could not reach the extension background script (' + ((e && e.message) || e) + ').' };
    }
  }

  function parseEnrollmentHtml(html) {
    const text = String(html || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
    const num = (re) => { const m = text.match(re); return m ? parseInt(m[1], 10) : null; };
    const actual = num(/Enrollment Actual:\s*(-?\d+)/i);
    const max = num(/Enrollment Maximum:\s*(-?\d+)/i);
    let available = num(/Enrollment Seats Available:\s*(-?\d+)/i);
    if (actual === null && max === null && available === null) return null;
    if (available === null && actual !== null && max !== null) available = max - actual;
    return {
      actual, max, available,
      waitCapacity: num(/Waitlist Capacity:\s*(-?\d+)/i),
      waitActual: num(/Waitlist Actual:\s*(-?\d+)/i),
      waitAvailable: num(/Waitlist Seats Available:\s*(-?\d+)/i),
    };
  }

  // Live seat counts straight from WebCat (same origin, uses your login). Best effort: any
  // problem just returns null, and the rest of the extension carries on without seat data.
  async function fetchLiveSeats(termCode, crn, { fresh = false } = {}) {
    const key = termCode + ':' + crn;
    const hit = seatCache.get(key);
    if (!fresh && hit && Date.now() - hit.t < 30000) return hit.data;
    const base = '/StudentRegistrationSsb/ssb/searchResults/getEnrollmentInfo';
    const params = new URLSearchParams({ term: termCode, courseReferenceNumber: crn });
    const metaTok = document.querySelector('meta[name="synchronizerToken"]');
    const token = (metaTok && metaTok.content) || '';
    const attempts = [
      (signal) => fetch(base, {
        method: 'POST', credentials: 'same-origin', signal,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest', 'X-Synchronizer-Token': token, Accept: 'text/html, */*' },
        body: params.toString(),
      }),
      (signal) => fetch(base + '?' + params.toString(), {
        credentials: 'same-origin', signal, headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'text/html, */*' },
      }),
    ];
    let data = null;
    for (const attempt of attempts) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), 6000);
      try {
        const res = await attempt(ctl.signal);
        if (res.ok) data = parseEnrollmentHtml(await res.text());
      } catch (e) { /* try the next way */ } finally { clearTimeout(timer); }
      if (data) break;
    }
    seatCache.set(key, { t: Date.now(), data });
    return data;
  }

  const isFull = (seats) => !!seats && seats.available !== null && seats.available <= 0;

  // Which CRN to register for one class: the main one, unless it is full and the backup isn't.
  function pickCrn(row, seats, useBackup) {
    if (!row.backup || !useBackup) return { crn: row.crn, reason: 'main' };
    const sm = seats.get(row.crn);
    const sb = seats.get(row.backup);
    if (!sm || sm.available === null) return { crn: row.crn, reason: 'unknown' };
    if (!isFull(sm)) return { crn: row.crn, reason: 'open' };
    if (isFull(sb)) return { crn: row.crn, reason: 'both-full' };
    return { crn: row.backup, reason: 'swapped' };
  }

  // --------------------------------------------------------------------- UI
  const CSS = `
    :host { all: initial; }
    [hidden] { display: none !important; }
    * { box-sizing: border-box; }
    .wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 8px;
            font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #e5ecff; }
    button { font-family: inherit; }
    .pill { display: inline-flex; align-items: center; gap: 8px; cursor: pointer;
            background: #0b1b3a; color: #fff; border: 1px solid #2f5bb0; border-radius: 999px;
            padding: 6px 14px; font-size: 13px; font-weight: 600; box-shadow: 0 4px 14px rgba(0,0,0,.35); }
    .pill:hover { background: #12306a; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: #7b8794; }
    .dot.on { background: #38d27a; box-shadow: 0 0 6px #38d27a; }
    .chip { max-width: 320px; padding: 6px 10px; border-radius: 8px; background: #0f172a; border: 1px solid #27406f;
            box-shadow: 0 4px 14px rgba(0,0,0,.35); }
    .chip[data-tone="ok"] { border-color: #38d27a; }
    .chip[data-tone="warn"] { border-color: #ffb347; }
    .chip[data-tone="error"] { border-color: #ff6b6b; }
    .panel { width: 346px; max-height: calc(100vh - 120px); overflow: auto; padding: 12px 14px;
             background: #0f172a; border: 1px solid #27406f; border-radius: 12px;
             box-shadow: 0 12px 34px rgba(0,0,0,.45); }
    .panel header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
    .panel header strong { font-size: 14px; }
    .x { background: none; border: 0; color: #9db2e0; font-size: 22px; line-height: 1; cursor: pointer; padding: 0 4px; }
    .x:hover { color: #fff; }
    .switch { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; cursor: pointer; font-weight: 600; }
    .switch input { position: absolute; opacity: 0; pointer-events: none; }
    .slider { position: relative; width: 38px; height: 22px; border-radius: 999px; background: #3a4660; transition: background .15s; }
    .slider::after { content: ""; position: absolute; top: 3px; left: 3px; width: 16px; height: 16px; border-radius: 50%;
                     background: #fff; transition: transform .15s; }
    .switch input:checked + .slider { background: #2f9e62; }
    .switch input:checked + .slider::after { transform: translateX(16px); }
    .switch input:focus-visible + .slider { outline: 2px solid #7fb2ff; outline-offset: 2px; }
    .field { margin-bottom: 10px; }
    .field > label, .sec { display: block; font-weight: 600; margin-bottom: 3px; }
    .field input { width: 100%; background: #0a1020; color: #fff; border: 1px solid #33496f;
                   border-radius: 8px; padding: 7px 9px; font: inherit; }
    input:focus { outline: 2px solid #4da3ff; outline-offset: 0; border-color: #4da3ff; }
    .field small { display: block; margin-top: 3px; color: #9db2e0; font-size: 11.5px; }
    .inline { display: flex; gap: 6px; }
    .rows { display: flex; flex-direction: column; gap: 8px; margin: 4px 0 6px; }
    .crow { display: grid; grid-template-columns: 14px 1fr 1fr 20px; gap: 3px 6px; align-items: end; padding: 8px;
            background: #0a1020; border: 1px solid #27406f; border-radius: 10px; }
    .idx { color: #6f86b8; font-weight: 700; font-size: 12px; padding-bottom: 8px; }
    .cf { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
    .cf span { font-size: 10px; color: #9db2e0; text-transform: uppercase; letter-spacing: .05em; }
    .cf input { width: 100%; background: #0f172a; color: #fff; border: 1px solid #33496f; border-radius: 7px;
                padding: 6px 8px; font: 13px ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: .06em; }
    .cf input::placeholder { color: #4d6190; letter-spacing: 0; }
    .rm { background: none; border: 0; color: #6f86b8; font-size: 18px; line-height: 1; cursor: pointer; padding: 0 0 6px; }
    .rm:hover { color: #ff6b6b; }
    .cname { grid-column: 2 / 4; display: flex; flex-direction: column; gap: 1px; }
    .nl { font-size: 11.5px; color: #cfe0ff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .nl b { color: #7fb2ff; font-weight: 600; margin-right: 4px; }
    .nl.muted { color: #7a8db5; }
    .nl.warn { color: #ffb347; }
    .addrow { width: 100%; margin-bottom: 8px; }
    .crninfo { display: block; margin: 0 0 8px; color: #9db2e0; font-size: 11.5px; }
    .check { display: flex; align-items: flex-start; gap: 8px; margin: 6px 0; cursor: pointer; color: #cdd9f5; }
    .check input { margin-top: 2px; }
    .check em { color: #ffb347; font-style: normal; }
    .check.off { opacity: .5; cursor: default; }
    .buttons { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 10px; }
    button.primary { background: #2f6fe0; color: #fff; border: 0; border-radius: 8px; padding: 7px 14px; font-size: 13px; font-weight: 600; cursor: pointer; }
    button.primary:hover { background: #4283f0; }
    button.accent { background: #12306a; color: #dbe8ff; border: 1px solid #2f5bb0; border-radius: 8px; padding: 6px 12px; font-size: 13px; font-weight: 600; cursor: pointer; }
    button.accent:hover { background: #1a3f86; }
    button.ghost { background: transparent; color: #b9c9ee; border: 1px solid #33496f; border-radius: 8px; padding: 6px 10px; font-size: 13px; cursor: pointer; }
    button.ghost:hover { background: #17223c; color: #fff; }
    .saved { margin-left: auto; color: #38d27a; font-size: 11.5px; opacity: 0; transition: opacity .2s; }
    .saved.show { opacity: 1; }
    .status { margin: 0 0 10px; padding: 8px 10px; border-radius: 8px; background: #0a1020; border: 1px solid #27406f; min-height: 36px; }
    .status[data-tone="ok"] { border-color: #38d27a; }
    .status[data-tone="warn"] { border-color: #ffb347; }
    .status[data-tone="error"] { border-color: #ff6b6b; }
    .foot { margin: 8px 0 0; color: #8398c4; font-size: 11.5px; }

    /* ---- Class check dialog ---- */
    .backdrop { position: fixed; inset: 0; z-index: 5; display: flex; align-items: center; justify-content: center;
                background: rgba(3, 8, 20, .66); padding: 16px;
                font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #e5ecff; }
    .dialog h2, .card h3, .rowhead { color: #fff; }
    .dialog { width: min(860px, 100%); max-height: calc(100vh - 32px); display: flex; flex-direction: column;
              background: #0f172a; border: 1px solid #2f5bb0; border-radius: 14px; box-shadow: 0 24px 70px rgba(0,0,0,.6); }
    .dhead { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 14px 18px 10px;
             border-bottom: 1px solid #1d2f55; }
    .dhead h2 { margin: 0; font-size: 17px; }
    .dhead p { margin: 2px 0 0; color: #9db2e0; font-size: 12.5px; }
    .dact { display: flex; align-items: center; gap: 8px; }
    .dbody { overflow: auto; padding: 14px 18px 18px; display: flex; flex-direction: column; gap: 14px; }
    .note { padding: 9px 12px; border-radius: 9px; border: 1px solid #27406f; background: #0a1020; font-size: 12.5px; }
    .note.ok { border-color: #2f9e62; color: #b6f0d0; }
    .note.warn { border-color: #b9812c; color: #ffd9a0; }
    .note ul { margin: 4px 0 0; padding-left: 18px; }
    .rowcard .rowhead { display: flex; align-items: baseline; gap: 10px; margin-bottom: 6px; font-weight: 700; }
    .rowcard .rowhead small { font-weight: 400; color: #9db2e0; font-size: 12px; }
    .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    @media (max-width: 680px) { .pair { grid-template-columns: 1fr; } }
    .card { padding: 11px 13px; background: #0a1020; border: 1px solid #27406f; border-radius: 11px; min-width: 0; }
    .card.chosen { border-color: #4da3ff; box-shadow: 0 0 0 1px #4da3ff55, 0 0 18px #2f6fe022; }
    .card.empty { border-style: dashed; color: #6f86b8; display: flex; align-items: center; justify-content: center; min-height: 70px; }
    .ctop { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 11.5px; color: #9db2e0; }
    .ctop .role { font-weight: 700; letter-spacing: .05em; text-transform: uppercase; color: #7fb2ff; }
    .ctop .pick { margin-left: auto; color: #38d27a; font-weight: 600; }
    .ctop .standby { margin-left: auto; color: #7a8db5; }
    .card h3 { margin: 6px 0 6px; font-size: 14.5px; line-height: 1.3; }
    .card h3 span { display: block; font-weight: 500; font-size: 13px; color: #cfe0ff; }
    .pills { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 7px; }
    .tag { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600;
           background: #17223c; color: #b9c9ee; border: 1px solid #2a3d66; }
    .tag.green { background: #0f3a28; color: #8ff0bb; border-color: #2f9e62; }
    .tag.amber { background: #3d2c0c; color: #ffd28a; border-color: #b9812c; }
    .tag.red { background: #4a1616; color: #ffb0b0; border-color: #c24a4a; }
    .tag.grey { color: #9db2e0; }
    dl { display: grid; grid-template-columns: 74px 1fr; gap: 3px 8px; margin: 0; font-size: 12.5px; }
    dt { color: #8398c4; }
    dd { margin: 0; color: #e5ecff; min-width: 0; overflow-wrap: anywhere; }
    details { margin-top: 6px; font-size: 12px; color: #cdd9f5; }
    summary { cursor: pointer; color: #7fb2ff; }
    .skel, .err { color: #9db2e0; font-size: 12.5px; padding: 6px 0; }
    .err { color: #ffb347; }
    .warnline { margin-top: 7px; font-size: 12px; color: #ffd28a; }
  `;

  const host = document.createElement('div');
  host.id = 'wqr-host';
  host.style.cssText = 'all: initial; position: fixed; top: 64px; right: 16px; z-index: 2147483647;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>${CSS}</style>
    <div class="wrap">
      <div class="chip" id="chip" hidden></div>
      <button class="pill" id="pill" type="button" aria-expanded="true" title="Show or hide Quick Register (Alt+Shift+R)">
        <span class="dot" id="dot"></span><span>Quick Register</span>
      </button>
      <section class="panel" id="panel" aria-label="WebCat Quick Register">
        <header>
          <strong>WebCat Quick Register</strong>
          <button class="x" id="close" type="button" aria-label="Close panel">&times;</button>
        </header>
        <label class="switch"><span>Autofill on WebCat</span>
          <input type="checkbox" id="enabled"><span class="slider"></span>
        </label>
        <div class="status top" id="status" role="status" aria-live="polite"></div>
        <div class="field">
          <label for="term">Term</label>
          <input id="term" type="text" placeholder="Spring 2027" autocomplete="off" spellcheck="false">
          <small>Exactly as WebCat's dropdown shows it.</small>
        </div>
        <div class="field">
          <label for="rac">RAC code</label>
          <div class="inline">
            <input id="rac" type="password" name="wqr-rac" autocomplete="new-password" spellcheck="false">
            <button class="ghost" id="showRac" type="button">Show</button>
          </div>
        </div>
        <div class="sec">Classes</div>
        <div class="rows" id="rows"></div>
        <button class="ghost addrow" id="addRow" type="button">+ Add class</button>
        <small class="crninfo" id="crnInfo"></small>
        <label class="check"><input type="checkbox" id="useBackup"><span>Use the backup CRN if the main one is full</span></label>
        <label class="check"><input type="checkbox" id="autoContinue"><span>Click Continue after the RAC is filled</span></label>
        <label class="check"><input type="checkbox" id="autoAdd"><span>Click Add to Summary after the CRNs are filled</span></label>
        <label class="check"><input type="checkbox" id="autoSubmit"><span>Click Submit too <em>(registers you right away)</em></span></label>
        <div class="buttons">
          <button class="accent" id="checkBtn" type="button">Check classes</button>
          <button class="primary" id="run" type="button">Run now</button>
          <button class="ghost" id="clear" type="button">Clear</button>
          <span class="saved" id="saved">Saved &#10003;</span>
        </div>
        <p class="foot">Submit is only clicked if you tick the Submit option above. Otherwise you confirm the registration yourself.</p>
      </section>
    </div>
    <div class="backdrop" id="modal" hidden>
      <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="mTitle">
        <div class="dhead">
          <div><h2 id="mTitle">Class check</h2><p id="mSub"></p></div>
          <div class="dact">
            <button class="ghost" id="mRefresh" type="button">Re-check</button>
            <button class="x" id="mClose" type="button" aria-label="Close">&times;</button>
          </div>
        </div>
        <div class="dbody" id="mBody"></div>
      </div>
    </div>`;
  const $ = (id) => root.getElementById(id);
  const el = {
    chip: $('chip'), pill: $('pill'), dot: $('dot'), panel: $('panel'), close: $('close'),
    enabled: $('enabled'), term: $('term'), rac: $('rac'), showRac: $('showRac'),
    rows: $('rows'), addRow: $('addRow'), crnInfo: $('crnInfo'),
    useBackup: $('useBackup'), autoContinue: $('autoContinue'), autoAdd: $('autoAdd'), autoSubmit: $('autoSubmit'),
    checkBtn: $('checkBtn'), run: $('run'), clear: $('clear'), saved: $('saved'), status: $('status'),
    modal: $('modal'), mSub: $('mSub'), mBody: $('mBody'), mRefresh: $('mRefresh'), mClose: $('mClose'),
  };

  function setIfIdle(input, value) {
    if (root.activeElement !== input && input.value !== value) input.value = value;
  }

  // ---- class rows ----
  function rowHtml(r, i) {
    return `<div class="crow" data-i="${i}">
      <span class="idx">${i + 1}</span>
      <label class="cf"><span>Main CRN</span><input class="in-main" inputmode="numeric" maxlength="5" placeholder="12345" value="${esc(r.crn)}" autocomplete="off"></label>
      <label class="cf"><span>Backup CRN</span><input class="in-backup" inputmode="numeric" maxlength="5" placeholder="optional" value="${esc(r.backup)}" autocomplete="off"></label>
      <button class="rm" type="button" tabindex="-1" aria-label="Remove class ${i + 1}">&times;</button>
      <div class="cname"></div>
    </div>`;
  }

  function renderRows() {
    el.rows.innerHTML = cfg.classes.map(rowHtml).join('');
    el.addRow.hidden = cfg.classes.length >= MAX_ROWS;
    renderNames();
  }

  function readRowsFromDom() {
    return Array.from(el.rows.querySelectorAll('.crow')).map((row) => ({
      crn: row.querySelector('.in-main').value,
      backup: row.querySelector('.in-backup').value,
    }));
  }

  function nameLine(tag, crn, termCode) {
    if (!validCrn(crn)) return '';
    const key = termCode + ':' + crn;
    const s = infoCache.get(key);
    if (!s) return infoPending.has(key) ? `<div class="nl muted"><b>${tag}</b>looking up\u2026</div>` : '';
    if (s.error) {
      const msg = /No section found/i.test(s.error) ? 'not found in the catalog for this term' : 'lookup failed';
      return `<div class="nl warn" title="${esc(s.error)}"><b>${tag}</b>${msg}</div>`;
    }
    const name = [s.code, s.title].filter(Boolean).join(' \u00b7 ');
    return `<div class="nl" title="${esc(name)}"><b>${tag}</b>${esc(name)}</div>`;
  }

  function renderNames() {
    const termCode = getTermCode();
    el.rows.querySelectorAll('.crow').forEach((row, i) => {
      const r = cfg.classes[i];
      row.querySelector('.cname').innerHTML = termCode && r ? nameLine('Main', r.crn, termCode) + nameLine('Backup', r.backup, termCode) : '';
    });
  }

  // Look up names for every valid CRN that isn't cached yet (a few at a time).
  let namesTimer = null;
  function scheduleNames(delay = 500) {
    clearTimeout(namesTimer);
    namesTimer = setTimeout(ensureNames, delay);
  }
  async function ensureNames() {
    const termCode = getTermCode();
    if (!termCode || !cfg.open) { renderNames(); return; }
    const todo = [];
    for (const r of cfg.classes) {
      for (const crn of [r.crn, r.backup]) {
        const key = termCode + ':' + crn;
        if (validCrn(crn) && !infoCache.has(key) && !infoPending.has(key) && !todo.includes(crn)) todo.push(crn);
      }
    }
    todo.forEach((crn) => infoPending.add(termCode + ':' + crn));
    renderNames();
    const worker = async () => {
      while (todo.length) {
        const crn = todo.shift();
        const sec = await fetchSection(termCode, crn, false);
        infoPending.delete(termCode + ':' + crn);
        infoCache.set(termCode + ':' + crn, sec);
        renderNames();
      }
    };
    await Promise.all([worker(), worker(), worker()]);
  }

  function updateCrnInfo() {
    const rows = cfg.classes.filter((r) => r.crn || r.backup);
    const mains = getClasses();
    const backups = mains.filter((r) => r.backup).length;
    const bad = rows.filter((r) => (r.crn && !validCrn(r.crn)) || (r.backup && !validCrn(r.backup))).length;
    let msg = mains.length + (mains.length === 1 ? ' class' : ' classes') + (backups ? ' \u00b7 ' + backups + ' with a backup' : '');
    if (bad) msg += ' \u00b7 ' + bad + (bad === 1 ? ' row has' : ' rows have') + ' a CRN that isn\u2019t 5 digits';
    el.crnInfo.textContent = msg;
  }

  function syncUi() {
    el.enabled.checked = !!cfg.enabled;
    el.useBackup.checked = !!cfg.useBackup;
    el.autoContinue.checked = !!cfg.autoContinue;
    el.autoAdd.checked = !!cfg.autoAddToSummary;
    el.autoSubmit.checked = !!cfg.autoSubmit && !!cfg.autoAddToSummary;
    el.autoSubmit.disabled = !cfg.autoAddToSummary; // nothing to submit unless the CRNs are added to the Summary
    el.autoSubmit.parentElement.classList.toggle('off', !cfg.autoAddToSummary);
    setIfIdle(el.term, cfg.term);
    setIfIdle(el.rac, cfg.rac);
    if (!el.rows.contains(root.activeElement) && JSON.stringify(readRowsFromDom()) !== JSON.stringify(cfg.classes)) renderRows();
    el.panel.hidden = !cfg.open;
    el.pill.setAttribute('aria-expanded', String(!!cfg.open));
    el.dot.className = 'dot ' + (cfg.enabled ? 'on' : 'off');
    updateCrnInfo();
  }

  let lastStatus = '';
  let chipTimer = null;
  function setStatus(text, tone = 'info', { chip = true } = {}) {
    if (text === lastStatus && el.status.dataset.tone === tone) return;
    lastStatus = text;
    el.status.textContent = text;
    el.status.dataset.tone = tone;
    if (chip && !cfg.open) {
      el.chip.textContent = text;
      el.chip.dataset.tone = tone;
      el.chip.hidden = false;
      clearTimeout(chipTimer);
      chipTimer = setTimeout(() => { el.chip.hidden = true; }, 6000);
    }
  }

  // Autosave shortly after typing stops.
  let saveTimer = null;
  let savedTimer = null;
  function flushSave() {
    clearTimeout(saveTimer);
    saveTimer = null;
    return saveCfg({ term: el.term.value.trim(), rac: el.rac.value, classes: normalizeRows(readRowsFromDom()) }).then(() => {
      el.saved.classList.add('show');
      clearTimeout(savedTimer);
      savedTimer = setTimeout(() => el.saved.classList.remove('show'), 1200);
    });
  }
  function scheduleSave() {
    cfg.classes = readRowsFromDom();
    updateCrnInfo();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 450);
  }

  for (const field of [el.term, el.rac]) {
    field.addEventListener('input', () => { scheduleSave(); if (field === el.term) { renderNames(); scheduleNames(900); } });
    field.addEventListener('blur', () => { if (saveTimer) flushSave(); });
  }

  // row events (delegated, because rows are re-rendered)
  el.rows.addEventListener('input', (e) => {
    const input = e.target;
    if (!input.classList || !(input.classList.contains('in-main') || input.classList.contains('in-backup'))) return;
    const clean = cleanCrn(input.value);
    if (clean !== input.value) input.value = clean;
    scheduleSave();
    renderNames();
    scheduleNames();
  });
  el.rows.addEventListener('focusout', () => { if (saveTimer) flushSave(); });
  el.rows.addEventListener('paste', (e) => {
    const input = e.target;
    if (!input.classList || !input.classList.contains('in-main')) return;
    const found = (e.clipboardData ? e.clipboardData.getData('text') : '').match(/\b\d{5}\b/g) || [];
    if (found.length < 2) return; // a single CRN pastes normally
    e.preventDefault();
    const start = Number(input.closest('.crow').dataset.i);
    const rows = readRowsFromDom();
    found.forEach((crn, k) => {
      if (start + k >= MAX_ROWS) return;
      if (!rows[start + k]) rows[start + k] = emptyRow();
      rows[start + k].crn = crn;
    });
    saveCfg({ classes: normalizeRows(rows) }).then(() => { renderRows(); scheduleNames(100); });
  });
  el.rows.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !e.target.classList || !e.target.classList.contains('in-backup')) return;
    const i = Number(e.target.closest('.crow').dataset.i);
    if (i === cfg.classes.length - 1 && cfg.classes.length < MAX_ROWS) { e.preventDefault(); addRow(); }
  });
  el.rows.addEventListener('click', (e) => {
    const btn = e.target.closest && e.target.closest('.rm');
    if (!btn) return;
    const i = Number(btn.closest('.crow').dataset.i);
    const rows = readRowsFromDom();
    rows.splice(i, 1);
    saveCfg({ classes: normalizeRows(rows) }).then(renderRows);
  });
  function addRow() {
    if (cfg.classes.length >= MAX_ROWS) return;
    const rows = readRowsFromDom();
    rows.push(emptyRow());
    cfg.classes = rows;
    saveCfg({ classes: rows }).then(() => {
      renderRows();
      const last = el.rows.querySelector('.crow:last-child .in-main');
      if (last) last.focus();
    });
  }
  el.addRow.addEventListener('click', addRow);

  el.pill.addEventListener('click', () => { saveCfg({ open: !cfg.open }).then(() => { if (cfg.open) scheduleNames(100); }); });
  el.close.addEventListener('click', () => saveCfg({ open: false }));
  el.enabled.addEventListener('change', () => {
    saveCfg({ enabled: el.enabled.checked });
    if (el.enabled.checked) { resetRunState(); safeTick(); }
  });
  el.useBackup.addEventListener('change', () => saveCfg({ useBackup: el.useBackup.checked }));
  el.autoContinue.addEventListener('change', () => saveCfg({ autoContinue: el.autoContinue.checked }));
  el.autoAdd.addEventListener('change', () => {
    // Without Add to Summary there is nothing to submit, so turn Submit off with it.
    saveCfg(el.autoAdd.checked ? { autoAddToSummary: true } : { autoAddToSummary: false, autoSubmit: false });
  });
  el.autoSubmit.addEventListener('change', () => {
    if (el.autoSubmit.checked && !window.confirm(
      'Turning this on makes autofill click WebCat\u2019s Submit button for you, which registers the classes right away.\n\nTurn it on?')) {
      el.autoSubmit.checked = false;
      return;
    }
    saveCfg({ autoSubmit: el.autoSubmit.checked });
  });
  el.showRac.addEventListener('click', () => {
    const show = el.rac.type === 'password';
    el.rac.type = show ? 'text' : 'password';
    el.showRac.textContent = show ? 'Hide' : 'Show';
  });
  el.clear.addEventListener('click', () => {
    if (!window.confirm('Clear the saved term, RAC code and all CRNs?')) return;
    el.term.value = ''; el.rac.value = '';
    saveCfg({ term: '', rac: '', classes: [emptyRow()] }).then(renderRows);
  });
  el.run.addEventListener('click', () => runNow());
  el.checkBtn.addEventListener('click', () => runCheck(false));
  el.mRefresh.addEventListener('click', () => runCheck(true));
  el.mClose.addEventListener('click', closeCheck);
  el.modal.addEventListener('click', (e) => { if (e.target === el.modal) closeCheck(); });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!el.modal.hidden) closeCheck(); else saveCfg({ open: false });
  });
  document.addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && e.code === 'KeyR') { e.preventDefault(); saveCfg({ open: !cfg.open }); }
  }, true);

  // ---------------------------------------------------- "Check classes" dialog
  let chk = null;
  let checkRun = 0;

  function closeCheck() { el.modal.hidden = true; checkRun++; }

  async function runCheck(fresh) {
    const run = ++checkRun;
    if (saveTimer) await flushSave();
    const rows = getClasses();
    const termCode = getTermCode();
    el.modal.hidden = false;
    chk = { termCode, rows, info: new Map(), seats: new Map(), pending: new Set(), done: false };
    if (rows.length && termCode) {
      for (const r of rows) for (const c of [r.crn, r.backup]) if (c) chk.pending.add(c);
    }
    renderModal();
    if (!rows.length || !termCode) return;
    await Promise.all(Array.from(chk.pending).map(async (crn) => {
      const [sec, seats] = await Promise.all([fetchSection(termCode, crn, fresh), fetchLiveSeats(termCode, crn, { fresh })]);
      if (run !== checkRun) return;
      chk.info.set(crn, sec);
      chk.seats.set(crn, seats);
      chk.pending.delete(crn);
      infoCache.set(termCode + ':' + crn, sec);
      renderModal();
      renderNames();
    }));
    if (run === checkRun) { chk.done = true; renderModal(); }
  }

  function seatTag(seats, sec) {
    if (!seats || seats.available === null) {
      const cap = sec && sec.classSize ? ' \u00b7 capacity ' + sec.classSize : '';
      return `<span class="tag grey" title="WebCat didn't return live seat counts">Seats unknown${cap}</span>`;
    }
    const of = seats.max !== null ? ' of ' + seats.max : '';
    if (seats.available <= 0) return `<span class="tag red">FULL \u00b7 0${of} seats open</span>`;
    if (seats.available <= 3) return `<span class="tag amber">Only ${seats.available}${of} seats open</span>`;
    return `<span class="tag green">${seats.available}${of} seats open</span>`;
  }

  function cardHtml(label, crn, sec, seats, role, extra) {
    const top = `<div class="ctop"><span class="role">${label}</span><span>CRN ${esc(crn)}</span>` +
      (role === 'chosen' ? '<span class="pick">\u2713 Autofill uses this</span>' : '<span class="standby">Standby</span>') + '</div>';
    if (!sec) return `<article class="card">${top}<div class="skel">Looking up this class\u2026</div></article>`;
    const wait = seats && seats.waitCapacity > 0 && seats.waitAvailable !== null
      ? `<span class="tag grey">Waitlist ${seats.waitAvailable} of ${seats.waitCapacity} open</span>` : '';
    if (sec.error) {
      return `<article class="card ${role === 'chosen' ? 'chosen' : ''}">${top}<div class="err">${esc(sec.error)}</div><div class="pills">${seatTag(seats, null)}${wait}</div></article>`;
    }
    const name = [sec.code, sec.title].filter(Boolean);
    const comp = sec.component && sec.component.toLowerCase() !== String(sec.title).toLowerCase() ? `<span class="tag">${esc(sec.component)}</span>` : '';
    const credits = sec.credits ? `<span class="tag">${esc(sec.credits)} credit${String(sec.credits).trim() === '1' ? '' : 's'}</span>` : '';
    const campus = sec.campus ? `<span class="tag">${esc(sec.campus)}</span>` : '';
    const where = [sec.building, sec.room].filter(Boolean).join(' ');
    const meets = scheduleLabel(sec) + (where ? ' \u00b7 ' + where : '');
    const reqs = (sec.prereqs ? `<details><summary>Prerequisites</summary>${esc(sec.prereqs)}</details>` : '') +
      (sec.coreqs ? `<details><summary>Corequisites</summary>${esc(sec.coreqs)}</details>` : '');
    return `<article class="card ${role === 'chosen' ? 'chosen' : ''}">${top}
      <h3>${esc(name[0] || 'CRN ' + crn)}${name[1] ? `<span>${esc(name[1])}</span>` : ''}</h3>
      <div class="pills">${seatTag(seats, sec)}${wait}${comp}${credits}${campus}</div>
      <dl><dt>Instructor</dt><dd>${esc(sec.instructor || 'To be announced')}</dd><dt>Meets</dt><dd>${esc(meets)}</dd></dl>
      ${reqs}${extra || ''}</article>`;
  }

  function renderModal() {
    if (!chk) return;
    const { termCode, rows } = chk;
    const termLabel = cfg.term || (termCode ? termLabelFromCode(termCode) : '');
    if (!rows.length) {
      el.mSub.textContent = termLabel;
      el.mBody.innerHTML = '<div class="note warn">Add at least one 5-digit CRN in the panel first, then press Check classes.</div>';
      return;
    }
    if (!termCode) {
      el.mSub.textContent = '';
      el.mBody.innerHTML = '<div class="note warn">I couldn\u2019t work out the term code. Type the term as WebCat shows it, e.g. <b>Spring 2027</b>.</div>';
      return;
    }

    const picks = rows.map((r) => ({ row: r, pick: pickCrn(r, chk.seats, cfg.useBackup) }));
    const sectionOf = (crn) => { const s = chk.info.get(crn); return s && !s.error ? s : null; };
    const chosenSecs = picks.map((p) => sectionOf(p.pick.crn)).filter(Boolean);

    // header summary
    const credits = chosenSecs.reduce((sum, s) => { const n = parseFloat(String(s.credits)); return sum + (Number.isNaN(n) ? 0 : n); }, 0);
    el.mSub.textContent = [termLabel, rows.length + (rows.length === 1 ? ' class' : ' classes'), credits ? credits + ' credits' : ''].filter(Boolean).join(' \u00b7 ');

    // notes
    const notes = [];
    const conflicts = computeTimeConflicts(chosenSecs);
    const label = (s) => s.code || 'CRN ' + s.crn;
    if (conflicts.length) {
      notes.push(`<div class="note warn"><b>\u26a0 Time conflicts</b><ul>${conflicts.map((c) =>
        `<li>${esc(label(c.a))} and ${esc(label(c.b))} overlap on ${esc(c.dayLabel)} (${esc(scheduleLabel(c.a))} vs ${esc(scheduleLabel(c.b))})</li>`).join('')}</ul></div>`);
    } else if (chosenSecs.filter((s) => s.days && s.days.length).length > 1 && chk.done) {
      notes.push('<div class="note ok">\u2713 No time conflicts between the classes autofill will register.</div>');
    }
    const withBackup = picks.filter((p) => p.row.backup);
    if (chk.done && cfg.useBackup && withBackup.some((p) => p.pick.reason === 'unknown')) {
      notes.push('<div class="note warn">WebCat didn\u2019t return live seat counts for some main CRNs, so autofill will use the main CRN for those. (Seat counts need you to be signed in to WebCat with the term selected.)</div>');
    }
    if (!cfg.useBackup && withBackup.length) {
      notes.push('<div class="note">\u201cUse the backup CRN if the main one is full\u201d is off, so backups are ignored by autofill.</div>');
    }

    // one card pair per class
    const rowHtmlParts = picks.map(({ row, pick }, i) => {
      const loading = chk.pending.has(row.crn);
      const mainRole = pick.crn === row.crn ? 'chosen' : 'standby';
      const reasonText = { swapped: 'Main is full \u2192 backup will be used', 'both-full': 'Both look full \u2192 main will be used', open: 'Main has seats', unknown: 'Seat count unavailable \u2192 main will be used', main: '' }[pick.reason];
      // does the backup clash with the other classes' picks?
      let backupWarn = '';
      if (row.backup) {
        const bs = sectionOf(row.backup);
        if (bs) {
          const others = picks.filter((_, k) => k !== i).map((p) => sectionOf(p.pick.crn)).filter(Boolean);
          const hits = computeTimeConflicts([bs, ...others]).filter((c) => c.a === bs || c.b === bs);
          if (hits.length) backupWarn = `<div class="warnline">\u26a0 Overlaps ${hits.map((c) => esc(label(c.a === bs ? c.b : c.a))).join(', ')}</div>`;
        }
      }
      const mainCard = cardHtml('Main', row.crn, loading ? null : chk.info.get(row.crn), chk.seats.get(row.crn), mainRole, '');
      const backCard = row.backup
        ? cardHtml('Backup', row.backup, chk.pending.has(row.backup) ? null : chk.info.get(row.backup), chk.seats.get(row.backup), pick.crn === row.backup ? 'chosen' : 'standby', backupWarn)
        : '<article class="card empty">No backup CRN</article>';
      return `<section class="rowcard"><div class="rowhead">Class ${i + 1}${reasonText && row.backup ? `<small>${esc(reasonText)}</small>` : ''}</div><div class="pair">${mainCard}${backCard}</div></section>`;
    });

    el.mBody.innerHTML = notes.join('') + rowHtmlParts.join('');
  }

  // ------------------------------------------------------------- automation
  let termSelectionHandled = false;
  let lastRacEl = null;
  let continueClicked = false;
  let crnsDone = false;
  let crnFillPasses = 0;
  let clearedAddedFlag = false;
  let runPlan = null;

  function resetRunState() {
    termSelectionHandled = false;
    lastRacEl = null;
    continueClicked = false;
    crnsDone = false;
    crnFillPasses = 0;
    runPlan = null;
  }

  function pageState() {
    return {
      onPage2: !!(document.getElementById('enterCRNs-tab') || document.getElementById('tabs-classSearch')),
      onPage1: !!(document.getElementById('term-search-combobox') || document.getElementById('input_alt_pin')),
    };
  }

  // ---- PAGE 1: Select a Term + RAC code ----
  function termLooksSelected() {
    if (!cfg.term) return true;
    const combo = document.getElementById('term-search-combobox');
    return !!combo && normTermText(combo.textContent).includes(normTermText(cfg.term));
  }

  // Banner only renders the RAC box after a term is chosen, so this is retried every tick.
  function fillRacIfPresent() {
    if (!cfg.rac) return false;
    const racInput = document.getElementById('input_alt_pin');
    if (!racInput || racInput === lastRacEl || racInput.value) return false;
    lastRacEl = racInput;
    setInputValue(racInput, cfg.rac);
    setStatus(cfg.autoContinue ? 'RAC code filled.' : 'RAC code filled. Click Continue when ready.', 'ok');
    return true;
  }

  // Click Continue once per page load, and only when the term shows as selected and the
  // RAC box holds the saved code, so a wrong or half-filled form is never submitted and a
  // bad RAC is never retried in a loop.
  async function maybeClickContinue() {
    if (!cfg.autoContinue || continueClicked || !cfg.rac) return false;
    const racInput = document.getElementById('input_alt_pin');
    const goBtn = document.getElementById('term-go');
    if (!racInput || !goBtn || goBtn.disabled) return false;
    if (racInput.value !== cfg.rac || !termLooksSelected()) return false;
    continueClicked = true;
    setStatus('Term and RAC code filled. Continuing to registration...', 'ok');
    await sleep(600); // let Banner register the new values first
    goBtn.click();
    return true;
  }

  async function clickTermOption(term) {
    const want = normTermText(term);
    const opt = await waitForElement(() => {
      const cands = document.querySelectorAll('.select2-results li, .select2-result-label, [role="option"], ul[role="listbox"] li');
      for (const c of cands) if (normTermText(c.textContent) === want) return c;
      return null;
    }, { timeout: 4000, interval: 150 });
    if (!opt) return false;
    for (const type of ['mouseover', 'mousedown', 'mouseup', 'click']) {
      opt.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    }
    return true;
  }

  async function handleTermPage() {
    if (!clearedAddedFlag) { clearedAddedFlag = true; ss.del(ADDED_KEY); } // a new registration flow starts here

    fillRacIfPresent();
    if (await maybeClickContinue()) return;
    if (termSelectionHandled) return;

    const combo = document.getElementById('term-search-combobox');
    if (!combo) return;

    if (cfg.term && normTermText(combo.textContent).includes(normTermText(cfg.term))) {
      termSelectionHandled = true; // already showing the right term
      return;
    }

    setStatus('Selecting your term...', 'info');
    // Short wait only: a long wait here would block the RAC fill that must follow.
    const searchInput = await waitForElement(() => {
      const a = document.activeElement;
      if (a && a.tagName === 'INPUT' && a.type !== 'hidden') return a;
      return combo.querySelector('input:not([type="hidden"])');
    }, { timeout: 1500, interval: 200 });

    if (searchInput && cfg.term && !searchInput.value) {
      setInputValue(searchInput, cfg.term);
      const clicked = await clickTermOption(cfg.term); // prefer clicking the matching entry
      if (!clicked) {
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
        searchInput.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', keyCode: 13, bubbles: true }));
      }
      termSelectionHandled = true;
    }

    // The RAC box appears shortly after the term is applied; later ticks keep retrying anyway.
    if (cfg.rac) {
      await waitForElement(() => ((fillRacIfPresent() || lastRacEl) ? true : null), { timeout: 6000, interval: 250 });
      await maybeClickContinue();
    }
  }

  // ---- PAGE 2: Register for Classes -> Enter CRNs ----
  const getCrnInputs = () => {
    const c = document.getElementById('crns');
    return c ? Array.from(c.querySelectorAll('input[id^="txt_crn"]')) : [];
  };

  // Banner builds the CRN rows when the tab is activated, and its tab widget may not be
  // initialised on the first attempt, so retry the click a few times.
  async function ensureEnterCrnTab() {
    if (getCrnInputs().length > 0) return true;
    const tab = document.getElementById('enterCRNs-tab');
    if (!tab) return false;
    for (let i = 0; i < 5 && getCrnInputs().length === 0; i++) {
      tab.click();
      await waitForElement(() => (getCrnInputs().length > 0 ? true : null), { timeout: 1500, interval: 100 });
    }
    return getCrnInputs().length > 0;
  }

  // Banner re-renders the rows after each "+ Add Another CRN" click, so pause before re-reading.
  async function ensureCrnRows(count) {
    let inputs = getCrnInputs();
    for (let n = 0; inputs.length < count && n < count + 3; n++) {
      const add = document.getElementById('addAnotherCRN');
      if (!add) break;
      const before = inputs.length;
      add.click();
      await waitForElement(() => (getCrnInputs().length > before ? true : null), { timeout: 3000 });
      await sleep(150);
      inputs = getCrnInputs();
    }
    return inputs;
  }

  function fillCrnInputs(crns) {
    const inputs = getCrnInputs(); // always re-read: rows may have been re-rendered
    crns.forEach((crn, i) => {
      const input = inputs[i];
      if (!input) return;
      input.removeAttribute('disabled');
      input.removeAttribute('readonly');
      if (input.value !== crn) setInputValue(input, crn);
    });
  }

  const crnsAllFilled = (crns) => {
    const inputs = getCrnInputs();
    return crns.every((crn, i) => inputs[i] && inputs[i].value === crn);
  };

  // Decide which CRN to register for every class (swapping in a backup when the main is full).
  async function planCrns(rows) {
    const termCode = getTermCode();
    const needSeats = cfg.useBackup && rows.some((r) => r.backup);
    const seats = new Map();
    if (needSeats && termCode) {
      setStatus('Checking seat availability...', 'info');
      const wanted = Array.from(new Set(rows.filter((r) => r.backup).flatMap((r) => [r.crn, r.backup])));
      await Promise.all(wanted.map(async (c) => { seats.set(c, await fetchLiveSeats(termCode, c, { fresh: true })); }));
    }
    const crns = [];
    const swaps = [];
    const bothFull = [];
    let unknown = 0;
    for (const r of rows) {
      const pick = pickCrn(r, seats, needSeats);
      if (pick.reason === 'swapped') swaps.push({ main: r.crn, backup: r.backup });
      if (pick.reason === 'both-full') bothFull.push({ main: r.crn, backup: r.backup });
      if (needSeats && r.backup && pick.reason === 'unknown') unknown++;
      if (!crns.includes(pick.crn)) crns.push(pick.crn);
    }
    return { crns, swaps, bothFull, unknown };
  }

  // After Add to Summary, wait until WebCat's Summary panel actually lists every CRN we added,
  // then click Submit once. Returns 'submitted', 'summary' (never loaded) or 'button' (unavailable).
  async function submitWhenSummaryReady(crns) {
    const loaded = await waitForElement(() => {
      const body = document.getElementById('summaryBody');
      const text = body ? body.textContent : '';
      return crns.every((c) => text.includes(c)) ? true : null;
    }, { timeout: 15000, interval: 300 });
    if (!loaded) return 'summary';
    await sleep(600); // let Banner finish enabling the Submit button
    const btn = document.getElementById('saveButton');
    if (!btn || btn.disabled) return 'button';
    btn.click();
    return 'submitted';
  }

  async function handleCrnPage(rows) {
    if (crnsDone) return;
    if (!rows.length) { setStatus('No valid CRNs saved yet. Add them in the panel.', 'warn'); return; }

    const sig = rows.map((r) => r.crn + (r.backup ? '/' + r.backup : '')).join(',');
    if (!isForced() && ss.get(ADDED_KEY) === sig) {
      crnsDone = true; // avoid re-adding the same classes when this page is simply reloaded
      setStatus('These classes were already added in this tab. Press "Run now" to add them again.', 'info');
      return;
    }

    if (!runPlan) runPlan = await planCrns(rows);
    const crns = runPlan.crns;
    const plural = (n) => n + (n === 1 ? ' CRN' : ' CRNs');

    // 1. open the Enter CRNs tab and wait for the rows
    if (!(await ensureEnterCrnTab())) {
      crnFillPasses++;
      if (crnFillPasses >= 4) {
        crnsDone = true;
        setStatus('Could not open the "Enter CRNs" tab. Click it yourself, then press Run now.', 'warn');
      } else {
        setStatus('Waiting for the CRN fields to appear...', 'info');
      }
      return;
    }

    // 2. add rows until there is one per CRN
    setStatus('Filling ' + plural(crns.length) + '...', 'info');
    await ensureCrnRows(crns.length);

    // 3. fill, wait, verify; Banner can re-render the rows right after they are filled
    let ok = false;
    for (let attempt = 0; attempt < 4 && !ok; attempt++) {
      fillCrnInputs(crns);
      await sleep(700);
      ok = crnsAllFilled(crns);
      if (!ok) await ensureCrnRows(crns.length);
    }
    if (!ok) {
      crnFillPasses++;
      if (crnFillPasses >= 3) {
        crnsDone = true;
        setStatus('Could not fill all CRN boxes automatically. Enter them by hand.', 'warn');
      } else {
        setStatus('CRN boxes did not keep their values, retrying...', 'info');
      }
      return;
    }
    crnsDone = true;

    // 4. Add to Summary only loads the CRNs into the Summary panel; it does NOT register
    //    anything. Submit (#saveButton) is clicked ONLY when the person ticked "Click Submit".
    await sleep(300);
    if (!crnsAllFilled(crns)) fillCrnInputs(crns);
    const add = document.getElementById('addCRNbutton');
    const extra = [];
    runPlan.swaps.forEach((s) => extra.push('Used backup ' + s.backup + ' instead of ' + s.main + ' (full).'));
    runPlan.bothFull.forEach((s) => extra.push('Both ' + s.main + ' and ' + s.backup + ' look full, so I used ' + s.main + '.'));
    if (runPlan.unknown) extra.push('Seat counts were unavailable for ' + runPlan.unknown + (runPlan.unknown === 1 ? ' class' : ' classes') + ', so the main CRN was used.');
    const tone = extra.length ? 'warn' : 'ok';
    if (cfg.autoAddToSummary && add && !add.disabled) {
      add.click();
      ss.set(ADDED_KEY, sig);
      ss.del(FORCE_KEY); // a manual "Run now" is finished
      if (cfg.autoSubmit) {
        setStatus(['Added ' + plural(crns.length) + ' to the Summary. Waiting for it to load, then submitting...'].concat(extra).join(' '), 'info');
        const outcome = await submitWhenSummaryReady(crns);
        const base = 'Added ' + plural(crns.length) + ' to the Summary';
        if (outcome === 'submitted') {
          setStatus([base + ' and clicked Submit.'].concat(extra, ['Check WebCat\u2019s messages and your schedule for the result.']).join(' '), tone);
        } else if (outcome === 'summary') {
          setStatus(base + ', but the Summary didn\u2019t list them in time, so I did NOT submit. Review it and click Submit yourself.', 'warn');
        } else {
          setStatus(base + ', but the Submit button isn\u2019t available (WebCat may be showing an error). Check the Summary.', 'warn');
        }
        return;
      }
      setStatus(['Added ' + plural(crns.length) + ' to the Summary.'].concat(extra, ['Review them, then click Submit to register.']).join(' '), tone);
    } else {
      setStatus(['Filled ' + plural(crns.length) + '.'].concat(extra, ['Click Add to Summary, then Submit.']).join(' '), tone);
    }
  }

  // ------------------------------------------------------------------ loop
  async function tick() {
    const { onPage1, onPage2 } = pageState();
    if (!onPage1 && !onPage2) {
      setStatus('Open Registration \u2192 Register for Classes to begin.', 'info', { chip: false });
      return;
    }
    if (!isActive()) {
      setStatus('Autofill is off. Turn it on, or press Run now.', 'info', { chip: false });
      return;
    }
    const rows = getClasses();
    if (!cfg.term && !cfg.rac && !rows.length) {
      setStatus('Enter your term, RAC code and CRNs in the panel.', 'info', { chip: false });
      return;
    }
    if (onPage2) {
      if (document.readyState !== 'complete') return; // let Banner's own scripts finish
      await handleCrnPage(rows);
      return;
    }
    await handleTermPage();
  }

  let ticking = false;
  async function safeTick() {
    if (ticking) return;
    ticking = true;
    try { await tick(); } catch (e) { console.warn('[WQR] autofill error:', e); } finally { ticking = false; }
  }

  function runNow() {
    flushSave().then(() => {
      ss.set(FORCE_KEY, String(Date.now() + 2 * 60 * 1000)); // stays active across the next page load
      ss.del(ADDED_KEY);
      resetRunState();
      setStatus('Running...', 'info');
      safeTick();
    });
  }

  // ------------------------------------------------------------------ init
  (async function init() {
    await loadCfg();
    (document.body || document.documentElement).appendChild(host);
    renderRows();
    syncUi();
    setStatus('Ready.', 'info', { chip: false });
    if (cfg.open) scheduleNames(300);

    ext.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[KEY]) {
        adoptStored(changes[KEY].newValue);
        syncUi();
      }
    });

    safeTick();
    setInterval(safeTick, 1500);
    let debounce = null;
    new MutationObserver(() => {
      clearTimeout(debounce);
      debounce = setTimeout(safeTick, 300);
    }).observe(document.documentElement, { childList: true, subtree: true });

    // Test hook (only exists when a test harness sets window.__WQR_TEST__ first).
    if (window.__WQR_TEST__) window.__WQR_TEST__.api = { root, runNow, runCheck, getCfg: () => cfg };
  })();
})();
