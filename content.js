// WebCat Quick Register - content script (no build step, no dependencies).
// Adds a small toggleable overlay to UNH WebCat registration pages and can
// autofill: term -> RAC code -> Continue -> CRNs -> Add to Summary.
// It NEVER clicks Submit; the final registration click is always yours.
(() => {
  'use strict';
  if (window.top !== window.self) return;
  if (window.__wqrLoaded) return;
  window.__wqrLoaded = true;

  const ext = globalThis.browser || globalThis.chrome;
  const KEY = 'wqr_settings_v1';
  const FORCE_KEY = 'wqr_force_until'; // sessionStorage: "Run now" stays active across page loads
  const ADDED_KEY = 'wqr_added_sig';   // sessionStorage: CRNs already added in this tab
  const DEFAULTS = {
    enabled: true,          // autofill on/off
    open: true,             // overlay panel open/closed
    term: '',
    rac: '',
    crnsText: '',
    autoContinue: true,     // click Continue after the RAC is filled
    autoAddToSummary: true, // click Add to Summary after the CRNs are filled
  };
  let cfg = { ...DEFAULTS };

  // ---------------------------------------------------------------- helpers
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

  function parseCrns(text) {
    const tokens = String(text || '').split(/[\s,;]+/).filter(Boolean);
    return Array.from(new Set(tokens.filter((t) => /^\d{5}$/.test(t)))).slice(0, 20);
  }

  const ss = {
    get(k) { try { return window.sessionStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { window.sessionStorage.setItem(k, v); } catch (e) { /* ignore */ } },
    del(k) { try { window.sessionStorage.removeItem(k); } catch (e) { /* ignore */ } },
  };
  const isForced = () => Number(ss.get(FORCE_KEY) || 0) > Date.now();
  const isActive = () => cfg.enabled || isForced();

  // ---------------------------------------------------------------- storage
  async function loadCfg() {
    try {
      const r = await ext.storage.local.get(KEY);
      cfg = { ...DEFAULTS, ...(r && r[KEY] ? r[KEY] : {}) };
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

  // --------------------------------------------------------------------- UI
  const CSS = `
    :host { all: initial; }
    [hidden] { display: none !important; }
    * { box-sizing: border-box; }
    .wrap { display: flex; flex-direction: column; align-items: flex-end; gap: 8px;
            font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #e5ecff; }
    .pill { display: inline-flex; align-items: center; gap: 8px; cursor: pointer;
            background: #0b1b3a; color: #fff; border: 1px solid #2f5bb0; border-radius: 999px;
            padding: 6px 14px; font: inherit; font-weight: 600; box-shadow: 0 4px 14px rgba(0,0,0,.35); }
    .pill:hover { background: #12306a; }
    .dot { width: 9px; height: 9px; border-radius: 50%; background: #7b8794; }
    .dot.on { background: #38d27a; box-shadow: 0 0 6px #38d27a; }
    .chip { max-width: 300px; padding: 6px 10px; border-radius: 8px; background: #0f172a; border: 1px solid #27406f;
            box-shadow: 0 4px 14px rgba(0,0,0,.35); }
    .chip[data-tone="ok"] { border-color: #38d27a; }
    .chip[data-tone="warn"] { border-color: #ffb347; }
    .chip[data-tone="error"] { border-color: #ff6b6b; }
    .panel { width: 310px; max-height: calc(100vh - 120px); overflow: auto; padding: 12px 14px 12px;
             background: #0f172a; border: 1px solid #27406f; border-radius: 12px;
             box-shadow: 0 12px 34px rgba(0,0,0,.45); }
    .panel header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
    .panel header strong { font-size: 14px; }
    .x { background: none; border: 0; color: #9db2e0; font-size: 20px; line-height: 1; cursor: pointer; padding: 0 4px; }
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
    .field > label { display: block; font-weight: 600; margin-bottom: 3px; }
    .field input, .field textarea { width: 100%; background: #0a1020; color: #fff; border: 1px solid #33496f;
                                    border-radius: 8px; padding: 7px 9px; font: inherit; }
    .field textarea { resize: vertical; min-height: 90px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .field input:focus, .field textarea:focus { outline: 2px solid #4da3ff; outline-offset: 0; border-color: #4da3ff; }
    .field small { display: block; margin-top: 3px; color: #9db2e0; font-size: 11.5px; }
    .field small.warn { color: #ffb347; }
    .inline { display: flex; gap: 6px; }
    .check { display: flex; align-items: flex-start; gap: 8px; margin: 6px 0; cursor: pointer; color: #cdd9f5; }
    .check input { margin-top: 2px; }
    .buttons { display: flex; gap: 8px; align-items: center; margin-top: 10px; }
    button.primary { background: #2f6fe0; color: #fff; border: 0; border-radius: 8px; padding: 7px 14px; font: inherit; font-weight: 600; cursor: pointer; }
    button.primary:hover { background: #4283f0; }
    button.ghost { background: transparent; color: #b9c9ee; border: 1px solid #33496f; border-radius: 8px; padding: 6px 10px; font: inherit; cursor: pointer; }
    button.ghost:hover { background: #17223c; color: #fff; }
    .saved { margin-left: auto; color: #38d27a; font-size: 11.5px; opacity: 0; transition: opacity .2s; }
    .saved.show { opacity: 1; }
    .status { margin-top: 10px; padding: 8px 10px; border-radius: 8px; background: #0a1020; border: 1px solid #27406f; min-height: 36px; }
    .status[data-tone="ok"] { border-color: #38d27a; }
    .status[data-tone="warn"] { border-color: #ffb347; }
    .status[data-tone="error"] { border-color: #ff6b6b; }
    .foot { margin: 8px 0 0; color: #8398c4; font-size: 11.5px; }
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
        <div class="field">
          <label for="crns">CRNs</label>
          <textarea id="crns" rows="5" spellcheck="false" placeholder="One per line, or separated by commas"></textarea>
          <small id="crnInfo"></small>
        </div>
        <label class="check"><input type="checkbox" id="autoContinue"><span>Click Continue after the RAC is filled</span></label>
        <label class="check"><input type="checkbox" id="autoAdd"><span>Click Add to Summary after the CRNs are filled</span></label>
        <div class="buttons">
          <button class="primary" id="run" type="button">Run now</button>
          <button class="ghost" id="clear" type="button">Clear</button>
          <span class="saved" id="saved">Saved &#10003;</span>
        </div>
        <div class="status" id="status" role="status" aria-live="polite"></div>
        <p class="foot">Submit is never clicked. You always confirm the registration yourself.</p>
      </section>
    </div>`;
  const $ = (id) => root.getElementById(id);
  const el = {
    chip: $('chip'), pill: $('pill'), dot: $('dot'), panel: $('panel'), close: $('close'),
    enabled: $('enabled'), term: $('term'), rac: $('rac'), showRac: $('showRac'), crns: $('crns'),
    crnInfo: $('crnInfo'), autoContinue: $('autoContinue'), autoAdd: $('autoAdd'),
    run: $('run'), clear: $('clear'), saved: $('saved'), status: $('status'),
  };

  function setIfIdle(input, value) {
    if (root.activeElement !== input && input.value !== value) input.value = value;
  }

  function updateCrnInfo() {
    const tokens = el.crns.value.split(/[\s,;]+/).filter(Boolean);
    const valid = parseCrns(el.crns.value);
    const bad = tokens.filter((t) => !/^\d{5}$/.test(t));
    let msg = valid.length + (valid.length === 1 ? ' CRN' : ' CRNs');
    if (bad.length) msg += ' \u00b7 ignoring ' + bad.length + (bad.length === 1 ? " that isn't" : " that aren't") + ' 5 digits';
    el.crnInfo.textContent = msg;
    el.crnInfo.className = bad.length ? 'warn' : '';
  }

  function syncUi() {
    el.enabled.checked = !!cfg.enabled;
    el.autoContinue.checked = !!cfg.autoContinue;
    el.autoAdd.checked = !!cfg.autoAddToSummary;
    setIfIdle(el.term, cfg.term);
    setIfIdle(el.rac, cfg.rac);
    setIfIdle(el.crns, cfg.crnsText);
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

  // Autosave the text fields shortly after typing stops.
  let saveTimer = null;
  let savedTimer = null;
  function flushSave() {
    clearTimeout(saveTimer);
    saveTimer = null;
    return saveCfg({ term: el.term.value.trim(), rac: el.rac.value, crnsText: el.crns.value }).then(() => {
      el.saved.classList.add('show');
      clearTimeout(savedTimer);
      savedTimer = setTimeout(() => el.saved.classList.remove('show'), 1200);
    });
  }
  function scheduleSave() {
    updateCrnInfo();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flushSave, 450);
  }

  for (const field of [el.term, el.rac, el.crns]) {
    field.addEventListener('input', scheduleSave);
    field.addEventListener('blur', () => { if (saveTimer) flushSave(); });
  }
  el.pill.addEventListener('click', () => saveCfg({ open: !cfg.open }));
  el.close.addEventListener('click', () => saveCfg({ open: false }));
  el.enabled.addEventListener('change', () => {
    saveCfg({ enabled: el.enabled.checked });
    if (el.enabled.checked) { resetRunState(); safeTick(); }
  });
  el.autoContinue.addEventListener('change', () => saveCfg({ autoContinue: el.autoContinue.checked }));
  el.autoAdd.addEventListener('change', () => saveCfg({ autoAddToSummary: el.autoAdd.checked }));
  el.showRac.addEventListener('click', () => {
    const show = el.rac.type === 'password';
    el.rac.type = show ? 'text' : 'password';
    el.showRac.textContent = show ? 'Hide' : 'Show';
  });
  el.clear.addEventListener('click', () => {
    if (!window.confirm('Clear the saved term, RAC code and CRNs?')) return;
    el.term.value = ''; el.rac.value = ''; el.crns.value = '';
    flushSave();
  });
  el.run.addEventListener('click', () => runNow());
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') saveCfg({ open: false }); });
  document.addEventListener('keydown', (e) => {
    if (e.altKey && e.shiftKey && e.code === 'KeyR') { e.preventDefault(); saveCfg({ open: !cfg.open }); }
  }, true);

  // ------------------------------------------------------------- automation
  let termSelectionHandled = false;
  let lastRacEl = null;
  let continueClicked = false;
  let crnsDone = false;
  let crnFillPasses = 0;
  let clearedAddedFlag = false;

  function resetRunState() {
    termSelectionHandled = false;
    lastRacEl = null;
    continueClicked = false;
    crnsDone = false;
    crnFillPasses = 0;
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

  async function handleCrnPage(crns) {
    if (crnsDone) return;
    if (!crns.length) { setStatus('No valid CRNs saved yet. Add them in the panel.', 'warn'); return; }

    const sig = crns.join(',');
    if (!isForced() && ss.get(ADDED_KEY) === sig) {
      crnsDone = true; // avoid re-adding the same CRNs when this page is simply reloaded
      setStatus('These CRNs were already added in this tab. Press "Run now" to add them again.', 'info');
      return;
    }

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
    setStatus('Filling ' + crns.length + ' CRN' + (crns.length === 1 ? '' : 's') + '...', 'info');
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

    // 4. Add to Summary only loads the CRNs into the Summary panel. It does NOT register
    //    anything. Submit (#saveButton) is deliberately never touched by this extension.
    await sleep(300);
    if (!crnsAllFilled(crns)) fillCrnInputs(crns);
    const add = document.getElementById('addCRNbutton');
    if (cfg.autoAddToSummary && add && !add.disabled) {
      add.click();
      ss.set(ADDED_KEY, sig);
      ss.del(FORCE_KEY); // a manual "Run now" is finished
      setStatus('Added ' + crns.length + ' CRN' + (crns.length === 1 ? '' : 's') + ' to the Summary. Review them, then click Submit to register.', 'ok');
    } else {
      setStatus('Filled ' + crns.length + ' CRN' + (crns.length === 1 ? '' : 's') + '. Click Add to Summary, then Submit.', 'ok');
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
    const crns = parseCrns(cfg.crnsText);
    if (!cfg.term && !cfg.rac && !crns.length) {
      setStatus('Enter your term, RAC code and CRNs in the panel.', 'info', { chip: false });
      return;
    }
    if (onPage2) {
      if (document.readyState !== 'complete') return; // let Banner's own scripts finish
      await handleCrnPage(crns);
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
    syncUi();
    setStatus('Ready.', 'info', { chip: false });

    ext.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[KEY]) {
        cfg = { ...DEFAULTS, ...(changes[KEY].newValue || {}) };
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
    if (window.__WQR_TEST__) window.__WQR_TEST__.api = { root, runNow, getCfg: () => cfg };
  })();
})();
