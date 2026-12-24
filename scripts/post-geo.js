// ── Every post with an address, on the Buildings map (Miriam, 6 Nov 2026: "put all posts from past and future Chutznik that
//    have an address show on the map"). The droplet knows every building's address from the squares it handed the site; it
//    reads the posts, finds a street and number that really exist ("Shamgar 12", "12 Panim Meirot", "שמגר 12") and hands the
//    site where each post belongs. Only an address that matches a real building counts — a bare street or a guess never does.
'use strict';
const SITE = (process.env.INGEST_URL || 'https://chutznik.org/api/ingest-whatsapp').replace(/\/api\/.*/, '');
const KEY = process.env.INGEST_KEY || '';
let LOG = (s) => console.log(s);
const ROWS = 16, COLS = 14;

const normHe = (s) => String(s || '').replace(/["'״׳`]/g, '').replace(/^(?:רחוב|רח|שדרות|שד)\s+/, '').replace(/\s+/g, ' ').trim();
const normEn = (s) => String(s || '').toLowerCase().replace(/['’`]/g, '').replace(/\b(?:st|street|str|rd|road|rechov|rehov|blvd|ave|avenue)\b\.?/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const skel = (s) => normEn(s).replace(/\bha\s*/g, '').replace(/tz|ts|z/g, 'z').replace(/ch|kh|h/g, 'h').replace(/v|w/g, 'v').replace(/k|q|c/g, 'k').replace(/[aeiouy ]/g, '').replace(/(.)\1+/g, '$1');

// the address book: Hebrew street → number → place; and every English spelling the map knows for that street
const ADDR_FIX = { 'יפו': { '180': [31.787112, 35.209887] } };
function buildIndex(tiles, cityNames) {
  const addr = new Map();
  for (const t of tiles) {
    if (!t || !Array.isArray(t.b) || !Array.isArray(t.o)) continue;
    const o = t.o, sc = t.sc || 1e5;
    for (const x of t.b) {
      const a = String(x[3] || ''); if (a.indexOf('|') < 0) continue;
      const [st, numS] = a.split('|'); const k = normHe(st); if (!k || !numS) continue;
      let y = 0, xx = 0, cy = 0, cx = 0, n = 0; for (let q = 4; q + 1 < x.length; q += 2) { y += x[q]; xx += x[q + 1]; cy += y; cx += xx; n++; }
      if (!n) continue;
      const lat = +(o[0] + cy / n / sc).toFixed(6), lon = +(o[1] + cx / n / sc).toFixed(6);
      const m = addr.get(k) || new Map(); addr.set(k, m);
      const parts = String(numS).split(/[–\-,]/).map((p) => p.trim()).filter(Boolean);
      const nums = new Set([String(numS).trim()]);
      for (const p of parts) { nums.add(p); const d = (p.match(/^\d+/) || [])[0]; if (d) nums.add(d); }
      if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1]) && +parts[1] > +parts[0] && +parts[1] - +parts[0] <= 8) for (let v = +parts[0]; v <= +parts[1]; v++) nums.add(String(v));
      for (const v of nums) if (!m.has(v)) m.set(v, [lat, lon, st + ' ' + numS]);
    }
  }
  const en = new Map(), sk = new Map(), enName = new Map();
  for (const nm of cityNames || []) {
    const e = nm && nm[0], h = nm && nm[1]; if (!e || !h) continue; const hk = normHe(h); if (!addr.has(hk)) continue;
    // Yaffo, never Jaffa, on every address this writes (27 Nov 2026); 'jaffa' stays below as a way people write it
    en.set(normEn(e), hk); enName.set(hk, String(e).replace(/\bJaffa\b/g, 'Yaffo'));
    const s = skel(e); if (s.length >= 3) { if (sk.has(s) && sk.get(s) !== hk) sk.set(s, null); else sk.set(s, hk); }
  }
  // spellings people use that the map does not ("Touval 7" is the map's Tuval 7: 26 Nov 2026, the Meuchedet clinic that moved there)
  for (const [alias, he] of [['touval', 'תובל'], ['tuval', 'תובל']]) { const hk = normHe(he); if (addr.has(hk) && !en.has(alias)) en.set(alias, hk); }
  // "Sderot Eshkol" is Levi Eshkol, the boulevard of Ramat Eshkol — not the one-house HaEshkol lane the bare word finds (Miriam,
  // 26 Nov 2026, a sale at "10 Sderot Eshkol": "why doesn't it have a map icon with the address")
  // Jaffa Road the way people here write it (27 Nov 2026: "Yaffo 180", "Yaffo 208" stood nowhere)
  for (const alias of ['yaffo', 'yafo', 'jaffa', 'jaffa road', 'rechov yaffo', 'derech yaffo']) { const hk = normHe('יפו'); if (addr.has(hk) && !en.has(alias)) en.set(alias, hk); }
  for (const [alias, he] of [['chaggai', 'חגי'], ['chagai', 'חגי'], ['shpitzer', 'שפיצר'], ['spitzer', 'שפיצר'], ['pitchiya', 'פתחיה'], ['pesachya', 'פתחיה'], ['alkabetz', 'אלקבץ']]) { const hk = normHe(he); if (addr.has(hk) && !en.has(alias)) en.set(alias, hk); }
  for (const alias of ['sderot eshkol', 'sderos eshkol', 'shderot eshkol', 'sd eshkol', 'sderot levi eshkol', 'sderos levi eshkol', 'shderot levi eshkol', 'sd levi eshkol']) { const hk = normHe('לוי אשכול'); if (addr.has(hk)) en.set(alias, hk); }
  // numbers the map's address book lacks, set by hand where Miriam knows the place (9 Dec 2026: "yafo 180 is around here" — the
  // building marked הטורים; the odd side of Yafo there is a whole block away). A number the book carries is never overridden.
  for (const [st0, nums] of Object.entries(ADDR_FIX)) { const st = normHe(st0); const m = addr.get(st) || new Map(); addr.set(st, m); for (const [n, g] of Object.entries(nums)) if (!m.has(n)) m.set(n, g); }
  return { addr, en, sk, enName };
}

const HE_RE = /([\u05d0-\u05ea][\u05d0-\u05ea"'׳״\- ]{1,30}?)\s+(\d{1,3}[\u05d0-\u05ea]?)(?![\d:\/.]\d|\s*(?:ש"ח|שח|₪|%|שקל|דקות|שעות|חדרים|קומה))/g;
const EN_A = /\b([A-Z][A-Za-z'’\-]+(?:\s+[A-Z][A-Za-z'’\-]+){0,3})\s+(?:St\.?|Street|Rd\.?|Road)?\s*#?(\d{1,3}[a-zA-Z]?)\b(?![:\/.,]?\d|\s*,\s*\d{1,2}\s*(?:&|and)\s*\d|\s*(?:&|and)\s*\d|\s*(?:am|pm|nis|₪|%|shekel|rooms?|bdrm|bedrooms?|years?|yrs|min|minutes|hours?|kg|cm|m2|sqm|people|kids|children|floor|th\b|st\b|nd\b|rd\b))/g;
const EN_B = /(?:^|[^\d₪$:\/.])(\d{1,3}[a-zA-Z]?)\s+([A-Z][A-Za-z'’\-]+(?:\s+[A-Z][A-Za-z'’\-]+){0,3})/g;

// a formula's stage (2 Dec 2026, Miriam: "Why does shlav one take u to the map? Isn't it the name of a formula?" — it sounded like HaSachlav)
const NOT_STREET = /^(?:shlav|shalav|stage|step|size|grade|level|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december|sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sunday|monday|tuesday|wednesday|thursday|friday|saturday|shabbos|shabbat|day|week|room|rooms|bus|line|floor|apt|apartment|age|ages|grade|size|page|chapter|kislev|tishrei|cheshvan|teves|tevet|shevat|adar|nissan|iyar|sivan|tammuz|av|elul)$/;
function lookupStreet(ix, words, he) {
  for (let k = Math.min(4, words.length); k >= 1; k--) {
    const cand = words.slice(-k).join(' ');
    if (he) { const h = normHe(cand); if (ix.addr.has(h)) { lookupStreet.k = k; return h; } const h2 = h.replace(/^[בלמה]/, ''); if (h2 !== h && ix.addr.has(h2)) { lookupStreet.k = k; return h2; } continue; }
    const e = normEn(cand); if (!e || NOT_STREET.test(e)) continue;   // "Nov 6" is a date, though Jerusalem has a Nov Street
    if (ix.en.has(e)) { lookupStreet.k = k; return ix.en.get(e); }
    const s = skel(cand); if (s.length >= 4 && ix.sk.get(s)) { lookupStreet.k = k; return ix.sk.get(s); }
    // the Ashkenazi way of saying it (26 Nov 2026: "Ponim Meiros 16", "Reishis Chochmah" found no street): a closing s is a t
    const a = skel(cand.replace(/s\b/gi, 't').replace(/\b(?:bais|beis)\b/gi, 'beit').replace(/oi|oy/gi, 'o')); if (a !== s && a.length >= 4 && ix.sk.get(a)) { lookupStreet.k = k; return ix.sk.get(a); }
    // a closing h that the map does not write (27 Nov 2026: "Imrei Binah 19", "Reishis Chochmah 23")
    for (const v of [s, a]) { const b = v.replace(/h$/, ''); if (b !== v && b.length >= 4 && ix.sk.get(b)) { lookupStreet.k = k; return ix.sk.get(b); } }
  }
  return null;
}
function aboutSpot(m, num) {
    const n = parseInt(String(num), 10); if (!(n >= 1) || /^0/.test(String(num))) return null;
    let lo = null, hi = null;
    for (const [k, g] of m) { if (!/^\d+$/.test(k)) continue; const v = +k; if ((v - n) % 2 !== 0) continue; if (v < n && n - v <= 12 && (!lo || v > lo.v)) lo = { v, g }; if (v > n && v - n <= 12 && (!hi || v < hi.v)) hi = { v, g }; }
    if (lo && hi) { const f = (n - lo.v) / (hi.v - lo.v); const d = Math.hypot((hi.g[0] - lo.g[0]) * 111000, (hi.g[1] - lo.g[1]) * 94000); if (d < 400) return [lo.g[0] + (hi.g[0] - lo.g[0]) * f, lo.g[1] + (hi.g[1] - lo.g[1]) * f]; }
    // a house one number off is across the street, which can be a block away (Yafo 182 was put on 183): the same side only
    let best = null; for (const [k, g] of m) { if (!/^\d+$/.test(k)) continue; const d = Math.abs(+k - n); if (d && d <= 2 && d % 2 === 0 && (!best || d < best.d)) best = { d, g }; }
    if (best) return [best.g[0], best.g[1]];
    const one = lo || hi; return one && Math.abs(one.v - n) <= 4 ? [one.g[0], one.g[1]] : null;
  }
