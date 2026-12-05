// WebCat Quick Register - background script.
// Looks up class info on the public UNH course catalog (courses.unh.edu) for the content
// script, which can't fetch that host itself (CORS). Works as a Chrome MV3 service worker
// and as a Firefox MV3 background script. No DOM APIs are used on purpose.
const ext = globalThis.browser || globalThis.chrome;

const COURSES_BASE = 'https://courses.unh.edu';
const CACHE_MS = 10 * 60 * 1000;
const cache = new Map(); // "termCode:crn" -> { t, section }

function decodeEntities(str) {
  return String(str == null ? '' : str)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// Raw text following `opener`, up to the next tag.
function textUntilTag(str, opener) {
  const i = String(str).indexOf(opener);
  if (i < 0) return '';
  return decodeEntities(String(str).slice(i + opener.length).split('<')[0]);
}

// Text inside the <div> that starts with one of `labels` ("<b>Prerequisite(s):</b>").
function requirementText(html, labels) {
  for (const label of labels) {
    const i = String(html).indexOf(label);
    if (i < 0) continue;
    let seg = String(html).slice(i + label.length);
    const end = seg.indexOf('</div>');
    if (end >= 0) seg = seg.slice(0, end);
    const out = decodeEntities(seg.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (out) return out;
  }
  return '';
}

// "8:10am" -> "0810", "12:00pm" -> "1200". null on junk.
function parseCourseTime(raw) {
  const s = String(raw || '').replace(/\s+/g, '').toLowerCase();
  const m = s.match(/^(\d{1,2}):(\d{2})(am|pm)$/);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (m[3] === 'pm' && h < 12) h += 12;
  if (m[3] === 'am' && h === 12) h = 0;
  return String(h).padStart(2, '0') + String(min).padStart(2, '0');
}

// "11:10am - 12:00pm" -> { start: "1110", end: "1200" }. null on junk.
function parseCourseTimeRange(raw) {
  const m = String(raw || '').trim().match(/(\d{1,2}:\d{2}\s*[ap]m)\s*[-\u2013\u2014]\s*(\d{1,2}:\d{2}\s*[ap]m)/i);
  if (!m) return null;
  const start = parseCourseTime(m[1]);
  const end = parseCourseTime(m[2]);
  if (start === null || end === null) return null;
  return { start, end };
}

// "MWF" / "T R" -> ["M","W","F"]
function parseDaysStr(raw) {
  const out = [];
  for (const ch of String(raw || '')) {
    const u = ch.toUpperCase();
    if ('MTWRFSU'.includes(u) && !out.includes(u)) out.push(u);
  }
  return out;
}

// Parses the public section page at /class/{termCode}/{crn}.
function parseCoursePageHtml(html, crn) {
  const section = {
    crn: String(crn), code: '', section: '', component: '', title: '', credits: '', classSize: null,
    days: [], start: '', end: '', building: '', room: '', campus: '', instructor: '',
    prereqs: '', coreqs: '', equivalents: '',
  };

  // Title: og:title ("CS 501 (01) - Professional Ethics ...") or <title>.
  let title = String((html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']*)["']/i) || ['', ''])[1])
    || String((html.match(/<title>([\s\S]*?)<\/title>/i) || ['', ''])[1]);
  title = decodeEntities(title).replace(/\|\s*Course Search\s*$/i, '').trim();
  // "CHEM 403 (L05) - General Chemistry I". Section tokens are not always numeric (L01, LM1, NL1, M1).
  const tm = title.match(/^(.+?)\s+\(([A-Za-z0-9]{1,5})\)\s*-\s*(.+)$/);
  if (tm) {
    section.section = tm[2].toUpperCase();
    section.code = tm[1].replace(/\s+/g, ' ') + '-' + section.section;
    section.title = tm[3];
  } else {
    section.title = title;
  }

  const subtitleM = html.match(/<h2[^>]*class=["'][^"']*\bsubtitle\b[^"']*["'][^>]*>([\s\S]*?)<\/h2>/i);
  if (subtitleM) section.component = decodeEntities(subtitleM[1].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

  section.credits = textUntilTag(html, '<strong>Credits:</strong>');
  // Class Size sits inside a tooltip span: ...>22&nbsp;<i ...</span>
  const sizeIdx = String(html).indexOf('<strong>Class Size:</strong>');
  if (sizeIdx >= 0) {
    const sizeAfter = String(html).slice(sizeIdx + '<strong>Class Size:</strong>'.length);
    const sizeM = sizeAfter.match(/>([\d,]+)[^<>]{0,40}</);
    if (sizeM) section.classSize = parseInt(sizeM[1].replace(/,/g, ''), 10);
  }

  const instrBlock = (html.match(/<b>Instructors:<\/b>([\s\S]{0,600}?)<\/div>/i) || ['', ''])[1];
  if (instrBlock) {
    const names = [];
    const aRe = /<a[^>]*href=["']mailto:[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
    let am;
    while ((am = aRe.exec(instrBlock)) !== null) names.push(decodeEntities(am[1]));
    section.instructor = names.length ? names.join(', ') : decodeEntities(instrBlock.replace(/<[^>]*>/g, ' ')).trim();
  }

  const campusM = html.match(/\/timeroom\?campus=\d+"[^>]*>([\s\S]*?)<\/a>/i);
  if (campusM) section.campus = decodeEntities(campusM[1]);

  section.prereqs = requirementText(html, [
    '<b>Prerequisite(s):</b>', '<b>Prerequisite:</b>', '<b>Prerequisites:</b>',
    '<b>Pre-Requisite(s):</b>', '<b>Pre-Requisite:</b>', '<b>Pre-Requisites:</b>',
  ]);
  section.coreqs = requirementText(html, [
    '<b>Co-Requisite:</b>', '<b>Co-Requisites:</b>', '<b>Co-Requisite(s):</b>',
    '<b>Corequisite:</b>', '<b>Corequisites:</b>', '<b>Corequisite(s):</b>',
    '<b>Co-requisite:</b>', '<b>Co-requisites:</b>', '<b>Co-requisite(s):</b>',
  ]);
  section.equivalents = requirementText(html, ['<b>Equivalent(s):</b>', '<b>Equivalent:</b>']);

  // Times & Locations: rows of Start Date | End Date | Days | Time | Location
  const tableM = html.match(/Times\s*&amp;\s*Locations([\s\S]*?)<\/table>/i) || html.match(/Times\s*&\s*Locations([\s\S]*?)<\/table>/i);
  if (tableM) {
    const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
    const rows = [];
    let rm;
    while ((rm = trRe.exec(tableM[1])) !== null) rows.push(rm[1]);
    let picked = false;
    for (let r = 1; r < rows.length && !picked; r++) { // rows[0] is the header row
      const cells = [];
      const tdRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
      let cm;
      while ((cm = tdRe.exec(rows[r])) !== null) cells.push(decodeEntities(cm[1].replace(/<[^>]*>/g, ' ')));
      if (cells.length < 4) continue;
      const days = parseDaysStr(cells[2]);
      const tRange = parseCourseTimeRange(cells[3]);
      if (!days.length && !tRange) continue; // "TBA" / "Hours Arranged" row
      picked = true;
      section.days = days;
      const loc = (cells[4] || '').trim();
      const locM = loc.match(/^([A-Za-z]{2,6})\s+(.+)$/);
      if (locM) { section.building = locM[1]; section.room = locM[2]; } else { section.building = loc; }
      if (tRange) { section.start = tRange.start; section.end = tRange.end; }
    }
  }
  return section;
}

async function fetchCourseSection(termCode, crn) {
  const url = COURSES_BASE + '/class/' + encodeURIComponent(termCode) + '/' + encodeURIComponent(crn);
  const res = await fetch(url, { credentials: 'omit' });
  const notFound = { crn: String(crn), error: 'No section found for CRN ' + crn + ' in that term (' + termCode + ').' };
  if (res.status === 404) return notFound;
  if (!res.ok) throw new Error('courses.unh.edu returned HTTP ' + res.status);
  const html = await res.text();
  if (/<title>\s*Page not found/i.test(html)) return notFound;
  return parseCoursePageHtml(html, crn);
}

async function lookup(termCode, crn, fresh) {
  const key = termCode + ':' + crn;
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.t < CACHE_MS) return hit.section;
  const section = await fetchCourseSection(termCode, crn);
  if (!section.error) cache.set(key, { t: Date.now(), section });
  return section;
}

ext.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'WQR_FETCH_SECTION') return undefined;
  if (sender && sender.id && ext.runtime.id && sender.id !== ext.runtime.id) return undefined; // our own scripts only
  const termCode = String(msg.termCode || '');
  const crn = String(msg.crn || '');
  if (!/^\d{6}$/.test(termCode) || !/^\d{5}$/.test(crn)) {
    sendResponse({ crn, error: 'Invalid term code or CRN.' });
    return undefined;
  }
  lookup(termCode, crn, !!msg.fresh).then(sendResponse, (e) => {
    sendResponse({ crn, error: 'Could not reach courses.unh.edu (' + ((e && e.message) || e) + ').' });
  });
  return true; // keep the channel open for the async response
});