function findAddress(ix, text) {
  const t = String(text || '').replace(/<[^>]+>/g, ' ').slice(0, 6000);
  // A number the map's address book does not carry (26 Nov 2026, Miriam: "there's literally a Meuchedet right next door" — the
  // clinic is at Yirmiyahu 19; the book has 18 and 20 but no 19, so it stood nowhere). The spot is then worked out from the
  // street's own numbers: halfway between the nearest numbers on the same side (13 and 25 → 19), or beside the house one or
  // two numbers away. Never further than that, and the label says "about".
  const about = aboutSpot;
  const hit = (hk, num) => { const m = ix.addr.get(hk); if (!m) return null; const n = String(num).replace(/[a-z]$/i, ''); const g = m.get(String(num)) || m.get(n); if (g) return { lat: g[0], lon: g[1], label: (ix.enName.get(hk) || hk) + ' ' + num };
    const a = about(m, n); return a ? { lat: +a[0].toFixed(6), lon: +a[1].toFixed(6), label: 'about ' + (ix.enName.get(hk) || hk) + ' ' + num, about: true } : null; };
  let m, soft = null;
  const CUE = /📍|\baddress\b|\blocat(?:ed|ion)\b|\bstreet\b|\bst\.?(?=\s|,|$)|\bre[ck]?hov\b|\bcorner of\b|רחוב|רח['׳]|כתובת|מיקום/i;
  const lineAt = (i) => { const a = t.lastIndexOf('\n', i - 1) + 1; let b = t.indexOf('\n', i); if (b < 0) b = t.length; return t.slice(a, b); };
  // a neighbourhood's name on the line itself or the line above is a cue as well: a flyer prints "RAMAT ESHKOL / MISHMAR HAGVUL 3"
  // under a "Location" the rough read of the picture dropped (Miriam, 2 Dec 2026: "Why didn't this catch the location to mark")
  const HOOD = /\b(?:ramat eshkol|romema|sanhedria|geula|maalot dafna|ma'alot dafna|givat shaul|har nof|bayit vegan|kiryat sanz|ezras torah|mekor baruch|zichron moshe|nachlaot|rechavia|rehavia|ramot|arzei habira|givat hamivtar|french hill|kiryat moshe|beit hakerem|bais hakerem|neve yaakov|ramat shlomo|katamon|talpiot|baka|givat mordechai|old city|kiryat belz|tel arza|shmuel hanavi|mattersdorf|kiryat mattersdorf|unsdorf)\b|רמת אשכול|רוממה|סנהדריה|גאולה|מעלות דפנה|גבעת שאול|הר נוף|בית וגן|קרית צאנז|עזרת תורה|מקור ברוך|זכרון משה|נחלאות|רחביה|רמות|קרית בעלז|תל ארזה/i;
  const prevLine = (i) => { const a = t.lastIndexOf('\n', i - 1); if (a <= 0) return ''; const b = t.lastIndexOf('\n', a - 1) + 1; return t.slice(b, a); };
  const take = (g) => { if (g && !g.about) return g; if (g && !soft && m) { const end = m.index + m[0].length - 1, ln = lineAt(end), pv = prevLine(end); const alone = ln.trim().length <= 32; if (CUE.test(ln) || (alone && !/📍/.test(pv) && (CUE.test(pv) || HOOD.test(pv)))) soft = g; } return null; };
  HE_RE.lastIndex = 0; while ((m = HE_RE.exec(t))) { const words = m[1].trim().split(/\s+/); const hk = lookupStreet(ix, words, true); if (hk) { const g = take(hit(hk, m[2])); if (g) return g; } }
  EN_A.lastIndex = 0; while ((m = EN_A.exec(t))) { const words = m[1].trim().split(/\s+/); const hk = lookupStreet(ix, words, false); if (hk) { const g = take(hit(hk, m[2])); if (g) return g; } }
  EN_B.lastIndex = 0; while ((m = EN_B.exec(t))) { const words = m[2].trim().split(/\s+/); for (let k = Math.min(4, words.length); k >= 1; k--) { const hk = lookupStreet(ix, words.slice(0, k), false); if (hk) { const g = take(hit(hk, m[1])); if (g) return g; break; } } }
  return soft;
}
// Every address a post's own words name, each with the words exactly as written (Miriam, 27 Nov 2026: "show each mention of an
// address as mini green ones"). Only a street and a number that really stand in the address book: never a worked-out spot.
function findAll(ix, text) {
  const t = String(text || '').replace(/<[^>]+>/g, ' ').slice(0, 9000); const out = []; const seen = new Set(); let m;
  const hit = (hk, num) => { const b = ix.addr.get(hk); if (!b) return null; const n = String(num).replace(/[a-z]$/i, ''); const g = b.get(String(num)) || b.get(n); if (g) return { lat: g[0], lon: g[1], label: (ix.enName.get(hk) || hk) + ' ' + num };
    const a = aboutSpot(b, n); return a ? { lat: +a[0].toFixed(6), lon: +a[1].toFixed(6), label: 'about ' + (ix.enName.get(hk) || hk) + ' ' + num } : null; };
  const add = (g, raw) => { raw = String(raw || '').trim(); if (!g || raw.length < 4 || raw.length > 60 || /\n/.test(raw) || seen.has(raw)) return; seen.add(raw); out.push([raw, g.lat, g.lon, g.label.slice(0, 60)]); };
  // the last k words of a run, as they stand in the text
  const tailFrom = (run, k) => { const re = /\S+/g; const at = []; let w; while ((w = re.exec(run))) at.push(w.index); return at.length >= k ? at[at.length - k] : 0; };
  const headTo = (run, k) => { const re = /\S+/g; let w, n = 0, end = run.length; while ((w = re.exec(run))) { n++; if (n === k) { end = w.index + w[0].length; break; } } return end; };
  HE_RE.lastIndex = 0; while ((m = HE_RE.exec(t)) && out.length < 12) { const words = m[1].trim().split(/\s+/); lookupStreet.k = 0; const hk = lookupStreet(ix, words, true); if (!hk) continue; const g = hit(hk, m[2]); if (!g) continue; const lead = m[1].length - m[1].trimStart().length; const run = m[1].trim(); add(g, t.slice(m.index + lead + tailFrom(run, lookupStreet.k || words.length), m.index + m[0].length)); }
  EN_A.lastIndex = 0; while ((m = EN_A.exec(t)) && out.length < 12) { const words = m[1].trim().split(/\s+/); lookupStreet.k = 0; const hk = lookupStreet(ix, words, false); if (!hk) continue; const g = hit(hk, m[2]); if (!g) continue; add(g, t.slice(m.index + tailFrom(m[1], lookupStreet.k || words.length), m.index + m[0].length)); }
  EN_B.lastIndex = 0; while ((m = EN_B.exec(t)) && out.length < 12) { const words = m[2].trim().split(/\s+/); let hk = null, kk = 0; for (let k = Math.min(4, words.length); k >= 1; k--) { lookupStreet.k = 0; const h = lookupStreet(ix, words.slice(0, k), false); if (h && lookupStreet.k === k) { hk = h; kk = k; break; } } if (!hk) continue; const g = hit(hk, m[1]); if (!g) continue;
    const s0 = m.index + m[0].indexOf(m[1]); const w0 = m.index + m[0].lastIndexOf(m[2]); add(g, t.slice(s0, w0 + headTo(m[2], kk))); }
  return out;
}
function allAddresses(ix, updates, posts) {
  const out = {};
  const each = (p, key) => { if (!p || p.deleted || (p.status && p.status !== 'public')) return; const L = findAll(ix, [p.memo, p.memoHTML].filter(Boolean).join('\n')); if (L.length) out[key] = L; };
  for (const u of updates || []) each(u, 'up_' + u.id);
  for (const p of posts || []) if (p && !p._ad && !p._cfg) each(p, String(p.id));
  return out;
}
// ── A post held at a well-known place (Miriam, 15 Nov 2026, a flyer reading "ALL @ TACHANA RISHONA": "should show on map,
//    all such instances"). A post with no street address that names one of these places as where it happens is put there.
//    Each place's spot is its own on OpenStreetMap (looked up 15 Nov 2026); three are found by their address in the map's
//    own address book. "Near the shuk" or "5 minutes from Mamilla" is not "at": a place counts only when the words before it
//    say so (@, 📍, at, in, Location:, ב…) or it stands at the head of a line — and never on a rental.
const VENUES = [
  ['The First Station', /\bfirst station\b|\btachana\s+(?:ha)?rishona\b|התחנה הראשונה/i, 31.766333, 35.224783],
  ['Beit Avi Chai', /\bbeit avi cha?i\b|בית אבי חי/i, 31.777427, 35.215856],
  ['Pardes Institute', /\bpardes\b(?!\s+(?:chana|hanna|hana|katz))/i, 31.754384, 35.214799],
  ['Israel Museum', /\bisrael museum\b|מוזיאון ישראל/i, 31.771888, 35.203387],
  ['Ramot Mall', /\bramot mall\b|קניון רמות/i, 31.817516, 35.194487],
  ['Binyanei HaUma', /\bbinyanei ha'?uma\b|בנייני האומה|\binternational convention cent(?:er|re)\b/i, 31.786256, 35.20264],
  ['Cinema City', /\bcinema city\b|סינמה סיטי/i, 31.782675, 35.203903],
  ['Jerusalem Theatre', /\bjerusalem theat(?:re|er)\b|תיאטרון ירושלים/i, 31.768918, 35.215517],
  ['Heichal Shlomo', /\bheichal shlomo\b|היכל שלמה/i, 31.775668, 35.217006],
  ['Great Synagogue', /\bgreat synagogue\b(?!\s+of\s+belz)|בית הכנסת הגדול(?!\s*(?:של|ד)?\s*בעלז)/i, 31.775766, 35.216598],
  ['Pais Arena', /\bpais arena\b|\bjerusalem arena\b|פיס ארנה/i, 31.751277, 35.194106],
  ['Teddy Stadium', /\bteddy stadium\b|אצטדיון טדי/i, 31.75112, 35.190833],
  ['Sacher Park', /\bsacher park\b|\bgan sacher\b|גן סאקר/i, 31.779868, 35.207583],
  ['Liberty Bell Park', /\bliberty bell park\b|\bgan hapa'?amon\b|גן הפעמון/i, 31.770045, 35.223178],
  ['Mamilla Mall', /\bmamilla (?:mall|avenue)\b|קניון ממילא/i, 31.777653, 35.223874],
  ['Malha Mall', /\bmal[ck]?ha mall\b|קניון מלחה/i, 31.75166, 35.18739],
  ['Machane Yehuda Market', /\bma[ck]?hane yehuda\b|שוק מחנה יהודה/i, 31.784806, 35.212372],
  ['Tower of David', /\btower of david\b|מגדל דוד/i, 31.776039, 35.228302],
  ['Bible Lands Museum', /\bbible lands museum\b|מוזיאון ארצות המקרא/i, 31.774909, 35.202449],
  ['Bloomfield Science Museum', /\bscience museum\b|מוזיאון המדע/i, 31.77838, 35.200232],
  ['Biblical Zoo', /\bbiblical zoo\b|גן החיות התנ"?כי/i, 31.746483, 35.176463],
  ['Botanical Gardens', /\bbotanical gardens?\b|הגן הבוטני/i, 31.770053, 35.199969],
  ['Ammunition Hill', /\bammunition hill\b|גבעת התחמושת/i, 31.798159, 35.22784],
  ['Friends of Zion Museum', /\bfriends of zion\b/i, 31.780134, 35.220184],
  ['Waldorf Astoria', /\bwaldorf astoria\b/i, 31.777351, 35.221518],
  ['King David Hotel', /\bking david hotel\b|מלון המלך דוד/i, 31.774348, 35.222516],
  ['Inbal Hotel', /\binbal (?:jerusalem )?hotel\b|מלון ענבל/i, 31.77052, 35.221899],
  ['Begin Heritage Center', /\bbegin (?:heritage )?cent(?:er|re)\b|מרכז (?:מורשת )?(?:מנחם )?בגין/i, 31.769269, 35.225438],
  ['Cinematheque', /\bcinematheque\b|סינמטק/i, 31.769878, 35.226015],
  ['Khan Theatre', /\bkhan theat(?:re|er)\b|תיאטרון החאן/i, 31.768412, 35.224836],
  ['Hansen House', /\bhansen house\b|בית הנסן/i, 31.767681, 35.216801],
  ['Gerard Behar Center', /\bgerard be[ch]+ar\b|ז'?ראר בכר/i, 31.780661, 35.212812],
  ['Safra Square', /\bsafra square\b|\bkikar safra\b|כיכר ספרא/i, 31.780321, 35.223731],
  ['Zion Square', /\bzion square\b|\bkikar t?zion\b|כיכר ציון/i, 31.781965, 35.219567],
  ['Hadar Mall', /\bhadar mall\b|קניון הדר/i, 31.753353, 35.213477],
  ['Yad Vashem', /\byad vashem\b|יד ושם/i, 31.774069, 35.174915],
  ['Mount Herzl', /\b(?:har|mount|mt\.?) herzl\b|הר הרצל/i, 31.772361, 35.181634],
  ['Nishmat', /\bnishmat\b/i, 31.748765, 35.20248],
  ['Ohr Somayach', /\bohr som[ae]y?ach\b/i, 31.793917, 35.225732],
  ['Hurva Synagogue', /\bhurva\b|בית הכנסת החורבה/i, 31.775333, 35.231344],
  ['Museum of Tolerance', /\bmuseum of tolerance\b|מוזיאון הסובלנות/i, 31.779131, 35.220072],
  ["Sultan's Pool", /\bsultan'?s pool\b|בריכת הסולטן/i, 31.771786, 35.226253],
  ['Haas Promenade', /\bhaas promenade\b|טיילת האס/i, 31.754737, 35.231248],
  ['Independence Park', /\bindependence park\b|\bgan ha'?atzma'?ut\b|גן העצמאות/i, 31.777408, 35.21853],
  ['Train Theater', /\btrain theat(?:re|er)\b|תיאטרון הקרון/i, 31.768439, 35.2225],
  ["Mishkenot Sha'ananim", /\bmishkenot sha'?ananim\b|משכנות שאננים/i, 31.770863, 35.224919],
  ['YMCA', /\bymca\b|ימק"?א/i, 31.774287, 35.221463],
  ['Shaare Zedek', /\bsha'?are[iy]? [tz]+edek\b|שערי צדק/i, 31.773036, 35.185597],
  ['Nitzanim Shul', /\bnitzanim (?:shul|synagogue)\b/i, 31.759042, 35.216244],
  // places posts name as where a thing is held (Miriam, 30 Nov 2026, a women's evening "at the Nevat Yisrael pool" that stood on
  // its organiser's office: "It's a pool. Make it on map and location here. And find all other such kind of things and find
  // their location"). Each spot is the place's own on OpenStreetMap (looked up 30 Nov 2026) or its address in the map's book.
  ['Nevat Yisrael pool', /\bn[ae]v[ao]t y?isr[ae]{1,2}l\b|\bneot y?isr[ae]{1,2}l pool\b|בריכת נוות ישראל/i, 'שמואל הנביא', '24'],
  ['National Library', /\bnational library\b|הספרי?יה הלאומית/i, 31.776615, 35.203266],
  ['Muslala Rooftop', /\bmuslala\b|מוסללה/i, 31.784107, 35.214531],
  ['Hadassah Ein Kerem', /\bhadass?ah?,? ein k[ae]rem\b|הדסה עין כרם|\btenn?enbaum hall\b|אולם טננבאום/i, 31.764957, 35.150017],
  ['Ein Yael', /\bein ya'?el\b|עין יעל/i, 31.743277, 35.177723],
  ['Hadarya', /\bhadarya\b|הדריה/i, 31.746907, 35.213537],
  ['Ramada Jerusalem', /\bramada (?:jerusalem )?hotel\b|\bramada jerusalem\b|מלון רמדה/i, 31.783456, 35.196608],
  ['House of Quality', /\bhouse of quality\b|בית אות המוצר/i, 31.768896, 35.225946],
  ['Western Wall', /\bwestern wall\b|\bkotel\b(?!\s+tunnels?)|הכותל המערבי/i, 31.776747, 35.234448],
  ['YOLO Bakery', /\byolo['’]?s? bakery\b/i, 31.784516, 35.21454],
  ['Yismach Moshe halls', /\byismach moshe\b|ישמח משה/i, 31.791783, 35.206382],
  ['Beit Mazia Theater', /\bbeit mazia\b|בית מזי"?א/i, 31.782148, 35.215141],
  ["Nefesh B'Nefesh Aliyah Campus", /\bnefesh b['’]?nefesh (?:aliyah |jerusalem )?campus\b|\bnbn (?:aliyah |jerusalem )?campus\b/i, 31.782675, 35.203903],
  ['Prima Palace Hotel', /\bprima palace\b|פרימה פאלאס/i, 'פינס', '6'],
  // these three by their address in the map's own book
  ['OU Israel Center', /\bou israel cent(?:er|re)\b/i, 'קרן היסוד', '22'],
  ['Kivun Center', /\bkivun cent(?:er|re)\b|מרכז כיוון/i, 'הצבי', '5'],
  ['Romema Community Center', /\bromema community (?:cent(?:er|re)|council|administration)\b|מי?נהל ה?קהילתי רוממה|\b02[-\s]?313[-\s]?2275\b/i, 'זכרון יעקב', '5'],
];
// a place that runs its own events (Miriam, 15 Nov 2026, an event of the Romema community centre that only named it as the
// organiser: no "View on map"): on an event, its name anywhere is enough — the organiser's own hall is where it is held
const V_HOSTS = new Set(['Romema Community Center', 'OU Israel Center', 'Beit Avi Chai', 'Pardes Institute', 'Nishmat', 'Kivun Center', 'Begin Heritage Center', 'Israel Museum', 'Bible Lands Museum', 'Bloomfield Science Museum',
  'Tower of David', 'Friends of Zion Museum', 'Botanical Gardens', 'Biblical Zoo', 'Cinematheque', 'Khan Theatre', 'Jerusalem Theatre', 'Train Theater', 'Hansen House', 'Museum of Tolerance', 'Yad Vashem', 'National Library', 'Ein Yael', 'Ramada Jerusalem', 'House of Quality', 'YOLO Bakery', 'Beit Mazia Theater', "Nefesh B'Nefesh Aliyah Campus"]);
const V_NEAR = /(?:\bnear(?:by)?|\bclose to|\bnext to|\bsteps? (?:from|to|away)|\bwalk(?:ing)?(?: distance)?(?: from| to)?|\bmin(?:ute)?s?\.? (?:from|to|walk|away)|\bacross from|\bopposite|\bbehind|\bbeside|\bby the|\btoward|\bview of|\boverlooking|\bbetween|\bdeliver\w*(?: to)?|ליד|קרוב|סמוך|מול|דקות|הליכה|משלוח\w*)[^\n.!?]{0,40}$/i;
const V_AT = /(?:@|📍|\bat|\bin|\binside|\bvenue|\blocation|\bwhere|\bplace|\bmeet(?:ing)? (?:at|in)|מיקום|מקום|כתובת|איפה)\s*[:\-–]?\s*(?:the\s+|ה)?(?:new\s+|beautiful\s+|famous\s+)?[*_"“]*$|(?:^|[\s(])[בל]ה?$/i;
const V_RENTAL = /rent|apartment|sublet|real estate|housing|דירה|השכרה/i;
const HOME_POST = /rental|for sale|real estate|housing/i;
// strict (30 Nov 2026): true — only a place the words say the thing is held AT ("at the Nevat Yisrael pool", "📍 Hadarya",
// "in the National Library"); 'title' — only a place named in the title. Not a host named somewhere in the words. For an
// event such a place comes before any street address in the post, which is often the organiser's office.
function findVenue(ix, p, strict) {
  if (!p || V_RENTAL.test([].concat(p.types || [], p.category || []).join(' '))) return null;
  const t = [p.title, p.memo, p.picText].filter(Boolean).join('\n').replace(/<[^>]+>/g, ' ').slice(0, 6000);
  const titleLen = String(p.title || '').length;
  // a trip or tour is held somewhere else than its organiser's hall or the office that takes the bookings: only a place in its title counts
  const isTour = /\b(?:tours?|trips?|outing|hike|excursion)\b|טיול|סיור|נסיעה/i.test(String(p.title || '') + ' ' + String(p.memo || '').slice(0, 400));
  const isEvent = /event/i.test([].concat(p.types || [], p.category || []).join(' '));
  for (const v of VENUES) {
    const re = new RegExp(v[1].source, 'gi'); let m;
    while ((m = re.exec(t))) {
      const before = t.slice(Math.max(0, m.index - 60), m.index); const line = before.slice(before.lastIndexOf('\n') + 1);
      if (V_NEAR.test(line)) continue;
      const atHead = /^[\s*_•·\-–—:|]*$/.test(line);
      const inTitle = m.index < titleLen, host = isEvent && V_HOSTS.has(v[0]);
      if (isTour && !inTitle) continue;
      if (strict ? (/^[\d\s-]+$/.test(m[0]) || !(strict === 'title' ? inTitle : V_AT.test(line))) : (/^[\d\s-]+$/.test(m[0]) ? !host : !(V_AT.test(line) || atHead || inTitle || host))) continue;   // a phone number alone says who runs it, not where: only for a host's own event
      if (typeof v[2] === 'number') return { lat: v[2], lon: v[3], label: v[0] };
      const book = ix && ix.addr && ix.addr.get(normHe(v[2])); const g = book && book.get(String(v[3]));
      if (g) return { lat: g[0], lon: g[1], label: v[0] };
      break;
    }
  }
  return null;
}
// a health fund's branch, named by its street: "Meuchedet clinic - Yirmiyahu 19", "at the Meuchedet Yirmiyahu clinic"
const FUND = '(meu[c]?hedet|maccabi|clalit|leumit)';
const BRANCH_A = new RegExp('\\b' + FUND + '\\s+((?:[A-Z][A-Za-z\'’-]+\\s+){1,3})(?:clinic|branch|center|centre)\\b', 'i');
const BRANCH_B = new RegExp('\\b' + FUND + '\\b[^\\n]{0,24}?\\b(?:clinic|branch)\\s*[-–—:,]\\s*((?:[A-Z][A-Za-z\'’-]+\\s*){1,3})\\b', 'i');
function branchKey(text) { const t = String(text || ''); const m = BRANCH_A.exec(t) || BRANCH_B.exec(t); if (!m) return ''; const st = skel(m[2].replace(/s\b/gi, 't')); return st.length >= 3 ? m[1].toLowerCase().replace('meuhedet', 'meuchedet') + '|' + st : ''; }
function geocodePosts(ix, updates, posts) {
  const out = {}; const later = []; const branches = new Map();
  const each = (p, key) => {
    if (!p || p.deleted || (p.status && p.status !== 'public')) return;
    // the title and the address field are addresses by their place: marked, so a number the map lacks may be worked out there
    let text = [p.title ? '📍 ' + p.title : '', p.memo, p.contactAddress ? '📍 ' + p.contactAddress : '', p.picText].filter(Boolean).join('\n');
    // a home to rent or to buy stands where the home is, never at the agent's office or at the place it says it is near (Miriam,
    // 24 Dec 2026: "Anywhere that the location and post have no connection" — an agency's every listing stood on "Main Office:
    // 35 Emek Refaim"). What follows "office" on its line, and what follows "near", "next to", "across from", is not read for it.
    if (HOME_POST.test([].concat(p.types || [], p.category || []).join(' '))) text = text.replace(/(?:\b(?:main|our|head)\s+offices?\b|\boffices?\s*[:–-]|משרדנו|משרד\s+ראשי|המשרד\s*[:–-])[^\n]{0,90}/gi, ' ').replace(/(?:\bnear(?:by)?|\bnext\s+to|\bclose\s+to|\bacross\s+from|\bopposite|\bwalk(?:ing)?\s+(?:distance\s+)?(?:to|from)|\bminutes?\s+(?:walk\s+)?(?:to|from)|ליד|מול|קרוב\s+ל)[^\n.!]{0,70}/gi, ' ');
    // an event: the place its title names, or the place its words say it is held at, comes before a street address (which is
    // often the organiser's office). Anything else — a doctor, a shop, a question — keeps its own address first.
    const ev = /event/i.test([].concat(p.types || [], p.category || []).join(' '));
    let g = (ev && (findVenue(ix, p, 'title') || findVenue(ix, p, true))) || findAddress(ix, text) || findVenue(ix, p);
    // nothing in the post itself: an address someone gave in a reply puts it on the map (Miriam, 9 Dec 2026: "a small text can
    // flash to add a location to a comment so it can register somewhere"). Chutznik's own replies never count.
    if (!g) { const cm = (Array.isArray(p.comments) ? p.comments : []).filter((c) => c && c.content && !c._chutznik && !c._welcome && !c.deleted).map((c) => String(c.content).replace(/<[^>]+>/g, ' ')).join('\n').slice(0, 4000);
      if (cm) g = findAddress(ix, cm); }
    if (g) { out[key] = [g.lat, g.lon, g.label.slice(0, 60)]; const bk = branchKey(String(p.title || '')); if (bk && !branches.has(bk)) branches.set(bk, out[key]); }
    else later.push([p, key, text]);
  };
  for (const u of updates || []) each(u, 'up_' + u.id);
  for (const p of posts || []) if (p && !p._ad && !p._cfg) each(p, String(p.id));
  // whoever works at a branch that is on the map stands where the branch stands
  for (const [p, key, text] of later) { const bk = branchKey(text); const g = bk && branches.get(bk); if (g) out[key] = [g[0], g[1], String(g[2]).slice(0, 60)]; }
  return out;
}

// ── An address in another town (Miriam, 6 Dec 2026, a CPA "Based in Kfar Chabad (HaBaal Shem Tov 8)": "why is there no address
//    on map!!! there are so many mistakes like this. fix past and future forever"). The address book is Jerusalem's own; a post
//    that names another town beside a street and a number is looked up on OpenStreetMap: the house, else the street, else the
//    town itself — the label always says the address as written and the town. Each address is looked up once and remembered.
const TOWNS = [
  ['Kfar Chabad', /\bkfar cha?bad\b|כפר חב"?ד/i, 31.98858, 34.84737, 'כפר חב"ד'],
  ['Beit Shemesh', /\b(?:ramat\s+)?be[iy]t\s+shemesh\b|\brbs\b|בית שמש/i, 31.74621, 34.98868, 'בית שמש'],
  ['Beitar Illit', /\bbei?tar(?:\s+ill?it)?\b|ביתר עילית/i, 31.70185, 35.10732, 'ביתר עילית'],
  ['Modiin Illit', /\bmodi'?in\s+ill?it\b|\bkiryat\s+sefer\b|מודיעין עילית/i, 31.93245, 35.04334, 'מודיעין עילית'],
  ['Modiin', /\bmodi'?in\b(?!\s+ill?it)|מודיעין/i, 31.90857, 35.00693, 'מודיעין'],
  ['Bnei Brak', /\bbnei\s+bra[kq]\b|בני ברק/i, 32.08739, 34.83244, 'בני ברק'],
  ['Tel Aviv', /\btel[- ]aviv\b|תל אביב/i, 32.08530, 34.78181, 'תל אביב'],
  ['Petach Tikva', /\bpeta[ch]h?\s+tikva?h?\b|פתח תקו{1,2}ה/i, 32.08776, 34.88600, 'פתח תקווה'],
  ['Elad', /\bel'?ad\b|אלעד/i, 32.05007, 34.95215, 'אלעד'],
  ['Tzfat', /\btz?fat\b|\bsafed\b|\bzefat\b|צפת/i, 32.96463, 35.50245, 'צפת'],
  ['Haifa', /\bhaifa\b|חיפה/i, 32.81912, 34.99839, 'חיפה'],
  ['Netanya', /\bnetanya\b|נתניה/i, 32.32862, 34.85662, 'נתניה'],
  ['Raanana', /\bra'?anana\b|רעננה/i, 32.18602, 34.86784, 'רעננה'],
  ['Efrat', /\befrat\b|אפרת/i, 31.65365, 35.15087, 'אפרת'],
  ['Maale Adumim', /\bma'?ale[h]?\s+adumim\b|מעלה אדומים/i, 31.78051, 35.31161, 'מעלה אדומים'],
  ['Givat Zeev', /\bgivat\s+ze'?ev\b|גבעת זאב/i, 31.86233, 35.16875, 'גבעת זאב'],
  ['Telz Stone', /\btelz[- ]stone\b|\bkiryat\s+ye'?arim\b|קרי{1,2}ת יערים/i, 31.80950, 35.10100, 'קריית יערים'],
  ['Mevaseret Zion', /\bmevas+eret(?:\s+t?zion)?\b|מבשרת ציון/i, 31.80572, 35.15273, 'מבשרת ציון'],
  ['Ashdod', /\bashdod\b|אשדוד/i, 31.79773, 34.65299, 'אשדוד'],
  ['Rechovot', /\bre[ch]{1,2}ovot\b|רחובות/i, 31.89525, 34.81056, 'רחובות'],
  ['Tiberias', /\btiberias\b|\btveria\b|טבריה/i, 32.79385, 35.53286, 'טבריה'],
  ['Beer Sheva', /\bbe'?er[- ]sheva\b|באר שבע/i, 31.24574, 34.79252, 'באר שבע'],
  ['Lod', /\blod\b|לוד/i, 31.94890, 34.88849, 'לוד'],
  ['Ramla', /\bramla\b|רמלה/i, 31.92800, 34.86235, 'רמלה'],
  ['Rishon LeZion', /\brishon\s+le[- ]?t?zion\b|ראשון לציון/i, 31.96357, 34.81011, 'ראשון לציון'],
  ['Holon', /\bholon\b|חולון/i, 32.01931, 34.78041, 'חולון'],
  ['Bat Yam', /\bbat\s+yam\b|בת ים/i, 32.01546, 34.75053, 'בת ים'],
  ['Ramat Gan', /\bramat\s+gan\b|רמת גן/i, 32.07056, 34.82762, 'רמת גן'],
  ['Givat Shmuel', /\bgivat\s+shmuel\b|גבעת שמואל/i, 32.07695, 34.85247, 'גבעת שמואל'],
  ['Herzliya', /\bherzl[iy]+a\b|הרצליה/i, 32.16563, 34.84690, 'הרצליה'],
  ['Kfar Saba', /\bkfar\s+saba\b|כפר סבא/i, 32.17735, 34.90746, 'כפר סבא'],
  ['Hadera', /\bhadera\b|חדרה/i, 32.44074, 34.94011, 'חדרה'],
  ['Ashkelon', /\bashkelon\b|אשקלון/i, 31.66532, 34.56504, 'אשקלון'],
  ['Kiryat Gat', /\bkiryat\s+gat\b|קרי{1,2}ת גת/i, 31.61000, 34.76420, 'קריית גת'],
  ['Ofakim', /\bofakim\b|אופקים/i, 31.31258, 34.62085, 'אופקים'],
  ['Netivot', /\bnetivot\b|נתיבות/i, 31.42135, 34.58843, 'נתיבות'],
  ['Arad', /\barad\b|ערד/i, 31.25997, 35.19512, 'ערד'],
  ['Eilat', /\beilat\b|אילת/i, 29.55693, 34.94979, 'אילת'],
  ['Meron', /\bmeron\b|מירון/i, 32.98864, 35.44028, 'מירון'],
  ['Rechasim', /\bre[ck]hasim\b|רכסים/i, 32.75096, 35.10136, 'רכסים'],
  ['Karmiel', /\b[kc]armiel\b|כרמיאל/i, 32.91591, 35.29343, 'כרמיאל'],
  ['Afula', /\bafula\b|עפולה/i, 32.60756, 35.28909, 'עפולה'],
  ['Kochav Yaakov', /\bkochav\s+ya'?akov\b|\btel\s+t?zion\b|כוכב יעקב/i, 31.88143, 35.24529, 'כוכב יעקב'],
  ['Alon Shvut', /\balon\s+shvut\b|אלון שבות/i, 31.65492, 35.12677, 'אלון שבות'],
  ['Neve Daniel', /\bneve\s+daniel\b|נווה דניאל/i, 31.67619, 35.14283, 'נווה דניאל'],
  ['Kiryat Arba', /\bkiryat\s+arba\b|קרי{1,2}ת ארבע/i, 31.52776, 35.11917, 'קריית ארבע'],
  ['Yavne', /\byavne\b|יבנה/i, 31.87689, 34.73830, 'יבנה'],
  ['Nof HaGalil', /\bnof\s+hagalil\b|נוף הגליל/i, 32.70231, 35.31832, 'נוף הגליל'],
  ['Kiryat Malachi', /\bkiryat\s+malachi\b|קרי{1,2}ת מלאכי/i, 31.73000, 34.74600, 'קריית מלאכי'],
  ['Emmanuel', /\bemm?anuel\b(?=[^.\n]{0,30}\b(?:shomron|samaria)\b)|עמנואל/i, 32.16190, 35.13614, 'עמנואל'],
];
const fsG = require('fs'), pathG = require('path');
const OUT_FILE = pathG.join(__dirname, '..', 'geo-outside.json');
let OUT_CACHE = null; const outCache = () => { if (!OUT_CACHE) { try { OUT_CACHE = JSON.parse(fsG.readFileSync(OUT_FILE, 'utf8')) || {}; } catch (e) { OUT_CACHE = {}; } } return OUT_CACHE; };
const OUT_WORDS = /\b(?:Based|Located|Address|At|In|Our|The|Office|Offices|Studio|Clinic|Store|Shop|Phone|Website|Call|Visit|Open|From|Corner|Floor|Sale|Shiur|Class|Event|Trip|On|To|And|For|Dec|Nov|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct)\b/g;
// the street and number a text gives right beside a town outside Jerusalem — "Kfar Chabad (HaBaal Shem Tov 8)", "Rabbi Akiva 54,
// Bnei Brak", "12 Nachal Dolev, Ramat Beit Shemesh", "הרצל 15 בני ברק": { raw, street, num, town, he, lat, lon } or null. Only
// when the two stand together: a shop that lists its Jerusalem address and then its branch in another town is not this.
const OUT_UNIT = /^(?:bed)?rooms?$|^bedrooms?$|^bdrm|^floors?$|^min(?:ute)?s?$|^years?$|^kids$|^children$|^people$|^nights?$|^days?$|^weeks?$|^months?$|^hours?$|^shekels?$|^nis$|^sessions?$|^classes$|^families$|^girls$|^boys$|^women$|^men$|^students$|^new$|^free$|^off$|^percent$|^bathrooms?$|^beds?$|^meters?$|^spots?$|^places?$|^seats?$|^channel$|^jerusalem$|^israel$|^whatsapp$|^tel$|^phone$|^call$|^with$|^also$|^route$|^highway$|^road$|^chabad$|^bus$|^line$|^age[sd]?$|^grade$|^apt$|^apartment$|^unit$|^suite$/i;
const O_A = "((?:[A-Z][A-Za-z'’\\-]+)(?:\\s+[A-Z][A-Za-z'’\\-]+){0,3})\\s+(?:St\\.?|Street|Rd\\.?|Road)?\\s*#?(\\d{1,3}[a-zA-Z]?)";
const O_B = "(\\d{1,3}[a-zA-Z]?)\\s+((?:[A-Z][A-Za-z'’\\-]+)(?:\\s+[A-Z][A-Za-z'’\\-]+){0,3})(?:\\s+(?:St\\.?|Street|Rd\\.?|Road))?";
const O_H = "(?:רחוב|רח['׳]?)?\\s*([\\u05d0-\\u05ea][\\u05d0-\\u05ea\"'׳״\\- ]{1,24}?)\\s+(\\d{1,3})";
const O_AFTER = [new RegExp('^\\s*[(,:\\-–—]\\s*' + O_A + '(?![\\d:\\/.])'), new RegExp('^\\s*[(,:\\-–—]\\s*' + O_B), new RegExp('^\\s*[(,:\\-–—]?\\s*' + O_H + '(?![\\d:\\/.])')];
const O_BEFORE = [new RegExp('(?:^|[^A-Za-z])' + O_A + '\\s*[,)\\-–—]?\\s*(?:in\\s+)?$'), new RegExp('(?:^|[^\\d₪$:\\/.])' + O_B + '\\s*[,)\\-–—]?\\s*(?:in\\s+)?$'), new RegExp('(?:^|[^\\u05d0-\\u05ea])' + O_H + '\\s*[,)\\-–—]?\\s*ב?$')];
function findOutside(text) {
  const t = String(text || '').replace(/<[^>]+>/g, ' ').slice(0, 6000);
  const ok = (st, num, heb) => { st = String(st || '').replace(OUT_WORDS, ' ').replace(/\s+(?:St\.?|Street|Rd\.?|Road)$/i, '').replace(/\s+/g, ' ').trim(); if (heb) { st = normHe(String(st).replace(/^.*(?:רחוב|רח['׳])\s*/, '')).replace(/^ב(?=[\u05d0-\u05ea]{3})/, ''); if (st.split(' ').length > 3 || st.split(' ').some((x) => x.length < 2)) return null; }
    if (st.length < (heb ? 2 : 3) || /^0/.test(num)) return null; const w = st.split(' ');
    if (!heb && (w.some((x) => OUT_UNIT.test(x)) || NOT_STREET.test(normEn(w[0])) || NOT_STREET.test(normEn(w[w.length - 1])))) return null;
    if (heb && /^(?:בשעה|שעה|גיל|גילאי|מחיר|טלפון|קומה|כיתה|יום|ימים|נשים|בן|בת|מעל|עד|רק|וואטסאפ)$/.test(w[w.length - 1])) return null;
    return st; };
  for (const T of TOWNS) {
    const re = new RegExp(T[1].source, 'gi'); let m;
    while ((m = re.exec(t))) {
      let after = t.slice(m.index + m[0].length, m.index + m[0].length + 70), before = t.slice(Math.max(0, m.index - 70), m.index);
      const nlA = after.indexOf('\n'); if (nlA >= 0) after = after.slice(0, nlA); const nlB = before.lastIndexOf('\n'); if (nlB >= 0) before = before.slice(nlB + 1);   // one line: never across a break
      const tries = [[O_AFTER[0].exec(after), 1, 2, 0], [O_AFTER[1].exec(after), 2, 1, 0], [O_AFTER[2].exec(after), 1, 2, 1], [O_BEFORE[0].exec(before), 1, 2, 0], [O_BEFORE[1].exec(before), 2, 1, 0], [O_BEFORE[2].exec(before), 1, 2, 1]];
      for (const [x, si, ni, heb] of tries) { if (!x) continue; const st = ok(x[si], x[ni], !!heb); if (!st) continue;
        // the words as they stand in the text, for the small green button
        const raw = heb ? (t.indexOf(st + ' ' + x[ni]) >= 0 ? st + ' ' + x[ni] : '') : (si === 1 ? (t.indexOf(st + ' ' + x[ni]) >= 0 ? st + ' ' + x[ni] : x[si].trim() + ' ' + x[ni]) : (x[ni] + ' ' + x[si].trim()));
        if (!raw || t.indexOf(raw) < 0 || raw.length < 4 || raw.length > 60) continue;
        return { raw, street: st, num: x[ni], heb: !!heb, town: T[0], he: T[4], lat: T[2], lon: T[3] }; }
    }
  }
  return null;
}
let _outBusy = false, _outAskedAt = 0;
// the open map's search (Photon, on OpenStreetMap's data): it reads a street written in English letters as well as in Hebrew
async function mapSearch(q, o) {
  const wait = 1300 - (Date.now() - _outAskedAt); if (wait > 0) await new Promise((ok) => setTimeout(ok, wait)); _outAskedAt = Date.now();
  try { const r = await fetch('https://photon.komoot.io/api/?limit=4&lat=' + o.lat + '&lon=' + o.lon + '&q=' + encodeURIComponent(q), { signal: AbortSignal.timeout(20000) });
    if (!r.ok) return null; const j = await r.json(); return j && Array.isArray(j.features) ? j.features : null; } catch (e) { return null; }
}
// where it is: asked once per address (a miss is remembered too, and asked again after a month)
async function geoOutside(o) {
  const C = outCache(); const key = (o.street + ' ' + o.num + '|' + o.town).toLowerCase(); const had = C[key];
  if (had && (had.lat || Date.now() - (had.at || 0) < 30 * 864e5)) return had.lat ? had : { lat: o.lat, lon: o.lon, town: true };
  const at = (f) => f && f.geometry && Array.isArray(f.geometry.coordinates) ? [+f.geometry.coordinates[1], +f.geometry.coordinates[0]] : null;
  const near = (f) => { const p = at(f); return !!p && Math.hypot((p[0] - o.lat) * 111, (p[1] - o.lon) * 94) < 12; };   // inside the town, not a namesake street elsewhere
  let got = null;
  const tn = o.heb ? o.he : o.town, bare = o.heb ? o.street : o.street.replace(/^Ha(?=[A-Z])/, '').replace(/^(?:Rabbi|Rav|Harav|HaRav|Rechov|Rehov)\s+/i, '');
  const asks = [o.street + ' ' + o.num + ' ' + tn, o.street + ' ' + tn]; if (bare !== o.street) asks.push(bare + ' ' + tn);
  for (const q of asks) {
    const L = await mapSearch(q, o); if (L === null) return { lat: o.lat, lon: o.lon, town: true };   // the map service is not answering: the town for now, asked again next time
    const P = (f) => (f && f.properties) || {};
    const house = L.find((f) => near(f) && String(P(f).housenumber || '') === String(o.num).replace(/[a-z]$/i, ''));
    const street = house || L.find((f) => near(f) && (P(f).osm_key === 'highway' || P(f).street));
    if (street) { const p = at(street); got = { lat: +p[0].toFixed(6), lon: +p[1].toFixed(6) }; if (!house) got.street = true; break; }
  }
  C[key] = got ? Object.assign({ at: Date.now() }, got) : { at: Date.now() };
  try { fsG.writeFileSync(OUT_FILE, JSON.stringify(C)); } catch (e) {}
  return got || { lat: o.lat, lon: o.lon, town: true };
}
// ── A street named without a house number (Miriam, 6 Dec 2026, on "parking on Hadassah Lampel Street", where only "Hadassah" had
//    been made a button: "It should make the whole word a location if it is one"). The words as written, "… Street" / "… Road" /
//    "Rechov …" / "רחוב …" with no number beside them, become one small green button for the whole name, placed at the middle of
//    that street: from Jerusalem's own address book when it knows the street, otherwise asked of the open map once and kept.
const STREET_ALIAS = { 'hadassah lampel': [31.78899, 35.246147], 'hadassa lampel': [31.78899, 35.246147] };   // streets the open map knows only in Hebrew
const STREET_NOT = /^(?:main|high|wall|sesame|easy|one way|dead end|side|back|front|same|next|this|that|our|your|the|new|old|whole|entire|every|busy|quiet|shopping|market|pedestrian|private|public)$/i;
const STREET_EN = /(^|[^A-Za-z0-9])((?:[A-Z][A-Za-z'’\-]+)(?:\s+[A-Z][A-Za-z'’\-]+){0,2})\s+(Street|St\.|Road|Rd\.)(?![A-Za-z])(?!\s*#?\d)/g;
const STREET_RE = /(^|[^A-Za-z0-9])((?:Rechov|Rehov|Rechov\.)\s+((?:[A-Z][A-Za-z'’\-]+)(?:\s+[A-Z][A-Za-z'’\-]+){0,2}))(?![A-Za-z])(?!\s*#?\d)/g;
const STREET_HE = /(?:רחוב|רח['׳])\s+([\u05d0-\u05ea][\u05d0-\u05ea"'׳״\-]*(?:\s+[\u05d0-\u05ea][\u05d0-\u05ea"'׳״\-]*){0,2})/g;
// a loose match is taken for a street with no number only when it is plainly the same name: as many words, each starting alike
// ("Harav Agan St." had been read as Rav Hai Gaon Street)
function sameStreetName(ix, name, hk) { const en = String(ix.enName.get(hk) || ''); if (!en) return false; const a = normEn(name), b = normEn(en); if (a === b) return true;
  const w = (v) => v.replace(/\bha(?=[a-z]{3})/g, '').split(' ').filter(Boolean); const x = w(a), y = w(b); if (x.length !== y.length) return false;
  const c = (ch) => ({ k: 'c', q: 'c', v: 'w', z: 's', y: 'i', j: 'i' }[ch] || ch);
  // …and spelled nearly alike, word for word ("Ben Ze'ev" is not Ben Zvi)
  const lev = (p, q) => { const d = Array.from({ length: p.length + 1 }, (_, i) => [i]); for (let j = 1; j <= q.length; j++) d[0][j] = j; for (let i = 1; i <= p.length; i++) for (let j = 1; j <= q.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (p[i - 1] === q[j - 1] ? 0 : 1)); return d[p.length][q.length]; };
  return x.every((p, i) => c(p[0]) === c(y[i][0]) && lev(p, y[i]) <= (Math.min(p.length, y[i].length) <= 4 ? 1 : 2)); }
function streetMiddle(ix, hk) { const m = ix.addr.get(hk); if (!m) return null; const L = []; for (const [k, g] of m) { if (/^\d+$/.test(k)) L.push([+k, g]); } if (!L.length) { const any = m.values().next().value; return any ? [any[0], any[1]] : null; } L.sort((a, b) => a[0] - b[0]); const g = L[Math.floor(L.length / 2)][1]; return [g[0], g[1]]; }
// the street names a text gives without a number: [{ raw, name, he }]
function namedStreets(ix, text) {
  const t = String(text || '').replace(/<[^>]+>/g, ' ').slice(0, 9000); const out = []; const seen = new Set(); let m;
  const add = (raw, name, hk, he) => { raw = String(raw || '').trim(); if (raw.length < 6 || raw.length > 60 || /\n/.test(raw) || seen.has(raw.toLowerCase())) return; seen.add(raw.toLowerCase()); out.push({ raw, name, hk: hk || null, he: !!he }); };
  const tidy = (words) => { const w = words.slice(); while (w.length && (OUT_WORDS.test(w[0]) || NOT_STREET.test(normEn(w[0])))) { OUT_WORDS.lastIndex = 0; w.shift(); } OUT_WORDS.lastIndex = 0; return w; };
  STREET_EN.lastIndex = 0; while ((m = STREET_EN.exec(t)) && out.length < 6) { if (/\d\s*$/.test(t.slice(Math.max(0, m.index - 6), m.index + m[1].length))) continue;   // "12 Yirmiyahu Street" is the numbered kind
    const w = tidy(m[2].trim().split(/\s+/)); if (!w.length || w.some((x) => OUT_UNIT.test(x)) || (w.length === 1 && STREET_NOT.test(w[0]))) continue;
    lookupStreet.k = 0; let hk = lookupStreet(ix, w, false); let k = hk ? (lookupStreet.k || w.length) : w.length; if (hk && !sameStreetName(ix, w.slice(-k).join(' '), hk)) { hk = null; k = w.length; } const name = w.slice(-k).join(' ');
    const at = t.indexOf(name + ' ', m.index); if (at < 0) continue; add(t.slice(at, m.index + m[0].length), name, hk, false); }
  STREET_RE.lastIndex = 0; while ((m = STREET_RE.exec(t)) && out.length < 6) { const w = m[3].trim().split(/\s+/); let hk = null, kk = 0;
    for (let k = Math.min(3, w.length); k >= 1; k--) { lookupStreet.k = 0; const h = lookupStreet(ix, w.slice(0, k), false); if (h && lookupStreet.k === k && sameStreetName(ix, w.slice(0, k).join(' '), h)) { hk = h; kk = k; break; } }
    const name = hk ? w.slice(0, kk).join(' ') : w.join(' '); const at = m.index + m[1].length; const end = t.indexOf(name, at); if (end < 0) continue; add(t.slice(at, end + name.length), name, hk, false); }
  STREET_HE.lastIndex = 0; while ((m = STREET_HE.exec(t)) && out.length < 6) { if (/^\s*\d/.test(t.slice(m.index + m[0].length, m.index + m[0].length + 4))) continue;
    const w = m[1].trim().split(/\s+/); let hk = null, kk = 0; for (let k = Math.min(3, w.length); k >= 1; k--) { const h = normHe(w.slice(0, k).join(' ')); if (ix.addr.has(h)) { hk = h; kk = k; break; } }
    if (!hk) continue; const name = w.slice(0, kk).join(' '); const end = t.indexOf(name, m.index); if (end < 0) continue; add(t.slice(m.index, end + name.length), name, hk, true); }
  return out;
}
const JLM = { lat: 31.78, lon: 35.22 };
async function geoStreet(ix, o) {
  if (o.hk) { const g = streetMiddle(ix, o.hk); if (g) return { lat: +g[0].toFixed(6), lon: +g[1].toFixed(6) }; }
  const al = STREET_ALIAS[normEn(o.name)]; if (al) return { lat: al[0], lon: al[1] };
  if (o.he) return null;
  const C = outCache(); const key = ('street|' + normEn(o.name)); const had = C[key];
  if (had && (had.lat || Date.now() - (had.at || 0) < 30 * 864e5)) return had.lat ? had : null;
  const L = await mapSearch(o.name + ' Street Jerusalem', JLM); if (L === null) return null;   // the map service is not answering: asked again next time
  const P = (f) => (f && f.properties) || {}; const at = (f) => f && f.geometry && Array.isArray(f.geometry.coordinates) ? [+f.geometry.coordinates[1], +f.geometry.coordinates[0]] : null;
  // a road, inside Jerusalem, whose own name carries every word asked for (never the nearest thing the search happened to find)
  const want = skel(o.name); const hit = L.find((f) => { const p = at(f); if (!p || P(f).osm_key !== 'highway') return false; if (Math.hypot((p[0] - JLM.lat) * 111, (p[1] - JLM.lon) * 94) > 11) return false; const nm = skel(String(P(f).name || '')); return want.length >= 3 && nm.length >= 3 && (nm === want || nm.indexOf(want) >= 0 || want.indexOf(nm) >= 0); });
  const got = hit ? { lat: +at(hit)[0].toFixed(6), lon: +at(hit)[1].toFixed(6) } : null;
  C[key] = got ? Object.assign({ at: Date.now() }, got) : { at: Date.now() };
  try { fsG.writeFileSync(OUT_FILE, JSON.stringify(C)); } catch (e) {}
  return got;
}
let _stBusy = false;
async function streetPass(ix, updates, posts, map, all, max) {
  if (_stBusy) return 0; _stBusy = true; let n = 0, asked = 0;
  try {
    const each = async (p, key) => {
      if (!p || p.deleted || (p.status && p.status !== 'public')) return;
      const text = [p.memo, p.memoHTML].filter(Boolean).join('\n'); if (!/Street|St\.|Road|Rd\.|Rechov|Rehov|רחוב|רח['׳]/.test(text)) return;
      for (const o of namedStreets(ix, text)) {
        const L = all[key] || []; if (L.length >= 12 || L.some((a) => a && (String(a[0]).indexOf(o.raw) >= 0 || o.raw.indexOf(String(a[0])) >= 0))) continue;   // a numbered address there already says it
        if (!o.hk && !STREET_ALIAS[normEn(o.name)] && !o.he) { const C = outCache(); if (!C['street|' + normEn(o.name)]) { if (asked >= (max || 12)) continue; asked++; } }
        const g = await geoStreet(ix, o); if (!g) continue;
        const en0 = o.hk ? String(ix.enName.get(o.hk) || o.name) : ''; const nice = o.hk ? (en0 + (/(?:street|road|st\.?|rd\.?|square|alley|lane|steps)$/i.test(en0) ? '' : ' Street')) : o.raw;
        L.push([o.raw, g.lat, g.lon, nice.slice(0, 60)]); all[key] = L; n++;
        // the post itself goes on the map there only when it had no place and the line says this is where it is
        if (!map[key]) { const i = text.indexOf(o.raw); const a = text.lastIndexOf('\n', i - 1) + 1; let b = text.indexOf('\n', i); if (b < 0) b = text.length; if (/📍|\baddress\b|\blocat(?:ed|ion)\b|כתובת|מיקום/i.test(text.slice(a, b))) map[key] = [g.lat, g.lon, ('about ' + nice).slice(0, 60)]; }
      }
    };
    for (const u of updates || []) await each(u, 'up_' + u.id);
    for (const p of posts || []) if (p && !p._ad && !p._cfg) await each(p, String(p.id));
  } catch (e) { LOG('📍 post map, streets without a number: ' + (e && e.message)); } finally { _stBusy = false; }
  return n;
}
// every post that names a street and a number in another town: its place on the map and its small green button
async function outsidePass(updates, posts, map, all, max) {
  if (_outBusy) return 0; _outBusy = true; let n = 0, asked = 0;
  try {
    const each = async (p, key) => {
      if (!p || p.deleted || (p.status && p.status !== 'public')) return;
      if (map[key]) return;   // placed already, by Jerusalem's own address book or a place it names
      const text = [p.title, p.memo, p.contactAddress].filter(Boolean).join('\n'); const o = findOutside(text); if (!o) return;
      const C = outCache(); const known = C[(o.street + ' ' + o.num + '|' + o.town).toLowerCase()];
      if (!known) { if (asked >= (max || 25)) return; asked++; }
      const g = await geoOutside(o); if (!g) return;
      const label = ((g.town || g.street ? 'about ' : '') + o.raw + ', ' + o.town).slice(0, 60);
      if (!map[key]) map[key] = [g.lat, g.lon, label];   // a post already placed in Jerusalem stays where it is
      const L = (all[key] || []).filter((a) => a && a[0] !== o.raw); L.unshift([o.raw, g.lat, g.lon, label]); all[key] = L.slice(0, 12); n++;
    };
    for (const u of updates || []) await each(u, 'up_' + u.id);
    for (const p of posts || []) if (p && !p._ad && !p._cfg) await each(p, String(p.id));
  } catch (e) { LOG('📍 post map, other towns: ' + (e && e.message)); } finally { _outBusy = false; }
  return n;
}
async function getJson(url) { try { const r = await fetch(url, { headers: { 'x-ingest-key': KEY, 'User-Agent': 'chutznik-bridge' }, signal: AbortSignal.timeout(120000) }); return r.ok ? await r.json() : null; } catch (e) { return null; } }
let _running = false, _ix = null, _ixAt = 0, _lastSig = '';
// the posts, kept here between runs (2 Dec 2026, Miriam: "If it goes more often than 45 min. Like each time a post comes in. Is that
// expensive?"): the whole list (11 MB) is read once every six hours; between, only what changed since the last look — a few KB —
// so the map can follow every new post without the site's transfer bill growing
let _ups = null, _upsSince = 0, _upsFullAt = 0, _posts = null, _postsAt = 0, _postsVer = '', _meta = {};
async function readUpdates() {
  if (_ups && _upsSince && Date.now() - _upsFullAt < 6 * 3600 * 1000) {
    const j = await getJson(SITE + '/api/live-data?type=updates&since=' + (_upsSince - 120000) + '&ids=1&t=' + Date.now());
    if (j && j.delta && Array.isArray(j.items)) {
      for (const u of j.items) if (u && u.id != null) _ups.set(String(u.id), u);
      if (Array.isArray(j.ids) && j.ids.length > 50) { const keep = new Set(j.ids.map(String)); for (const k of Array.from(_ups.keys())) if (!keep.has(k)) _ups.delete(k); }
      _upsSince = Number(j.now) || Date.now();
      return Array.from(_ups.values());
    }
  }
  const t0 = Date.now(); const full = await getJson(SITE + '/api/live-data?type=updates&t=' + t0);
  if (!Array.isArray(full)) return _ups ? Array.from(_ups.values()) : null;
  _ups = new Map(full.filter((u) => u && u.id != null).map((u) => [String(u.id), u])); _upsSince = t0; _upsFullAt = Date.now();
  return full;
}
// the members' own posts change less often and have no 'changes only' answer: read again only when their file changed, and at most
// every twenty minutes
async function readPosts() {
  const ver = String(_meta.posts || '');
  if (_posts && (ver === _postsVer || Date.now() - _postsAt < 20 * 60 * 1000)) return _posts;
  const p = await getJson(SITE + '/api/live-data?type=posts&t=' + Date.now());
  if (Array.isArray(p)) { _posts = p; _postsAt = Date.now(); _postsVer = ver; }
  return _posts || [];
}
// every five minutes a look at the site's fingerprint (a few hundred bytes): the map is worked out again only when a post file changed
let _seenVer = '', _ghHr = '', _ghMin = 1e9, _ghWarned = false;
async function tick() {
  const m = await getJson(SITE + '/api/live-data?type=meta&t=' + Date.now()); if (!m || typeof m !== 'object') return;
  _meta = m; const ver = String(m.updates || '') + '|' + String(m.posts || '');
  // the site's GitHub allowance (5000 calls an hour): the lowest seen each hour goes to the log, so the daily check sees the busy hours
  // (2 Dec 2026: "ensure GitHub and Vercel don't run out"); under 1000 left, it says so at once
  try { const g = Number(m.gh) || 0; if (g) { const hr = new Date().toISOString().slice(0, 13); if (_ghHr !== hr) { if (_ghHr && _ghMin < 1e9) LOG('🐙 GitHub calls left, lowest in the hour ' + _ghHr.slice(11) + ':00 UTC: ' + _ghMin + ' of ' + (m.ghOf || 5000)); _ghHr = hr; _ghMin = 1e9; _ghWarned = false; }
      if (g < _ghMin) _ghMin = g; if (g < 1000 && !_ghWarned) { _ghWarned = true; LOG('⚠️ GitHub calls running low: ' + g + ' left this hour'); } } } catch (e) {}
  if (ver === _seenVer) return; _seenVer = ver;
  await run();
}
async function run() {
  if (_running) return; _running = true;
  try {
    // the address book is read once a day (224 squares); between readings only the posts are read, so a new post is on the map
    // within the hour instead of three (26 Nov 2026)
    if (!_ix || Date.now() - _ixAt > 24 * 3600 * 1000) {
      const city = await getJson(SITE + '/api/live-data?type=buildings&part=city');
      const tiles = [];
      for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) { const t = await getJson(SITE + '/api/live-data?type=buildings&part=tile&t=' + r + '_' + c); if (t && Array.isArray(t.b) && t.b.length) tiles.push(t); }
      if (!tiles.length) { LOG('📍 post map: no building squares yet'); return; }
      _ix = buildIndex(tiles, city && city.names); _ixAt = Date.now();
    }
    const ix = _ix;
    const [ups, posts] = await Promise.all([readUpdates(), readPosts()]);
    if (!Array.isArray(ups)) { LOG('📍 post map: could not read the posts'); return; }
    const map = geocodePosts(ix, ups, Array.isArray(posts) ? posts : []);
    const n = Object.keys(map).length;
    let all = {}; try { all = allAddresses(ix, ups, Array.isArray(posts) ? posts : []); } catch (e) { all = {}; }
    let outN = 0; try { outN = await outsidePass(ups, Array.isArray(posts) ? posts : [], map, all, 25); } catch (e) {}
    let stN = 0; try { stN = await streetPass(ix, ups, Array.isArray(posts) ? posts : [], map, all, 12); } catch (e) {}
    const sig = JSON.stringify([map, all]); if (sig === _lastSig) return;   // nothing moved since the last save: no write
    // the save is tried again when the site is busy (15 Nov 2026: a save lost to a busy moment left the map three hours behind)
    let r = null;
    for (let a = 0; a < 4; a++) {
      try { r = await fetch(SITE + '/api/live-data?type=buildings', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': KEY, 'User-Agent': 'chutznik-bridge' }, body: JSON.stringify({ postgeo: { at: Date.now(), map, all } }), signal: AbortSignal.timeout(60000) }); } catch (e) { r = null; }
      if (r && r.ok) { _lastSig = sig; break; }
      await new Promise((ok) => setTimeout(ok, 45000 * (a + 1)));
    }
    LOG('📍 post map: ' + n + ' posts with an address placed (' + ix.addr.size + ' streets known' + (outN ? ', ' + outN + ' in other towns' : '') + (stN ? ', ' + stN + ' streets named without a number' : '') + ')' + (r && r.ok ? '' : ' — the site answered ' + (r ? r.status : 'nothing') + ', after four tries'));
  } catch (e) { LOG('📍 post map: ' + (e && e.message)); } finally { _running = false; }
}
function start(log) { if (log) LOG = log; setTimeout(() => tick().catch(() => {}), 8 * 60 * 1000); setInterval(() => tick().catch(() => {}), 5 * 60 * 1000); }
module.exports = { namedStreets, geoStreet, streetPass, streetMiddle, start, run, tick, readUpdates, findOutside, geoOutside, outsidePass, TOWNS, buildIndex, findAddress, findAll, allAddresses, findVenue, VENUES, geocodePosts, normEn, normHe, skel };
