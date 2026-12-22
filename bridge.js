// ─────────────────────────────────────────────────────────────────────────────
// CHUTZNIK WHATSAPP BRIDGE v3 — Baileys engine (no browser)
// Talks WhatsApp's protocol directly. Receives live group messages AND the
// recent history on pairing (your last 48h). Everything else (clustering,
// OCR, categories, contact info, review queue) is unchanged.
// ─────────────────────────────────────────────────────────────────────────────
const fs = require('fs');
const path = require('path');
try {
  const envP = path.join(__dirname, '.env'), exP = path.join(__dirname, '.env.example');
  if (!fs.existsSync(envP) && fs.existsSync(exP)) { fs.copyFileSync(exP, envP); console.log('created .env from .env.example ✓'); }
} catch (e) {}
require('dotenv').config();
const pino = require('pino');
const qrcode = require('qrcode-terminal');
const baileys = require('@whiskeysockets/baileys');
const makeWASocket = baileys.default || baileys.makeWASocket;
const { useMultiFileAuthState, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion } = baileys;
const { classify, categoriesFor, topicTitle, clusterWindow, fingerprint, phonesIn } = require('./lib/classify');
// ── RECEIVE ONLY (Miriam, 26 Nov 2026: "I want to connect WhatsApp only for incoming … never send anything out from it").
//    WhatsApp suspended the account on 19 Nov 2026 after invites had gone out from it. From here on the bridge only reads the
//    groups: no message of any kind, no "typing…", no request for older messages, no request to send a picture again.
//    This is a line of code and not a site setting, so nothing in the admin (WA_SEND, WA_INVITES) can open sending again.
const RECEIVE_ONLY = true;

const INGEST_URL = process.env.INGEST_URL || 'https://chutznik.org/api/ingest-whatsapp';
const INGEST_KEY = process.env.INGEST_KEY || '';
const SITE = INGEST_URL.replace(/\/api\/.*/, '');
// every call the bridge (and its scripts) makes to the site carries the key: the site's data
// now answers only its own pages, the bridge and the admin (8 Oct 2026)
{ const _fetch = global.fetch; global.fetch = (u, o) => { try { if (INGEST_KEY && String(u).startsWith(SITE)) { o = Object.assign({}, o || {}); const h = new Headers(o.headers || {}); if (!h.has('x-ingest-key')) h.set('x-ingest-key', INGEST_KEY); if (!h.has('user-agent')) h.set('user-agent', 'chutznik-bridge'); o.headers = h; } } catch (e) {} return _fetch(u, o); }; }
const FLUSH_MINUTES = Number(process.env.FLUSH_MINUTES || 1);
const OCR = String(process.env.OCR || 'on') !== 'off';
const EXCLUDE = (process.env.EXCLUDE_CHATS || '').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
// Job chats: anything from a group with "job" in its name goes live at once
// under Jobs (Miriam, 4 Sep 2026). JOB_CHATS adds names that lack the word.
const JOB_CHATS = (process.env.JOB_CHATS || '').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
function isJobChat(name){ const n = String(name || '').toLowerCase(); return /\bjobs?\b|\bemployment\b|\bcareers?\b|\bhiring\b|\bparnass?ah?\b|\bvacanc|\bgigs?\b|\bwork(?:ers?|ing)?\b(?!\s*out)|עבודה|דרושים|משרות|קריירה|פרנסה/.test(n) || JOB_CHATS.includes(n); }
// A rental / real-estate group: anything that reads like housing in it is a
// Rental (offer or request), even without the word "rent".
const RENTAL_CHATS = (process.env.RENTAL_CHATS || '').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
// an appeal for furniture and household things is not a rental, whatever it says about apartments and beds (30 Nov 2026: a
// lone-soldiers appeal listing "300 beds" given out went up as "Wanted: 300 bdrm")
const GIVE_APPEAL_RE = /\b(?:donat\w+|lone soldiers?|free furniture|your generosity|household items|gemach)\b/i;
function isRentalChat(name){ const n = String(name || '').toLowerCase(); return /\brent|real ?estate|\bapartments?\b|\bapts?\b|\bdira|\bdirot|\bsublet|\bhousing\b|\bflats?\b|\brealty\b|\bproperties\b|\bproperty\b|\baccommodation|\bvacation\b|\bsukkos? (?:rentals?|apartments?)|נדל|דירות|דירה|השכרה|סאבלט/.test(n) || RENTAL_CHATS.includes(n); }
const RENT_HINT = /\b(apartment|apt|flat|dira|unit|penthouse|studio|rooms?|bdrms?|bedrooms?|beds?|sublet|rent(?:al)?|furnished|balcony|porch|elevator|floor|sukkah|chagim|sukkos|sukkot|pesach|yom tov|short[- ]term|long[- ]term|per month|per night|a month|a night|nis|shekel)\b|₪|\$\s?\d|\d\s?\$|\/\s*(?:month|night|mo)\b/i;
// ...but a PRICE on its own must never turn a message in a rental group into a
// rental (Miriam, 17 Sep 2026): a lash-lift ad reading "240₪ instead of 310₪"
// was filed as a Rental, auto-published, and handed the invented title
// "Apartment avail in Jerusalem". Inferring a rental from the group now needs an
// actual housing word; a shekel sign, "nis" or a yom tov on their own do not.
const RENT_STRONG = /\b(apartments?|apt|flat|dira|dirot|penthouse|sublet|sublease|rent(?:al|als|ing)?|furnished|unfurnished|balcony|mirpeset|machsan|sukkah|bdrms?|bedrooms?|roommates?|tenants?|lease|short[- ]term|long[- ]term|per month|a month)\b|\b\d+\s*(?:rooms?|beds?)\b|\/\s*(?:month|mo)\b/i;
// The "Apt test" feed (Miriam, 10 Sep 2026): a private chat where every photo
// she sends becomes its OWN post under Items, published straight away, with a
// short title and body taken from the caption she writes for that picture.
// These are Israeli store items (e.g. Shaarei Revacha). APT_TEST_CHATS overrides.
const APT_CHATS = (process.env.APT_TEST_CHATS || 'apt test').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean);
function isAptTestChat(name){ const n = String(name||'').trim().toLowerCase(); return APT_CHATS.some(x => x && (n === x || n.includes(x))); }
const HOURS = Number(process.env.HISTORY_HOURS || 48);
// Job sources may look further back (JOBS_HISTORY_HOURS, e.g. 168 for a week):
// job chats and the jobs mailbox use this window instead of HISTORY_HOURS.
const JOBS_HOURS = Math.max(HOURS, Number(process.env.JOBS_HISTORY_HOURS || 0));

const SEEN_FILE = path.join(__dirname, 'seen.json');
let SEEN = new Set();
try { SEEN = new Set(JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8'))); } catch (e) {}
const saveSeen = () => { try { fs.writeFileSync(SEEN_FILE, JSON.stringify([...SEEN].slice(-30000))); } catch (e) {} };
const LOG_RING = [];
const log = (s) => { console.log(new Date().toLocaleTimeString() + '  ' + s); try { logKeep(String(s)); } catch (e) {} };
log('engine: Baileys (direct protocol, no browser) · v' + require('@whiskeysockets/baileys/package.json').version);
log('config: site=' + SITE + ' · key=' + (INGEST_KEY ? INGEST_KEY.slice(0,6) + '… (' + INGEST_KEY.length + ' chars)' : '❗ MISSING — check .env') + ' · send within ' + (process.env.FLUSH_SECONDS || 8) + ' s · history ' + HOURS + 'h');

// ── OCR (lazy-loaded; heavy) ─────────────────────────────────────────────────
let ocrWorkerP = null;
// OCR of a flyer is often noise ("- | 6 | - ה | שא Ee| = ="). Keep it only
// when most of it is real words: letters-only words of 3+ characters, few
// stray symbols, a sensible average word length.
function readsLikeText(t) {
  const s = String(t || '').trim();
  if (s.length < 20) return false;
  const words = s.split(/\s+/);
  const wordy = words.filter(w => /^[A-Za-z\u0590-\u05FF][A-Za-z\u0590-\u05FF'’-]{2,}[.,!?:]?$/.test(w)).length;
  const junk = (s.match(/[|\\\/=~^_{}\[\]<>*#@]/g) || []).length;
  const avg = words.reduce((n, w) => n + w.length, 0) / words.length;
  const heb = (s.match(/[\u0590-\u05FF]/g) || []).length / Math.max(1, s.replace(/\s/g, '').length);
  if (heb >= 0.5) return wordy / words.length >= 0.4 && junk <= words.length * 0.15;   // a Hebrew flyer: a looser bar, the translator tidies it
  return wordy / words.length >= 0.6 && junk <= words.length * 0.08 && avg >= 3 && avg <= 12;
}
// Hebrew → English, best effort (a free service; when it is over quota the
// Hebrew stays, which is still better than nothing).
const hasHebrew = (t) => /[\u0590-\u05FF]/.test(String(t || ''));
// which language a message is in, when it is not English (Miriam, 6 Oct 2026: "always translate, and say what it was translated from")
function langOf(text) {
  const t = String(text || '');
  const letters = (t.match(/\p{L}/gu) || []).length; if (!letters) return '';
  const heb = (t.match(/[\u0590-\u05ff]/g) || []).length;
  if (heb / letters > 0.3) return /\b(?:איך|דאס|זיין|האב|וואס|ניט|מיט|פאר|אויף|געווען|זענען|ביי|אונז)\b/.test(t) ? 'yi' : 'he';
  if ((t.match(/[\u0400-\u04ff]/g) || []).length / letters > 0.3) return 'ru';
  if ((t.match(/[\u0600-\u06ff]/g) || []).length / letters > 0.3) return 'ar';
  const words = t.toLowerCase().match(/\p{L}+/gu) || []; if (words.length < 4) return '';
  const score = (set) => words.filter((w) => set.has(w)).length / words.length;
  const fr = score(new Set(['le', 'la', 'les', 'des', 'une', 'un', 'pour', 'avec', 'vous', 'nous', 'est', 'sont', 'dans', 'sur', 'pas', 'que', 'qui', 'aux', 'du', 'au', 'et', 'ou', 'chez', 'très', 'bonjour', 'merci', 'cherche', 'appartement', 'disponible']));
  const es = score(new Set(['el', 'la', 'los', 'las', 'para', 'con', 'está', 'una', 'un', 'por', 'que', 'del', 'al', 'en', 'y', 'es', 'muy', 'hola', 'gracias', 'busco', 'apartamento', 'disponible', 'tiene']));
  const en = score(new Set(['the', 'and', 'for', 'with', 'you', 'is', 'are', 'in', 'on', 'to', 'of', 'a', 'we', 'our', 'your', 'please', 'call', 'available', 'looking']));
  if (fr >= 0.12 && fr > en && fr > es) return 'fr';
  if (es >= 0.12 && es > en && es > fr) return 'es';
  return '';
}
const LANG_NAMES = { he: 'Hebrew', yi: 'Yiddish', ru: 'Russian', ar: 'Arabic', fr: 'French', es: 'Spanish' };
async function toEnglish(text, lang) {
  lang = lang || langOf(String(text || '').slice(0, 480));
  if (!String(text || '').trim() || !lang) return '';
  // the site's reader first: the whole text, any length, no daily cap (14 Oct 2026: a Hebrew post stayed Hebrew
  // once the free translator's daily allowance was used up)
  if (INGEST_KEY) {
    try {
      const r = await fetch(SITE + '/api/live-data?type=translate', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY, 'User-Agent': 'chutznik-bridge' },
        body: JSON.stringify({ text: String(text).slice(0, 4000), lang: LANG_NAMES[lang] || lang }), signal: AbortSignal.timeout(60000) });
      const j = await r.json().catch(() => null);
      if (j && j.ok && j.text && !hasHebrew(j.text)) return String(j.text).trim();
      if (j && !j.ok) log('   🌐 translate: ' + String(j.error || '').slice(0, 120));
    } catch (e) { log('   🌐 translate: ' + (e && e.message)); }
  }
  const q = String(text || '').slice(0, 480);
  try {
    const r = await fetch('https://api.mymemory.translated.net/get?q=' + encodeURIComponent(q) + '&langpair=' + lang + '|en', { headers: { 'User-Agent': 'chutznik-bridge' } });
    if (!r.ok) return '';
    const j = await r.json();
    const out = j && j.responseData && j.responseData.translatedText ? String(j.responseData.translatedText) : '';
    if (out && !hasHebrew(out) && !/MYMEMORY|QUOTA|INVALID|PLEASE/i.test(out) && out.toLowerCase() !== q.toLowerCase()) return out.trim();
  } catch (e) {}
  return '';
}
// the whole text in English, with a line saying what it was translated from, and the original underneath
async function englishMemo(memo) {
  const lang = langOf(memo); if (!lang) return memo;
  const en = await toEnglish(memo, lang); if (!en) return memo;
  return en + '\n\n🌐 Translated from ' + (LANG_NAMES[lang] || lang) + '. The original:\n' + String(memo).slice(0, 1200);
}
async function ocrImage(base64) {
  if (!OCR) return '';
  try {
    if (!ocrWorkerP) {
      const { createWorker } = require('tesseract.js');
      ocrWorkerP = createWorker(['eng', 'heb']);
    }
    const worker = await ocrWorkerP;
    const { data } = await worker.recognize(Buffer.from(base64, 'base64'));
    const text = (data.text || '').replace(/\s+/g, ' ').trim();
    return readsLikeText(text) ? text.substring(0, 500) : '';
  } catch (e) { log('   OCR skipped: ' + (e && e.message)); return ''; }
}

// ── Upload one image to Chutznik, get back a hosted URL ──────────────────────
async function uploadImage(base64, mime, tag, index) {
  try {
    const r = await fetch(SITE + '/api/save-attachment', {
      method: 'POST',
      // The site's write gate refuses anything that isn't a browser. The bridge
      // is a server, so it identifies itself with the ingest key, the same way
      // it does for /api/ingest-whatsapp — without this every photo was turned
      // away with a 403 and thrown away here in silence, for twelve days.
      headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY, 'User-Agent': 'chutznik-bridge' },
      body: JSON.stringify({ postId: 'wa_' + tag, index, mime: mime || 'image/jpeg', base64 }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j || !j.url) {
      // Never fail silently again: a photo that does not upload says so.
      log('   📷 photo not saved (' + r.status + '): ' + String((j && j.error) || '').slice(0, 90));
      return '';
    }
    return j.url;
  } catch (e) { log('   📷 photo not saved: ' + (e && e.message ? e.message.slice(0, 90) : e)); return ''; }
}

// ── Curating (Miriam, 6 Oct 2026): the site's reader gives a business-first
//    title ("Refuit Health Center: winter is a time…") and says whether Miriam
//    would publish it; what she would not, waits for her as before.
const CURATE = String(process.env.CURATE || 'on') !== 'off';
// the site's reader also says which section a post belongs in (Miriam, 15 Nov 2026: "this is a job — and many others are categorized
// wrong"): it reads what the post IS, where the word lists here only see single words. Rentals found by the rental rules stay rentals.
function aiCategory(item, c) {
  try {
    if (!c || !c.category) return;
    const cur = (item.types || []).map(String);
    if (cur.includes('Rental') && c.category !== 'Rental') return;
    item.types = [c.category]; item.typesFixedBy = 'the curator';
    log('   🗂 section · ' + c.category);
  } catch (e) {}
}
async function curateItems(items, review) {
  if (!CURATE || !INGEST_KEY || !items.length) return {};
  try {
    const picUrl = (it) => { const a = it.attachments && it.attachments[0]; const u = a && typeof a.url === 'string' ? a.url : ''; return /^\/api\/live-data\?type=file&path=attachments%2F/.test(u) ? SITE + u : ''; };
    const r = await fetch(SITE + '/api/live-data?type=curate', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY, 'User-Agent': 'chutznik-bridge' },
      body: JSON.stringify({ review: !!review, items: items.map((it) => ({ id: String(it.id), title: it.title || '', text: String(it.memo || '').slice(0, review ? 2500 : 1500), picText: String(it.picText || '').slice(0, 1200), group: it.group || '', pic: !!(it.attachments && it.attachments.length), phone: !!it.contactPhone, replies: (it.comments || []).length, replyText: (it.comments || []).slice(0, 5).map((c) => '- ' + String(c.content || '').replace(/\s+/g, ' ').slice(0, 160)).join('\n'), picUrl: review ? picUrl(it) : '' })) }),
      signal: AbortSignal.timeout(180000) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.ok) { log('   ✍️ curate: ' + (j && j.error || ('HTTP ' + r.status))); aiQuotaHit('curate', j && j.error); return {}; }
    return j.posts || {};
  } catch (e) { log('   ✍️ curate: ' + (e && e.message)); return {}; }
}
const SELLER_FILE = path.join(__dirname, 'seller-seen.json');   // poster phone + group → when the curator last published them
const sellerSeen = () => { if (!global._sellerSeen) { try { global._sellerSeen = JSON.parse(fs.readFileSync(SELLER_FILE, 'utf8')) || {}; } catch (e) { global._sellerSeen = {}; } } return global._sellerSeen; };
// a post whose only call to action is joining a WhatsApp group never goes up on its own, whatever the reader
// says (Miriam, 14 Oct 2026: "i said no whatsapp invites to groups!!"). English and Hebrew; a real way to reach
// the business in the text (a phone, a website) makes it an advert the reader may judge instead
const GROUP_INVITE_RE = /chat\.whatsapp\.com|\bjoin (?:our|the|this|my) (?:silent |new |free )?(?:whats?app |telegram )?(?:group|chat|channel)\b|\b(?:whats?app|telegram) (?:group|channel) (?:link|invite)\b|\bthe (?:link|invite) (?:is )?below\b|הצטרפ\w* לקבוצ|קבוצת (?:ה)?וו?א?טסאפ|לינק לקבוצה|קישור לקבוצה|להצטרפות לקבוצה/i;
const inviteAd = (text) => { const t = String(text || ''); return GROUP_INVITE_RE.test(t) && !/\b0\d{1,2}[- ]?\d{3}[- ]?\d{4}\b|\+972|\+1[- ]?\d{3}|\bwww\.|https?:\/\/(?!chat\.whatsapp)/i.test(t); };
const curatable = (it) => it && it.source === 'whatsapp' && !/^wa_(apt|BABYSIT|CLEANERS)/.test(String(it.id)) && !(it.types || []).some((t) => /^(Rental|Jobs|For Sale)$/.test(t));
// ── News or advert? For groups that carry both (Miriam, 6 Oct 2026: "a lot of good ads and info, not news")
const NEWS_RE = /\b(breaking|police|accident|crash|killed|injured|wounded|arrested|suspect|terror|attack|rocket|siren|sirens|protest|demonstration|minister|knesset|government|election|court|verdict|weather|storm|flood|fire ?fighters|wildfire|earthquake|road (?:closed|closure)|traffic jam|light rail (?:fault|stopped)|evacuat|hostage|idf|hamas|hezbollah|iran|gaza|ceasefire|update:|report:|malfunction|missing (?:person|man|woman|boy|girl|child|\w+(?: \w+)? (?:was|has|is|were))|found dead|searches (?:for|have|continue)|rescue(?:d|rs)?|stabbing|shooting|fatal|passed away|funeral|levaya|urgent:|drivers (?:drove|were|are|who)|light rail (?:line|is|was|will)|train line|bus line \d|road ?works|demonstrat|mayor|municipality|lawsuit|soldiers?|army|reservists|was (?:attacked|arrested|injured|killed|found))\b|תאונה|נפצע|פצוע|הרוג|נהרג|משטרה|נעצר|חשוד|פיגוע|אזעק|טיל|רקטה|הפגנ|מחאה|השר |שר ה|ראש הממשלה|הממשלה|כנסת|בג"ץ|בית המשפט|מזג האוויר|סופה|שיטפון|שריפה|כבאי|רעידת|כביש חסום|חסימ|פקק|תקלה ברכבת|חטופ|צה"ל|חמאס|חיזבאללה|איראן|עזה|הפסקת אש|מבזק|עדכון:|דיווח|חדשות|ערוץ|כתבת|כתב |תקלה|נעדר|החיפושים|נפטר|הלוויה|נהגים|הרכבת הקלה|ראש העיר|עיריית|עתירה|חיילים|מילואים|הותקף|נדקר|פיגוע/i;
const AD_RE = /\b(sale|discount|off\b|special|new (?:branch|store|shop)|open(?:ing|s)?\b|now open|course|class(?:es)?|workshop|lecture|shiur|event|concert|show|fair|registration|register|sign up|delivery|catering|store|shop|salon|clinic|studio|gym|lessons?|tutor|camp|chug|price|₪|nis|shekel|for rent|to rent|for sale|rental|sublet|looking for|seeking|wanted|needed|available|avail|babysit(?:ter|ting)?|cleaner|cleaning|giving away|free to|recommend(?:ation|ed|s)?|anyone know|does anyone|apartment|apt|room|job|hiring|position|vacancy|part[- ]time|full[- ]time|ride|driver|lift|tremp|selling|buy|sell|carpool|lost (?:a|an|my|our|:)|found (?:a|an|my|:)|minyan|kiddush|simcha|wedding|bar mitzvah|sheva brachos|gemach|chessed|volunteer)\b|מבצע|הנחה|חוג|חוגים|קורס|סדנה|הרצאה|שיעור|אירוע|הופעה|כנס|יריד|הרשמה|נרשמים|פתיחה|נפתח|סניף|חנות|שירות|משלוח|קייטרינג|מסעדה|סלון|מכון|סטודיו|מחיר|ש"ח|₪|לפרטים|להזמנות|הזמינו|בואו|מוזמנים|חדש!|חדש:|להשכרה|למכירה|מחפש|מחפשת|מחפשים|דרוש|דרושה|דרושים|מוסר|מוסרת|מסירה|המלצה|ממליץ|מישהו מכיר|מישהי מכירה|דירה|חדר|עבודה|משרה|טרמפ|נהג|בייביסיטר|מניין|גמ"ח|מתנדב/i;
function isNewsMessage(m) {
  try {
    const inner = innerOf(m);
    // a news clip: a video with no advert words, or a forwarded broadcast
    if (inner.videoMessage && !AD_RE.test(String(inner.videoMessage.caption || ''))) return true;
    const t = textOf(m) || '';
    return NEWS_RE.test(t) && !AD_RE.test(t);
  } catch (e) { return false; }
}
const OVERSEAS_DEAL_RE = /\bamazon|\bprime\b|walmart|target\.com|costco|ebay|shein|temu|aliexpress|free shipping|\bships? to\b|\bus(?:a)? only\b/i;
function isAdvertText(t, hasPic) {
  t = String(t || '');
  if (NEWS_RE.test(t) && !AD_RE.test(t)) return false;
  // an overseas shopping deal ("Was $59 now $37", an Amazon link) is not for a Jerusalem board (Miriam's curating rules)
  if ((/\$\s?\d|\d\s?\$/.test(t) && !/₪|\bnis\b|\bshekel|ש"ח/i.test(t) && /\b(?:was|now|off|deal|code|coupon|link)\b/i.test(t)) || OVERSEAS_DEAL_RE.test(t)) return false;
  return AD_RE.test(t) || phonesInText(t).length > 0 || /@|https?:\/\//.test(t) || (hasPic && t.length < 40);   // a flyer with a word or two is an advert
}
// ── Send one finished post into the admin review queue ───────────────────────
// the words that make a business name its own ("Frankels", not "Shoe Outlet")
const COMMON_WORDS = new Set(('take more special best great good new old big small little super top first last next other another every some many most much very really just only also even still well back here there where when what which while about above after again against along among around before behind below between both during each either enough except from into like near over same since than that them then these they this those through under until upon with without within your their ours yours have having been being does doing done make makes made making want wants need needs look looking find found give gives come comes know knows think thought help helps call calls text please thank thanks hello today tonight tomorrow week weekend month year time times open opening close closed free sale sales price prices cheap deal deals offer offers order orders delivery fast quick easy quality service services place places people person family friend friends house home room rooms city area areas street road number numbers info information detail details question questions answer answers speaking english yiddish hebrew french spanish russian jewish frum heimish local online phone email whatsapp group groups chat message messages post posts site website page pages link links').split(' '));
const NAME_GENERIC = new Set(('shoe shoes outlet salon center centre health store shop home house kosher jerusalem israel the and wig wigs hair gym cleaning cleaner service services food bakery pizza restaurant catering delivery beauty nails clinic dental dentist doctor taxi travel agency real estate moving movers repair repairs phone computer kids baby toys books judaica gifts flowers photography photo studio design printing print car cars garage market supermarket makolet grocery pharmacy optics optical glasses furniture appliances electric electrician plumber plumbing handyman tutor tutoring lessons music school gan daycare camp hotel apartments rentals properties insurance accountant lawyer sheitel sheitels shaitel wigmaker dry cleaners laundry tailor alterations fitness yoga pilates dance swimming pool party events hall catering sushi burgers cafe coffee ice cream chocolate wine liquor butcher fish fruit vegetables bagels bread cakes cake').split(' '));
function nameTokens(title) {
  const name = String(title || '').split(/[:—–|(]/)[0];
  return name.toLowerCase().replace(/['’]s\b/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).map((w) => w.replace(/s$/, '')).filter((w) => w.length >= 5 && !NAME_GENERIC.has(w) && !NAME_GENERIC.has(w + 's') && !COMMON_WORDS.has(w) && !COMMON_WORDS.has(w + 's'));
}
// the listed business a question is about, by its own name appearing in the question
function pageAskedAbout(text) {
  const raw = String(text || '');
  const norm = (x) => ' ' + String(x || '').toLowerCase().replace(/['’]s\b/g, '').replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim() + ' ';
  const flat = norm(raw);
  const words = new Set(flat.trim().split(' ').map((w) => w.replace(/s$/, '')).filter(Boolean));
  let best = null, bestN = 0;
  for (const u of Object.values(global._updItems || {})) {
    if (!u || u.source !== 'business' || u.status !== 'public') continue;
    const toks = nameTokens(u.title); if (!toks.length) continue;
    const n = toks.filter((t) => words.has(t)).length;
    if (!n) continue;
    // the whole name, as written, in the message ("C Nature", not just "nature" — 9 Oct 2026: "human nature"
    // in a joke was taken for the shop). Two distinctive words of a longer name also do.
    const fullName = norm(String(u.title || '').split(/[:—–|(]/)[0]);
    const phrase = fullName.trim().length >= 4 && flat.includes(fullName);
    let ok = phrase || n >= 2;
    // a name that is one ordinary-looking word must also be written as a name (capitalised, not at the start of a sentence)
    if (ok && !phrase && toks.length === 1) ok = false;
    if (ok && phrase && fullName.trim().split(' ').length === 1) {
      const w = fullName.trim(); const re = new RegExp('(?:[^.!?\\n]\\s)(' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'i');
      const m = raw.match(re); ok = !!(m && /^\p{Lu}/u.test(m[1]));
    }
    if (ok && n > bestN) { best = u; bestN = n; }
  }
  return best;
}
const ASKED_FILE = path.join(__dirname, 'asked.json');
let ASKED = {}; try { ASKED = JSON.parse(fs.readFileSync(ASKED_FILE, 'utf8')) || {}; } catch (e) { ASKED = {}; }
const saveAsked = () => { try { const cut = Date.now() - 14 * 86400000; for (const k of Object.keys(ASKED)) if ((ASKED[k].at || 0) < cut) delete ASKED[k]; fs.writeFileSync(ASKED_FILE, JSON.stringify(ASKED)); } catch (e) {} };
// Miriam confirms on the site (Miriam, 7 Oct 2026: "sent from site, not open on WhatsApp app"): the
// email's button opens chutznik.org with a one-time token; the site records the token; the bridge
// sees it within a minute and sends the note from her number. Only the token travels — who gets
// what is decided here, from a real question in a group, never by whoever holds the link.
async function askerConfirmEmail(a) {
  try {
    const key = (a.jid || a.phone || a.who) + '|' + a.page.id;
    if (Object.values(ASKED).some((x) => x.key === key)) return;
    const hourAgo = Date.now() - 3600000;
    if (Object.values(ASKED).filter((x) => (x.at || 0) > hourAgo).length >= 6) { log('   📧 confirm email: more than six this hour — this one is only on the page'); return; }
    const jid = a.jid || (String(a.phone || '').replace(/\D/g, '') ? String(a.phone).replace(/\D/g, '').replace(/^0/, '972') + '@s.whatsapp.net' : '');
    if (!jid) { log('   📧 confirm email: no way to reach the asker — only on the page'); return; }
    const link = SITE + '/post/up_' + encodeURIComponent(String(a.page.id));
    const first = a.who.split(/\s+/)[0]; const biz = String(a.page.title || '').split(/[:—–|(]/)[0].trim();
    const note = 'Hi' + (first && first !== 'A' ? ' ' + first : '') + ', you asked about ' + biz + ' — it\'s on Chutznik, with the number and details: ' + link;
    const token = require('crypto').randomBytes(16).toString('hex');
    ASKED[token] = { key, jid, note, who: a.who, biz, pageId: String(a.page.id), at: Date.now() }; saveAsked();
    const approve = SITE + '/israel/#approve/' + token + '?who=' + encodeURIComponent(first) + '&what=' + encodeURIComponent(biz);
    const html = '<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:15px;line-height:1.55;color:#3a2920;max-width:560px">'
      + '<div style="font-family:Georgia,serif;font-size:21px;font-weight:700;color:#6b2a0c">' + digestEsc(a.who) + ' asked about ' + digestEsc(biz) + '</div>'
      + '<div style="color:#9a8c80;font-size:13px;margin:4px 0 14px">in ' + digestEsc(a.group || 'WhatsApp') + ' · the question is now on the ' + digestEsc(biz) + ' page under ' + digestEsc(first) + '\'s name</div>'
      + '<blockquote style="margin:0 0 16px;padding:10px 14px;border-left:3px solid #e3d9cd;background:#fbf7f2;border-radius:0 10px 10px 0;white-space:pre-wrap">' + digestEsc(a.question) + '</blockquote>'
      + '<div style="margin:0 0 10px">The WhatsApp that would go to ' + digestEsc(first) + ', from your number:</div>'
      + '<blockquote style="margin:0 0 18px;padding:10px 14px;border-left:3px solid #c4845f;background:#fff8f2;border-radius:0 10px 10px 0;white-space:pre-wrap">' + digestEsc(note) + '</blockquote>'
      + '<a href="' + approve + '" style="display:inline-block;background:#7a2c0c;color:#fff;border-radius:99px;padding:12px 26px;text-decoration:none;font-weight:700;font-size:16px">✓ Send it from Chutznik</a>'
      + '<div style="margin:16px 0 0"><a href="' + link + '" style="color:#c4845f">Open the ' + digestEsc(biz) + ' page</a></div>'
      + '<div style="color:#b8aa9c;font-size:11px;margin-top:22px">Nothing goes out until you press Send on the site. The bridge then sends it from your number within a minute. The link works for a week.</div></div>';
    const text = a.who + ' asked about ' + biz + ' in ' + (a.group || 'WhatsApp') + ':\n\n' + a.question + '\n\nThe question is on the ' + biz + ' page: ' + link + '\n\nThe WhatsApp that would go to ' + first + ':\n' + note + '\n\nSend it from Chutznik: ' + approve;
    const to = (global._digestTo && global._digestTo.length) ? global._digestTo : DIGEST_DEFAULT_TO;
    const r = await fetch(SITE + '/api/send-email', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY, 'User-Agent': 'chutznik-bridge' },
      body: JSON.stringify({ type: 'custom', to, subject: 'Confirm: tell ' + first + ' that ' + biz + ' is on Chutznik', body: text, html }) });
    log('   📧 confirm-to-send email → ' + to.join(', ') + ' (HTTP ' + r.status + ')');
  } catch (e) { log('   📧 confirm email: ' + (e && e.message)); }
}
// the tokens Miriam pressed Send on, every minute
let _approvalsBusy = false;
async function approvalsRun() {
  if (_approvalsBusy || !INGEST_KEY || SH.quiet('approved notes')) return; _approvalsBusy = true;
  try {
    const JG = global._JG;   // the jerusaguide notes wait for the same one-tap button
    const waiting = Object.keys(ASKED).filter((t) => !ASKED[t].sent); if (!waiting.length && !(JG && JG.pendingCount())) return;
    const r = await fetch(SITE + '/api/live-data?type=approvals&t=' + Date.now(), { headers: { 'x-ingest-key': INGEST_KEY, 'User-Agent': 'chutznik-bridge' }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) return;
    const list = await r.json(); const tokens = (Array.isArray(list) ? list : []).map((x) => String((x && x.token) || x || ''));
    const edited = {}; for (const x of (Array.isArray(list) ? list : [])) if (x && x.token && typeof x.text === 'string') edited[String(x.token)] = x.text;   // the note as Miriam edited it on the site
    const done = [];
    for (const t of tokens) {
      const a = ASKED[t];
      if (!a && JG && JG.pendingCount()) { try { if (await JG.approve(t, { site: SITE, ingestKey: INGEST_KEY }, log, edited[t])) { done.push(t); continue; } } catch (e) { log('📬 jerusaguide approve: ' + (e && e.message)); } }
      if (!a || a.sent) { if (!a) done.push(t); continue; }
      const sock = global._sock; if (!sock) { log('📨 approved note waiting: WhatsApp not connected yet'); break; }
      const who = optKey({ jid: a.jid }); if (who && OPTOUT.has(who)) { a.sent = Date.now(); a.skipped = 'opted out'; done.push(t); continue; }
      try { await sock.sendMessage(a.jid, { text: a.note }); a.sent = Date.now(); done.push(t); log('📨 sent to ' + a.who + ' (' + a.jid.split('@')[0] + '): ' + a.biz + ' is on Chutznik'); }
      catch (e) { log('📨 note to ' + a.who + ' failed: ' + (e && e.message)); a.tries = (a.tries || 0) + 1; if (a.tries >= 3) { a.sent = Date.now(); a.skipped = 'failed'; done.push(t); } }
      await new Promise((res) => setTimeout(res, 3000));
    }
    saveAsked();
    if (done.length) await fetch(SITE + '/api/heartbeat?action=approve', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY, 'User-Agent': 'chutznik-bridge' }, body: JSON.stringify({ done }) }).catch(() => {});
  } catch (e) { log('📨 approvals: ' + (e && e.message)); }
  finally { _approvalsBusy = false; }
}
setInterval(approvalsRun, 60 * 1000);
setTimeout(approvalsRun, 45 * 1000);
// ── The same photo again (1 Nov 2026) ────────────────────────────────────────
// photos.json: sha1 of each picture sent → { id, who, ts, n, words }, kept a week
const PHOTOS_FILE = path.join(__dirname, 'photos.json');
let PHOTOS = {}; try { PHOTOS = JSON.parse(fs.readFileSync(PHOTOS_FILE, 'utf8')) || {}; } catch (e) {}
const photoSha = (b64) => { try { return require('crypto').createHash('sha1').update(Buffer.from(String(b64 || ''), 'base64')).digest('hex'); } catch (e) { return ''; } };
const postWords = (post) => new Set(stripEmoji(String(post.title || '') + ' ' + String(post.memo || '')).toLowerCase().match(/[a-z0-9\u05d0-\u05ea]{3,}/g) || []);
const wordsJacc = (a, b) => { if (!a.size || !b.size) return 0; let n = 0; for (const w of a) if (b.has(w)) n++; return n / (a.size + b.size - n); };
// how a picture looks, in 64 bits (a dHash: each pixel against its right-hand neighbour on a 9×8 grey thumbnail), so the same
// flyer re-sent through another phone — a different file of the same picture — is still recognised (1 Nov 2026: a wig sale
// came in twice from two groups)
async function photoLook(b64) {
  try { const { Jimp } = require('jimp'); const im = await Jimp.read(Buffer.from(String(b64 || ''), 'base64')); im.greyscale().resize({ w: 9, h: 8 });
    let bits = ''; for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) bits += im.bitmap.data[(y * 9 + x) * 4] < im.bitmap.data[(y * 9 + x + 1) * 4] ? '1' : '0'; return bits; } catch (e) { return ''; }
}
const lookDiff = (a, b) => { if (!a || !b || a.length !== b.length) return 99; let n = 0; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) n++; return n; };
async function photoTwin(post, cl) {
  try {
    const msgs = cl.kind === 'combined' ? [cl.q, ...cl.answers] : (cl.msgs || []);
    const who = String((msgs[0] && (msgs[0].phone || msgs[0].jid)) || post._senderPhone || post._senderJid || '').replace(/\D/g, '').slice(-9);
    const words = postWords(post); const now = Date.now();
    for (const m of msgs) {
      if (!m.media) continue;
      // the same flyer as one already up this week, sent on by somebody else: not a second post
      const look = await photoLook(m.media.base64); post._photoLooks = (post._photoLooks || []).concat([look]);
      // (2 Nov 2026, Miriam: "tons of duplicates — they should go to the same thread, each of the sets": the same picture again,
      // whoever sends it and for two months, belongs to the thread it is already on — a forward is skipped, a sender's own
      // repeat joins the thread as an update)
      if (look) for (const k of Object.keys(PHOTOS)) { const q = PHOTOS[k]; if (q.look && q.who !== who && now - q.ts <= 60 * 864e5 && lookDiff(q.look, look) <= 2 && !/rental/i.test(String((post.types || []).join(' ')))) return { id: q.id, how: 'skip' }; }
      if (!who) continue;
      const h = photoSha(m.media.base64); const p = h && PHOTOS[h]; if (!p || p.who !== who) continue;
      if (/rental/i.test(String((post.types || []).join(' ')))) continue;
      // the same flyer a store posts every day is a repeat however often it comes (its words overlap); a logo on unrelated
      // messages is not (the words differ), and a second item in the same picture within two hours joins the first
      if (now - p.ts <= 2 * 3600e3 && (p.n || 1) < 3) return { id: p.id, how: 'add' };
      if (now - p.ts <= 60 * 864e5) return { id: p.id, how: wordsJacc(words, new Set(p.words || [])) >= 0.15 ? 'replace' : 'add', age: now - p.ts };
      // (2 Nov 2026, Miriam: "duplicate" — Yahel's workshop flyer, byte for byte the same, six days apart, "early bird" then
      // "last chance": the words overlapped by 0.27 and it went up twice. The very same picture from the same sender is the
      // same thing being advertised again unless the words are nearly unrelated, as with a logo on different messages.)
      if (now - p.ts <= 7 * 864e5 && wordsJacc(words, new Set(p.words || [])) >= 0.15) return { id: p.id, how: 'replace' };
    }
  } catch (e) {}
  return null;
}
function rememberPhotos(post, id) {
  try {
    const now = Date.now(); for (const h of Object.keys(PHOTOS)) if (now - (PHOTOS[h].ts || 0) > 60 * 864e5) delete PHOTOS[h];   // two months (2 Nov 2026)
    const who = String(post._senderPhone || post._senderJid || '').replace(/\D/g, '').slice(-9);
    (post._photoHashes || []).forEach(function (h, i) { const p = PHOTOS[h]; PHOTOS[h] = { id, who: who || (p && p.who) || '', ts: now, n: p && p.id === id ? (p.n || 1) : ((p && p.n) || 0) + 1, words: [...postWords(post)].slice(0, 60), look: (post._photoLooks || [])[i] || (p && p.look) || '' }; });
    fs.writeFileSync(PHOTOS_FILE, JSON.stringify(PHOTOS));
  } catch (e) {}
}
async function mergeInto(id, post, how) {
  try {
    await heldFirst(id);
    const item = { title: post.title, memo: post.memo, attachments: post.attachments || [], created: post.created, contactPhone: post.contactPhone || '', dedupeKey: post.dedupeKey };
    const r = await fetch(INGEST_URL + '?file=updates', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY }, body: JSON.stringify({ file: 'updates', action: 'merge', target: { id }, how, item }) });
    const j = await r.json().catch(() => ({})); return !!(r.ok && j.ok);
  } catch (e) { return false; }
}
// ── The site's GitHub allowance comes first (7 Dec 2026: about 700 messages that had been waiting at WhatsApp came in at
//    once, the bridge passed them to the site as fast as it could, and the site's 5,000 GitHub calls for the hour were gone
//    in half an hour — Chutznik would not open until the hour turned, and every post the bridge tried meanwhile was dropped).
//    Before a post is worked on, the bridge looks at how many calls the site has left (asked at most every 90 seconds): under
//    SITE_ROOM_MIN it waits for the hour to turn, under SITE_ROOM_SLOW it leaves a pause between posts. And a post the site
//    could not take (busy, down, out of calls) is kept and tried again until it goes in; it is never dropped.
const SITE_ROOM_MIN = Number(process.env.SITE_ROOM_MIN || 1500), SITE_ROOM_SLOW = Number(process.env.SITE_ROOM_SLOW || 3000);
let _roomAt = 0, _room = null, _roomSaid = 0;
const _nap = (ms) => new Promise((res) => setTimeout(res, ms));
async function siteRoomLeft() {
  try { const r = await fetch(SITE + '/api/live-data?type=meta', { headers: { Referer: SITE + '/israel' } }); const j = await r.json().catch(() => ({}));
    return (j && typeof j.gh === 'number' && j.ghOf) ? j.gh : null; } catch (e) { return null; }
}
async function siteRoom() {
  try {
    for (let i = 0; i < 100; i++) {
      if (Date.now() - _roomAt > (_room != null && _room < SITE_ROOM_MIN ? 55000 : 90000)) { _roomAt = Date.now(); _room = await siteRoomLeft(); }
      if (_room == null || _room >= SITE_ROOM_MIN) break;   // not known: the post is tried, and kept if the site cannot take it
      if (Date.now() - _roomSaid > 10 * 60000) { _roomSaid = Date.now(); log('⏸ the site has ' + _room + ' GitHub call(s) left this hour — WhatsApp posts wait until it has room again (nothing is dropped)'); }
      await _nap(60000);
    }
    if (_room != null && _room < SITE_ROOM_SLOW) await _nap(15000);
  } catch (e) {}
}
// ── Fewer saves of the site's big file (Miriam, 13 Dec 2026: "Ok" to saving in small groups). Every post sent to the site rewrites
//    one large file, some 450 times a day, and four in five of those are messages that only wait in her review queue. Those are
//    now HELD here for up to ten minutes and go up together: with the next post that is public or is a request (they ride along
//    in the same save), or by themselves when ten minutes have passed. What is never held: anything public, a request (her phone
//    hears of a lead at once), the jobs mail. Kept on disk, so a restart loses nothing. HOLD_MINUTES=0 switches it off.
const HOLD_MS = Math.max(0, Number(process.env.HOLD_MINUTES == null ? 10 : process.env.HOLD_MINUTES) || 0) * 60000, HOLD_MAX = 12;
const HELD_FILE = path.join(__dirname, 'held-items.json');
let HELD = []; try { const h = JSON.parse(fs.readFileSync(HELD_FILE, 'utf8')); if (Array.isArray(h)) HELD = h.filter((x) => x && x.item && x.item.id); } catch (e) {}
function saveHeld() { try { fs.writeFileSync(HELD_FILE, JSON.stringify(HELD)); } catch (e) {} }
// the site's own rule for a request (api/ingest-whatsapp.js, isRequestRec): such a post is a lead and is never held
function leadLike(item) { const ti = String(item.title || ''), me = String(item.memo || '').slice(0, 240);
  return /\?/.test(ti) || /^(?:seeking|looking for|wanted|iso\b|anyone|does anyone|where can|need(?:ed)? a|recommend|in search of)/i.test(ti.trim()) || /\b(?:does anyone|anyone know|anyone have|where can i|looking for a|recommendations? for|can anyone|any recommendations)\b/i.test(me); }
// …nor one for the babysitting or cleaners thread: those threads are public, and the message shows there as it comes
function holdable(item) { try { return HOLD_MS > 0 && !!item && !!item.id && item.status !== 'public' && item.source !== 'email' && !leadLike(item) && !threadFor(String(item.title || '') + '\n' + String(item.memo || ''), item.group || ''); } catch (e) { return false; } }
function heldDone(sent) { if (!sent || !sent.length) return; HELD = HELD.filter((h) => !sent.includes(h)); saveHeld(); }
let _heldBusy = false, _heldFails = 0;
async function postItems(items) { const r = await fetch(INGEST_URL + '?file=updates', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY }, body: JSON.stringify({ file: 'updates', items }) });
  const j = await r.json().catch(() => ({})); return { r, j }; }
async function flushHeld(why) {
  if (_heldBusy || !HELD.length || !INGEST_KEY) return; _heldBusy = true;
  try {
    while (HELD.length) {
      const batch = HELD.slice(0, HOLD_MAX);
      await siteRoom();
      const { r, j } = await postItems(batch.map((h) => h.item));
      if (r.ok) { _heldFails = 0; heldDone(batch); log('   ⇪ ' + batch.length + ' held for review went up in one save (' + why + '; the site added ' + (Number(j.added) || 0) + ')'); continue; }
      // the site busy or down: tried again in a minute; after three such answers the group goes one post at a time (it may be too much for one save)
      if ((r.status >= 500 || r.status === 429) && ++_heldFails < 3) { log('   ⇪ ' + batch.length + ' held for review wait: the site answered ' + r.status + ' — tried again in a minute'); break; }
      // the site turned the group away: one at a time, so one bad post cannot keep the others back
      for (const h of batch) { let ok = false, st = 0; try { const one = await postItems([h.item]); ok = one.r.ok; st = one.r.status; } catch (e) {}
        if (ok) _heldFails = 0;
        if (ok || (st >= 400 && st < 500 && st !== 429)) { heldDone([h]); if (!ok) log('   ✗ ingest error ' + st + ' on a held post · "' + String(h.item.title || '').slice(0, 50) + '"'); } }
      break;
    }
  } catch (e) { log('   ⇪ held posts not sent yet: ' + (e && e.message)); }
  _heldBusy = false;
}
// a later step that names a post still held here (a reply to it, its number, a correction): the held posts go up first
async function heldFirst(id) { try { id = String(id || ''); if (id && HELD.some((h) => String(h.item.id) === id || String(h.item.dedupeKey || '') === id)) await flushHeld('needed now'); } catch (e) {} }
setInterval(() => { try { if (HELD.length && Date.now() - (Number(HELD[0].at) || 0) >= HOLD_MS) flushHeld('ten minutes').catch(() => {}); } catch (e) {} }, 60000);
async function sendToQueue(item) {
  // Same text already came through another group in the last few hours? Skip.
  if (item._contentKey && isRecentDuplicate(item._contentKey, item.created || Date.now())) {
    log('   ⊘ duplicate of a post from another group — skipped · "' + String(item.title || '').slice(0, 60) + '"');
    return true;
  }
  await siteRoom();
  const itemKind = item._kind || ''; const senderD9 = String(item._senderPhone || '').replace(/\D/g, '').slice(-9);
  const senderPhone = String(item._senderPhone || ''), senderJid = String(item._senderJid || ''), senderName = String(item.senderName || '').trim();
  delete item._contentKey; delete item._kind; delete item._msgIds; delete item._senderPhone; delete item._senderJid; delete item._photoHashes; delete item._photoLooks;
  // someone asks about something Chutznik already has — a listed business ("does anyone have
  // Frankels' number?"): her question goes onto that page under her own name, and Miriam gets an
  // email with a one-tap WhatsApp telling the asker it is on Chutznik (Miriam, 7 Oct 2026:
  // "keep doing that! … with their name … email me to confirm before sending")
  try {
    // a real request, not any text with a question mark in it (9 Oct 2026: a joke's dialogue — "What's the matter
    // Adam?" — counted as asking about a shop)
    const askHead = String(item.title || '') + ' ' + String(item.memo || '').slice(0, 200);
    const asks = itemKind === 'question' || /\b(?:anyone|anybody|someone|does any|seeking|looking for|recommend\w*|number for|contact for|phone for|where can i|who has|know of|has anyone used)\b/i.test(askHead);
    if (asks && curatable(item)) {
      const page = pageAskedAbout(String(item.title || '') + ' ' + String(item.memo || ''));
      if (page) {
        const who = senderName && !/^\+?\d[\d\s-]*$/.test(senderName) ? senderName : 'A member';
        const question = String(item.memo || item.title || '').replace(/\n\n🌐 Translated from[\s\S]*$/, '').trim().slice(0, 1200);
        const r = await fetch(INGEST_URL + '?file=updates', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY },
          body: JSON.stringify({ file: 'updates', action: 'comment', group: item.group || '', target: { id: String(page.id) }, comment: { author: who, content: question, timestamp: item.created || Date.now() } }) });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.ok) {
          log('   💬 ' + who + ' asked about "' + String(page.title || '').slice(0, 40) + '" — the question is on that page');
          await askerConfirmEmail({ who, question, page, group: item.group || '', phone: senderPhone, jid: senderJid });
          return true;
        }
      }
    }
  } catch (e) { log('   💬 asked-about: ' + (e && e.message)); }
  // a business already listed on the site: ITS OWN new advert joins its page as a dated comment
  // instead of becoming another post (Miriam, 6 Oct 2026: "merge them"). Only when the business
  // itself wrote it: a question like "does anyone have Frankels' number?" answered with the shop's
  // number stays a question (Miriam, 7 Oct 2026)
  try {
    const d9 = String(item.contactPhone || '').replace(/\D/g, '').slice(-9);
    const asksSomething = itemKind === 'question' || /\?/.test(String(item.title || '')) || /\b(?:anyone|anybody|someone|does any|seeking|looking for|recommend)\b/i.test(String(item.title || '') + ' ' + String(item.memo || '').slice(0, 200));
    const ownAd = d9.length === 9 && !asksSomething && (senderD9 === d9 || (!senderD9 && isAdvertText(String(item.title || '') + ' ' + String(item.memo || ''), !!(item.attachments || []).length)));
    if (ownAd && curatable(item)) {
      const biz = Object.values(global._updItems || {}).find((u) => u && u.source === 'business' && u.status === 'public' && String(u.contactPhone || '').replace(/\D/g, '').slice(-9) === d9);
      if (biz) {
        // marked as the business's own advert (kind 'ad'), with the id of the message it was and its picture, so the site shows
        // it as an update and brings the page to the top (Miriam, 11 Dec 2026: "...to get bumped to the top as most recent")
        const r = await fetch(INGEST_URL + '?file=updates', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY },
          body: JSON.stringify({ file: 'updates', action: 'comment', kind: 'ad', group: item.group || '', target: { id: String(biz.id) }, comment: { author: biz.author || 'The business', content: (String(item.title || '') + '\n\n' + String(item.memo || '')).trim().slice(0, 2000), timestamp: item.created || Date.now(), srcId: String(item.id || item.dedupeKey || ''), attachments: (Array.isArray(item.attachments) ? item.attachments : []).filter((a) => a && typeof a.url === 'string' && a.url).slice(0, 6) } }) });
        const j = await r.json().catch(() => ({}));
        // a site that turned it away ("comments are off") has not taken it: it goes on as a post of its own below, never lost
        if (r.ok && j.ok && !j.skipped) { log('   🏷️ joined the business page "' + String(biz.title || '').slice(0, 50) + '" as an update'); return true; }
        if (j.skipped) log('   🏷️ the business page "' + String(biz.title || '').slice(0, 50) + '" did not take it (' + j.skipped + ') — posting it on its own');
      }
    }
  } catch (e) {}
  // every post gets a summary title from the site's reader, rentals, jobs and photo items included
  // (Miriam, 14 Oct 2026: "ensure every subject is a few words of a summary of what the post is about")
  if (!curatable(item) && CURATE && INGEST_KEY && item.source !== 'email') {
    try {
      const c = (await curateItems([item]))[String(item.id)];
      if (c && c.title && String(c.title).trim().length >= 8 && !/https?:\/\//i.test(c.title)) { item.title = String(c.title).trim().substring(0, 150); log('   ✍️ titled · "' + item.title.slice(0, 70) + '"'); }
      aiCategory(item, c);
    } catch (e) {}
  }
  if (curatable(item) && item.status !== 'public' && inviteAd(String(item.title || '') + '\n' + String(item.memo || ''))) {
    item.curated = 'waiting:invite'; log('   ✍️ waits for Miriam · "' + String(item.title || '').slice(0, 60) + '" · a WhatsApp group invite, never on its own');
  } else if (curatable(item) && item.status !== 'public') {
    const c = (await curateItems([item]))[String(item.id)];
    if (c) {
      if (c.title) item.title = c.title.substring(0, 150);
      aiCategory(item, c);
      // the same seller again within the week ("taking orders for tonight" after last week's was published):
      // Miriam dismisses the repeat (14 Oct 2026), so it waits for her instead of going up on its own
      const sellerKey = senderD9 ? senderD9 + '@' + String(item.group || '').toLowerCase() : '';
      const lastUp = sellerKey ? sellerSeen()[sellerKey] : 0;
      // the same seller again no longer waits for Miriam (12 Nov 2026: "always post an ad if it was already in the system, just bump
      // up the previous thread and add it as a comment"): it goes up, and the site folds it into her earlier thread as a comment
      if (c.publish && lastUp && Date.now() - lastUp < 7 * 86400000) log('   ✍️ same poster again (' + Math.round((Date.now() - lastUp) / 86400000) + ' day(s)) — goes to her earlier thread as a comment');
      {
        if (c.publish) { item.status = 'public'; item.curated = 'published'; if (sellerKey) { const m = sellerSeen(); m[sellerKey] = Date.now(); for (const k of Object.keys(m)) if (Date.now() - m[k] > 30 * 86400000) delete m[k]; try { fs.writeFileSync(SELLER_FILE, JSON.stringify(m)); } catch (e) {} } } else { item.curated = 'waiting' + ((item.comments || []).length ? ':' + item.comments.length : ''); }
        log('   ✍️ ' + (c.publish ? 'published' : 'waits for Miriam') + ' · "' + item.title.slice(0, 60) + '"' + (c.why ? ' · ' + c.why : ''));
      }
    }
  }
  // one that only waits for review is held and goes up with the next group (see HOLD_MS above)
  if (holdable(item)) {
    HELD.push({ at: Date.now(), item }); saveHeld();
    log('   → queued for review (goes up with the next save, ' + HELD.length + ' held): "' + String(item.title || '').slice(0, 60) + '"');
    if (HELD.length >= HOLD_MAX) flushHeld('twelve held').catch(() => {});
    return true;
  }
  let ride = _heldBusy ? [] : HELD.slice(0, HOLD_MAX);   // what is held rides along: one save for all of them
  for (let attempt = 0; ; attempt++) {
    let why = '';
    try {
      ride = ride.filter((h) => HELD.includes(h));
      const { r, j } = await postItems(ride.map((h) => h.item).concat([item]));
      if (r.ok && ride.length) { const n = ride.length; heldDone(ride); const all = Number(j.added) === n + 1;
        log('   → ' + (item.status === 'public' ? 'PUBLISHED (' + (item.source === 'email' ? 'email' : (item.types || [])[0] || 'auto') + ')' : 'queued for review') + (all ? '' : ' (the site added ' + (Number(j.added) || 0) + ' of ' + (n + 1) + ')') + ': "' + item.title.slice(0, 60) + '"');
        log('   ⇪ ' + n + ' held for review went up in the same save');
        return true; }
      if (r.ok && j.added) {
        log('   → ' + (item.status === 'public' ? 'PUBLISHED (' + (item.source === 'email' ? 'email' : (item.types || [])[0] || 'auto') + ')' : 'queued for review') + ': "' + item.title.slice(0, 60) + '"');
        return true;
      }
      if (r.ok) { log('   → duplicate, site skipped it'); return true; }
      if (ride.length && !(r.status >= 500 || r.status === 429)) { ride = []; attempt--; continue; }   // turned away as a group: this one goes by itself, the held ones in their own turn
      if (!(r.status >= 500 || r.status === 429) || attempt >= 40) { log('   ✗ ingest error ' + r.status + ' ' + (j.error || '') + (r.status === 401 ? '  (check INGEST_KEY!)' : '')); return false; }
      why = 'the site answered ' + r.status + (j.error ? ' (' + String(j.error).slice(0, 90) + ')' : '');
    } catch (e) { if (attempt >= 40) { log('   ✗ could not reach Chutznik: ' + (e && e.message)); return false; } why = 'Chutznik could not be reached (' + (e && e.message) + ')'; }
    const waitS = [20, 40, 60, 120, 180, 300][Math.min(5, attempt)];
    if (attempt === 0 || attempt % 5 === 0) log('   ⏳ ' + why + ' — "' + String(item.title || '').slice(0, 40) + '" is kept and tried again in ' + waitS + ' s');
    _roomAt = 0;   // the next post looks at the site's room afresh
    await _nap(waitS * 1000);
  }
}


// ── Who is who: privacy ids (@lid) → real numbers, from the member lists ────
// Newer WhatsApp groups show people by a privacy id instead of a number, and
// Baileys does not always know the number behind it. The group member list
// does: it carries both. Read once on connect and every hour, kept on disk.
const LIDS_FILE = path.join(__dirname, 'lids.json');
let LIDS = {}; try { LIDS = JSON.parse(fs.readFileSync(LIDS_FILE, 'utf8')) || {}; } catch (e) {}
function digitsOf(j) { return String(j || '').split('@')[0].split(':')[0].replace(/\D/g, ''); }
async function refreshLids(sock) {
  try {
    const all = await sock.groupFetchAllParticipating();
    let n = 0;
    for (const jid of Object.keys(all || {})) {
      const md = all[jid] || {};
      if (md.subject) groupNames.set(jid, md.subject);
      for (const p of (md.participants || [])) {
        const ids = [p.id, p.jid, p.lid, p.phoneNumber].filter(Boolean).map(String);
        const lid = ids.find(x => /@lid$/i.test(x));
        const pn  = ids.find(x => /@s\.whatsapp\.net$/i.test(x));
        if (!lid || !pn) continue;
        const l = digitsOf(lid), d = digitsOf(pn);
        if (l && d && LIDS[l] !== d) { LIDS[l] = d; n++; }
      }
    }
    if (n) { try { fs.writeFileSync(LIDS_FILE, JSON.stringify(LIDS)); } catch (e) {} }
    log('👥 member lists: ' + Object.keys(LIDS).length + ' privacy ids matched to numbers' + (n ? ' (+' + n + ' new)' : ''));
  } catch (e) { log('member lists not read: ' + (e && e.message)); }
}
function phoneForLid(participant) {
  const d = LIDS[digitsOf(participant)];
  return d ? normalizePhone('+' + d) : '';
}

// ── Group names (cached) ─────────────────────────────────────────────────────
const groupNames = new Map();
async function groupName(sock, jid) {
  if (groupNames.has(jid)) return groupNames.get(jid);
  try { const md = await sock.groupMetadata(jid); groupNames.set(jid, md.subject || jid); }
  catch (e) { groupNames.set(jid, jid.split('@')[0]); }
  return groupNames.get(jid);
}


// ═════════════════════════════════════════════════════════════════════════════
// CONTACT / TEXT HYGIENE  (added Sep 2026)
//
// WhatsApp now hands us a privacy "LID" instead of a real number for most
// senders — a 14-15 digit id like 96456979558409. The old code wrote that
// straight into contactPhone, which is where the bogus "+201…" numbers on the
// site came from. Rule now: a number is only used if it validates as a real
// phone, and real numbers are pulled out of the message TEXT.
// ═════════════════════════════════════════════════════════════════════════════

function normalizePhone(raw) {
  if (!raw) return '';
  const hadPlus = String(raw).trim().startsWith('+');
  const d = String(raw).replace(/\D/g, '');
  if (!d) return '';
  if (d.length > 13) return '';                       // LID, not a phone
  if (d.startsWith('972')) {
    const r = d.slice(3);
    if (!/^(?:5\d|[23489])\d{7}$/.test(r)) return '';
    return r.length === 9
      ? '+972-' + r.replace(/^(\d{2})(\d{3})(\d{4})$/, '$1-$2-$3')
      : '';
  }
  if (d.startsWith('0')) {
    if (/^05\d{8}$/.test(d))     return d.replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3');
    if (/^0[23489]\d{7}$/.test(d)) return d.replace(/^(\d{2})(\d{3})(\d{4})$/, '$1-$2-$3');
    return '';
  }
  if (hadPlus && d.length >= 10 && d.length <= 13) return '+' + d;
  return '';
}

// Israeli numbers inside free text. Digit boundaries stop it matching a slice
// of a long LID (e.g. "0841152" sitting inside 257208411529315).
const PHONE_RE = /(?:(?<!\d)\+972[-.\s]?|(?<!\d)0)(?:5\d|[23489])[-.\s]?\d{3}[-.\s]?\d{4}(?!\d)/g;
// the number inside a wa.me / api.whatsapp.com link counts as a phone number in the text
function waLinkPhones(t) { const out = []; const re = /(?:wa\.me\/|api\.whatsapp\.com\/send\?(?:[^\s]*?&)?phone=)\+?(\d{9,15})/gi; let m; while ((m = re.exec(String(t || '')))) { let d = m[1]; if (/^972/.test(d)) d = '0' + d.slice(3); const n = normalizePhone(d); if (n && !out.includes(n)) out.push(n); } return out; }
function phonesInText(t) {
  const out = [];
  for (const m of String(t || '').matchAll(PHONE_RE)) {
    const p = normalizePhone(m[0]);
    if (p) out.push(p);
  }
  return [...new Set(out)];
}
const EMAIL_RE = /\b[\w.+-]+@[\w-]+\.[\w.]{2,}\b/g;
const URL_RE   = /\bhttps?:\/\/\S+|\bwww\.[\w-]+\.[\w.\/-]+/gi;
function emailsInText(t){ return [...new Set(String(t||'').match(EMAIL_RE) || [])]; }
function urlsInText(t){
  return [...new Set((String(t||'').match(URL_RE) || []).filter(u => !/wa\.me|whatsapp\.com|chat\.whatsapp/i.test(u)))];
}

// Emoji / pictograph stripper — used on titles so the feed stays clean.
const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2190}-\u{21FF}\u{2300}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}]/gu;
function stripEmoji(t){ return String(t||'').replace(EMOJI_RE, '').replace(/\s{2,}/g, ' ').trim(); }

// Body cleanup: drop contact details we've lifted into their own fields, and
// tidy the runaway blank lines that WhatsApp posts are full of.
function cleanBody(text, contacts) {
  let t = String(text || '');
  (contacts.phones || []).forEach(p => {
    const digits = p.replace(/\D/g, '').slice(-9);
    if (digits.length === 9) t = t.replace(new RegExp('(?:\\\\+?972[-.\\\\s]?|0)[-.\\\\s\\\\d]{0,4}' + digits.split('').join('[-.\\\\s]?') + '(?!\\\\d)', 'g'), '');
  });
  (contacts.emails || []).forEach(e => { t = t.split(e).join(''); });
  (contacts.urls   || []).forEach(u => { t = t.split(u).join(''); });
  return t
    // legacy decorations this bridge used to add (and any (+123456789012) ids)
    .replace(/\((?:\+)?\d{9,}\)/g, '')
    .replace(/^\s*[❓]\s*/gm, '')
    .replace(/^.*?\basked:\s*$/gim, '')
    .replace(/^\s*(?:💬\s*)?The community answered:\s*$/gim, '')
    .replace(/^\s*[—–-]\s*Posted by .*$/gim, '')
    .replace(/^\s*📞\s*Numbers mentioned:.*$/gim, '')
    .replace(/^\s*📷\s*From the attached image[s]?:.*$/gim, '')
    .replace(/^\s*(?:https?:\/\/|www\.|wa\.me\/)\S*(?:\?[^\n]*)?$/gim, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/^[ \t]*[-–—:•]+[ \t]*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s+|\s+$/g, '')
    .replace(/(?:call|whatsapp|contact|tel|phone)\s*[:\-]?\s*$/gim, '')
    .trim();
}

// Long or airy messages get condensed. Cuts on a sentence/line boundary.
function summarize(text, limit) {
  limit = limit || 700;
  const t = String(text || '').trim();
  const dense = t.replace(/\s+/g, ' ');
  const airy = t.length > 0 && (t.length - dense.length) / t.length > 0.25;
  if (dense.length <= limit && !airy) return t;
  const src = airy ? dense : t;
  if (src.length <= limit) return src;
  let cut = src.slice(0, limit);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('\n'), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (stop > limit * 0.55) cut = cut.slice(0, stop + 1);
  return cut.trim() + ' …';
}

// A title that actually describes the post.
// true when the text has at least one line that could be a title (not just a
// link, a number, a greeting)
function hasTitleWords(body) {
  const t = smartTitle(body, '', '');
  return !!t && !/^From /.test(t) && t !== 'Apartment available' && t !== 'From a local business' && t !== 'A question for the community';
}
// the common message openings, turned into a title that says what the post is
function shapeTitle(t) {
  let x = String(t || '').trim().replace(/^[\s:;,.!-]+/, '');
  if (/^[A-Za-z][\w' ]{2,24}:\s/.test(x)) return x;   // already labelled ("Wanted: 3 bdrm", "Refuit Health Center: …")
  const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);
  const clean = (w) => String(w || '').replace(/^[\s:;,.!-]+/, '').replace(/[\s?.!,;:]+$/, '').replace(/^\s*(?:a |an |the |some |any |seeking |looking for )/i, '').trim();
  const rest = (w) => { const c = clean(w); return c && !/^(?:or|in|for best|at|to|by)\b/i.test(c) ? c : null; };
  let m;
  if ((m = x.match(/^(?:selling|for sale:?|i am selling|i'm selling|we are selling)\s+(.+)/i))) { const r = rest(m[1]); if (r) return 'For sale: ' + r; }
  if ((m = x.match(/^(?:giving away|free to a good home|free:?|to give away|gifting)\s*:?\s*(.+)/i))) { const r = rest(m[1]); if (r) return 'Giving away: ' + r; }
  if ((m = x.match(/^(?:does |do )?(?:any ?one|any ?body|someone|somebody)\s+(?:know|knows|have|has|heard|got|use|used|recommend|recommends|tried)\s+(?:of |about |where |who |which |if |whether |a |an |the |some |any |good |a good )?(.+)/i))) { const r = rest(m[1]); if (r) return 'Seeking ' + r; }
  if ((m = x.match(/^(?:looking for|seeking|searching for|in search of|iso|need|needs|needed|wanted|want|i need|we need)\s*:?\s+(.+)/i))) return 'Seeking ' + clean(m[1]);
  if ((m = x.match(/^(?:any|anyone have|anyone has)\s+(\w[\w' -]*?)(?:\s+(?:in|near|around|for|who|that|available|avail)\b.*)?[?.!]*$/i)) && m[1].length > 2) return 'Seeking ' + clean(m[0].replace(/^(?:any|anyone have|anyone has)\s+/i, ''));
  if ((m = x.match(/^(?:which|what|where|who|when|how|is there|are there|has anyone|have you|did anyone|does anybody|do they|is anyone|can anyone|could anyone|would anyone)\b(.*)/i))) return 'Question: ' + clean(x.charAt(0).toLowerCase() + x.slice(1));
  if ((m = x.match(/^(?:found|lost)\s*:?\s+(.+)/i))) { const r = rest(m[1]); if (r) return cap(x.slice(0, 5).toLowerCase().replace(/\s+$/, '')) + ': ' + r; }
  if ((m = x.match(/^(?:i have|i've got|have)\s*:?\s+((?:\$|₪|£|€)\s?\d[\d,]*.*)/i))) return 'Exchange: ' + clean(m[1]);
  if (/^(?:was|now|only|just|save)\s*\$?\d/i.test(x) || /^\d+\s*\$|^\$\s*\d+\s*(?:off)?$/i.test(x)) return '';   // a bare price is not a title: the picture's words will do
  return x;
}
// a message that lists several jobs ("Recruiter Remote~Full Time / Territory Manager Remote - Full Time / …")
// is a listing, and its title says so (Miriam, 13 Oct 2026: "a general listing of newly posted remote jobs")
function jobListTitle(body) {
  const text = stripEmoji(String(body || '')).replace(/\r/g, '');
  const parts = text.split(/\b(?:full|part)[\s-]?time\b/i);
  const names = [];
  let remote = 0;
  for (const seg of (parts.length >= 4 ? parts.slice(0, -1) : [])) {   // three jobs or more
    let tail = seg.replace(/https?:\/\/\S+/g, '\n').replace(/\bjobsgemach\.com\S*/gi, '\n').split('\n').map((x) => x.trim()).filter(Boolean).pop() || '';
    if (/\b(?:fully )?remote\b|hybrid/i.test(tail)) remote++;
    tail = tail.replace(/\b(?:fully\s+)?(?:remote|hybrid|on-?site|in[- ]office|us[- ]based|israel[- ]based)\b/gi, '').replace(/[~\-–|·:,\s]+$/g, '').replace(/^[~\-–|·:,\s]+/g, '').replace(/\s{2,}/g, ' ').trim();
    if (tail.length >= 3 && tail.length <= 60 && !/^(?:job|jobs|position|location|salary)\b/i.test(tail)) names.push(tail);
  }
  // the other shape: one job per paragraph, its name on the first line and "Remote ~ Full Time" under it
  if (names.length < 3) {
    const blocks = text.split(/\n\s*\n/).map((b) => b.split('\n').map((x) => x.trim()).filter(Boolean)).filter((b) => b.length >= 2 && b.length <= 4);
    const alt = []; let altRemote = 0;
    for (const b of blocks) {
      const rest = b.slice(1).join(' ');
      if (!/\b(?:remote|hybrid|full[\s-]?time|part[\s-]?time|f\/t|p\/t)\b/i.test(rest) || /https?:\/\//i.test(b[0]) || b[0].length > 60 || b[0].length < 3) continue;
      if (/remote|hybrid/i.test(rest)) altRemote++;
      alt.push(b[0].replace(/[~\-–|·:,\s]+$/g, '').trim());
    }
    if (alt.length >= 3 && alt.length > names.length) { names.length = 0; names.push(...alt); remote = altRemote; }
  }
  if (names.length < 3) return '';
  const label = remote >= Math.ceil(names.length / 2) ? 'New remote jobs' : 'New jobs';
  let t = label + ': ' + names.slice(0, 3).join(', ');
  if (names.length > 3) t += ' + ' + (names.length - 3) + ' more';
  if (t.length > 90) { const cut = t.slice(0, 88).replace(/,?\s+\S*$/, ''); t = cut + '…'; }
  return t;
}
function smartTitle(body, kind, chatName) {
  const listed = jobListTitle(body); if (listed) return listed;
  const lines = String(body || '').split('\n').map(l => stripEmoji(l).trim()).filter(Boolean);
  const junk = l => !l || l.length < 6
    || EMAIL_RE.test(l) && l.replace(EMAIL_RE, '').trim().length < 3
    || /^https?:\/\//i.test(l)
    // a bare link of any shape (wa.me/…, Https://drive…, bit.ly/x), a phone
    // number from anywhere, or fancy-lettered "Sponsored": never a title
    || /^(?:https?:\/\/|www\.|wa\.me\/|[\w.-]+\.(?:com|net|org|co\.il|me|ly|link|app|io|info|co)\b)/i.test(l)
    || normalizePhone(l) !== ''
    || /^\+?\d[\d\s().\-]{6,}$/.test(l)
    || /^\d[\d\s.\-]*$/.test(l)
    || /^[\u{1D400}-\u{1D7FF}\s]+$/u.test(l)
    // attribution / boilerplate, never a real title
    || /\basked:\s*$/i.test(l)
    || /^[—–-]\s*Posted by\b/i.test(l)
    || /^The community answered/i.test(l)
    || /^(?:Numbers mentioned|From the attached image)/i.test(l)
    || /^(?:hi|hello|hey|thanks|thank you|todah|shkoyach|b\"h|bh)\b[\s!.,]*$/i.test(l);
  EMAIL_RE.lastIndex = 0;
  let first = lines.map((l) => shapeTitle(l)).find(l => l && !junk(l)) || '';
  // WhatsApp shouting -> sentence case, so the feed doesn't scream
  if (first && first.length > 12 && first === first.toUpperCase() && /[A-Z]{4}/.test(first)) {
    first = first.charAt(0) + first.slice(1).toLowerCase();
  }
  first = shapeTitle(first);
  first = first.replace(/(?:https?:\/\/|www\.)\S+/gi, '').replace(/\b[\w.-]+\.(?:com|net|org|co\.il|me|ly|link|app|io|info)\/\S*/gi, '').trim();   // a title is never a link (13 Oct 2026: "Https://chat.whatsapp.com/…")
  first = first.replace(/\((?:\+)?\d{9,}\)/g, '')
               .replace(/^["'\u201c\u201d\u2018\u2019]+|["'\u201c\u201d\u2018\u2019]+$/g, '')
               .replace(/\s{2,}/g, ' ').replace(/[*_~`]/g, '').trim();
  if (first.length > 90) {
    let cut = first.slice(0, 90);
    const sp = cut.lastIndexOf(' ');
    first = (sp > 45 ? cut.slice(0, sp) : cut) + '…';
  }
  if (first) return first;
  if (kind === 'rental') return 'Apartment available';
  if (kind === 'ad') return 'From a local business';
  if (kind === 'question') return 'A question for the community';
  // never the chat's name: a group called "#Pepperspray" put its name on 25 posts (Miriam, 26 Nov 2026: "Never ever say pepper spray!!!")
  return 'From the community';
}

// Cross-group duplicate detection: the same ad pasted into several groups.
// Keyed on the message text alone (group and sender deliberately excluded).
function contentKey(text) {
  const norm = stripEmoji(String(text || ''))
    .toLowerCase().replace(/[^a-z0-9֐-׿ ]+/g, ' ').replace(/\s+/g, ' ').trim()
    .split(' ').filter(w => w.length > 2).slice(0, 40).join(' ');
  return fingerprint(norm || String(text || '').slice(0, 200));
}
const DEDUPE_HOURS = Number(process.env.DEDUPE_HOURS || 6);
const DEDUPE_FILE = path.join(__dirname, 'recent-content.json');
let RECENT = new Map();
try { RECENT = new Map(JSON.parse(fs.readFileSync(DEDUPE_FILE, 'utf8'))); } catch (e) {}
function saveRecent() {
  try {
    const cutoff = Date.now() - DEDUPE_HOURS * 3600 * 1000 * 4;
    const keep = [...RECENT].filter(([, ts]) => ts > cutoff).slice(-5000);
    RECENT = new Map(keep);
    fs.writeFileSync(DEDUPE_FILE, JSON.stringify(keep));
  } catch (e) {}
}
function isRecentDuplicate(key, ts) {
  const prev = RECENT.get(key);
  if (prev && Math.abs(ts - prev) < DEDUPE_HOURS * 3600 * 1000) return true;
  RECENT.set(key, ts); saveRecent();
  return false;
}


// ═════════════════════════════════════════════════════════════════════════════
// RENTAL TITLES  (Sep 2026)
// Miriam's format, written as plain English:
//   "2 bdrm short term avail in Ramat Eshkol for Sukkos for 110/night"
// Order: bedrooms · short/long term · location · holiday (if any) · price.
// Requests ("looking for…") are prefixed "Wanted:" rather than "avail", so an
// ask is never dressed up as an offer.
// ═════════════════════════════════════════════════════════════════════════════
const HOOD_ABBR = { RE:'Ramat Eshkol', SM:'Sanhedria', RS:'Ramat Shlomo', RBS:'Ramat Bet Shemesh' };
const HOLIDAY_ABBR = { RH:'Rosh Hashana', YK:'Yom Kippur', SKS:'Sukkos' };
const HOODS = [
  'City Center (Jerusalem)',
  'Old City Bet Shemesh',
  'Ramat Bet Shemesh A',
  'Ramat Bet Shemesh B',
  'Ramat Bet Shemesh C',
  'Ramat Bet Shemesh D',
  'Sanhedria Murchevet',
  'Ramat Beit Shemesh',
  'Ramat Bet Shemesh',
  'Givat Hamivtar',
  'Kiryat Malachi',
  'Zichron Yaakov',
  'Givat Sharett',
  'Migdal HaEmek',
  'Rishon LeZion',
  'Shikun Chabad',
  'Shmuel Hanavi',
  'Zichron Moshe',
  'Arzei Habira',
  'Arzei HaBira',
  'Beit Hakerem',
  'Beit Shemesh',
  'Beit Yisrael',
  'Hod HaSharon',
  'Kiryat Moshe',
  'Kiryat Yovel',
  'Maalot Dafna',
  'Mekor Baruch',
  'Pardes Hanna',
  'Ramat Eshkol',
  'Ramat Shlomo',
  'Yerushalayim',
  'Bayit Vegan',
  'Bet Shemesh',
  'Ezras Torah',
  'French Hill',
  'Givat Shaul',
  'Gush Etzion',
  'Kiryat Belz',
  'Mattersdorf',
  'Neve Yaakov',
  'Nof HaGalil',
  'Petah Tikva',
  'Rosh HaAyin',
  'Kiryat Gat',
  'Kiryat Ono',
  'Ness Ziona',
  'Nofei Aviv',
  'Pisgat Zev',
  'Telz Stone',
  'Bnei Brak',
  'Givat Zev',
  'Givatayim',
  'Jerusalem',
  'Kfar Saba',
  'Or Yehuda',
  'Ramat Gan',
  'Sanhedria',
  'Sorotzkin',
  'Ashkelon',
  'Caesarea',
  'Har Homa',
  'Herzliya',
  'Nachalot',
  'Nachlaot',
  'Nahariya',
  'Old City',
  'Rachavia',
  'Rechavia',
  'Tel Arza',
  'Tel Aviv',
  'Tiberias',
  'Bat Yam',
  'Har Nof',
  'Karmiel',
  'Katamon',
  'Netanya',
  'Netivot',
  'Rehovot',
  'Talpiot',
  'Unsdorf',
  'Arnona',
  'Ashdod',
  'Dimona',
  'Geulah',
  'Hadera',
  'Mamila',
  'Ofakim',
  'Romema',
  'Sderot',
  'Afula',
  'Efrat',
  'Eilat',
  'Geula',
  'Haifa',
  'Holon',
  'Ramla',
  'Ramot',
  'Tzfas',
  'Yehud',
  'Akko',
  'Arad',
  'Baka',
  'Elad',
  'Gilo',
  'Yafo',
  'Lod'
];
const HOLIDAYS = [
  ['sukkos|sukkot|succos|succot|(?:for|over|during) (?:the )?(?:chag|yom tov|chol hamoed)','Sukkos'], ['pesach|passover','Pesach'],
  ['rosh hashan(?:a|ah)','Rosh Hashana'], ['yom kippur','Yom Kippur'],
  ['chanuk(?:a|ah)|hanukkah','Chanuka'], ['purim','Purim'],
  ['shavuos|shavuot','Shavuos'], ['bein hazmanim','Bein Hazmanim'],
  ['chol hamoed','Chol Hamoed'], ['yom tov','Yom Tov'],
  ['summer','the summer'], ['winter','the winter']];


// Building complexes people name instead of a street. Miriam's list -- add more
// here as they come up; they're matched before the neighbourhood so a title can
// read "in Tenuva, Ramat Eshkol".
const COMPLEXES = ['Tenuva','Kaduri','Shefa','Shefa Mall','Merkaz Shefa','Grand Court','Kiryat Belz'];

// One short, specific thing that makes a listing stand out. First match wins,
// so the list is ordered from most distinctive to most generic.
const RENTAL_FEATURES = [
  [/\bpent\s?house\b/i,                         'penthouse'],
  [/\bduplex\b/i,                               'duplex'],
  [/\b(?:luxur\w*|high[- ]end|upscale)\b/i,     'luxury'],
  [/\b(?:stunning|amazing|breathtaking|gorgeous|beautiful)\s+views?\b|\bview of the (?:old city|kotel|city)\b/i, 'stunning views'],
  [/\bviews?\b/i,                               'nice views'],
  [/\b(?:s[uo]k+[ao]?h?|succ?[ao]h?)\s*(?:porch|balcony|mirpeset|deck)\b/i, 'sukkah balcony'],
  [/\b(?:newly|just|fully|recently)\s+renovated\b|\brenovated\b|\bbrand[- ]new\b/i, 'newly renovated'],
  [/\b(?:huge|big|large|spacious)\s+(?:balcon\w+|mirpeset|porch)\b/i, 'big balcony'],
  [/\b(?:top|high)\s+floor\b/i,                 'high floor'],
  [/\bground\s+floor\b/i,                       'ground floor'],
  [/\b(?:private\s+)?(?:garden|yard|gina)\b/i,  'private garden'],
  [/\b(?:huge|spacious|large|roomy)\b/i,        'spacious'],
  [/\bfully\s+furnished\b|\bfurnished\b/i,      'fully furnished'],
  [/\b(?:private\s+)?parking\b|\bchanaya\b/i,   'parking included'],
  [/\belevator\b|\bmaalit\b/i,                  'elevator'],
  [/\b(?:cheap|bargain|great\s+price|price\s+drop|reduced|must\s+go)\b/i, 'great price'],
  [/\b(?:great|prime|central|amazing|perfect)\s+location\b|\bvery\s+central\b/i, 'great location'],
  [/\b(?:steps|walking\s+distance|next\s+door)\s+(?:to|from)\b|\bnear\s+(?:shul|kotel|shops)\b/i, 'walk to shul'],
  [/\bquiet\b|\bpeaceful\b/i,                   'quiet street'],
  [/\bwasher\b.*\bdryer\b|\bdryer\b/i,          'washer & dryer'],
  [/\bmachsan\b|\bstorage\b/i,                  'storage room'],
  [/\bmirpeset\b|\bbalcon\w+\b|\bporch\b/i,     'balcony'],
];
function rentalFeature(text) {
  const t = String(text || '');
  for (const [re, label] of RENTAL_FEATURES) if (re.test(t)) return label;
  return '';
}

const RENT_REQ_STRONG = /\b(?:i'?m|i am|we'?re|we are|my (?:family|parents|kids|daughter|son|friend)s?(?: and i)?|(?:a |an |young )?(?:girl|boy|guy|woman|man|lady|couple|family|student|bochur|seminary girl|sem girl|someone|friend|client|newlyweds?)s?)\s+(?:are\s+|is\s+)?looking\b|\blooking to (?:join|share|move|find)\b|\b(?:my|our) budget\b|\bbudget (?:is|of|around|about|up to|max)\b|\bbudget:\s*\S|\bany leads\b|\bdoes anyone\b|\banyone (?:know|have|got|renting|subletting|has)\b|\biso\b|\bin search of\b|\bwanted\b|\bseeking\b|\blooking to rent\b|\bwant(?:ed|ing)? to rent\b|\bneed(?:ed|ing)? (?:a|an|to find) (?:apartment|apt|flat|place|room|dira|sublet)|\blooking for (?:a |an )?(?:apartment|apt|flat|place|room|dira|sublet|somewhere|something)\b.*?\b(?:budget|for (?:my|our|us|me)|we (?:are|need)|i (?:am|need))/;
const RENT_REQ_WEAK   = /\blooking (?:for|to)\b|\bneed(?:ed|ing)?\s+(?:a|an|to|small|big|\d)/;
const RENT_OFFER      = /\bfor rent\b|\bto let\b|\brent(?:ing)? out\b|\bnow renting\b|\bsublett?(?:ing)?\s+(?:my|our|a |an |available|avail)\b|\b(?:apartment|apt|flat|unit|room|dira|house|villa|penthouse|studio)\s+(?:is\s+)?(?:available|avail)\b|\bavailable (?:from|for|now|immediately|starting|over|during|this)\b|\bavail(?:able)? (?:from|for|now|immediately|starting|over|during|this)\b|\bfor sale\b|\bprice\s*:|\bfully furnished\b|\bcontact (?:me|us)\b|\bpm (?:me )?for (?:details|more|info)\b|\bdm for\b|\bbook(?:ing)? now\b|\bdon'?t miss\b|\bstunning\b|\bluxur(?:y|ious)\b|\bbrand[- ]new\b|\bnewly renovated\b|\bpanoramic\b|\bnew long term\b|\bentry (?:after|from|on)\b|\brealty\b|\bproperties\b|\/\s*month\b|per month\b|\/\s*night\b|per night\b|\bincludes\b|\bamenities\b/;
// An ad describing who the place suits ("ideal for a mature couple looking for
// comfort", "perfect for a family looking to settle") is an offer, not a
// request (Miriam, 22 Sep 2026: "this isn't WANTED"); those clauses are cut
// out before the request test, and an ad that opens with FOR RENT is an offer.
const TENANT_CLAUSE = /\b(?:ideal|perfect|suitable|great|good|excellent|suited|appropriate)\s+for\b[^.\n!]*|\bfor (?:a|an)\s+(?:young |mature |older |religious |chareidi |frum |quiet |small |large |big )?(?:couple|family|student|girl|boy|bochur|woman|man|person|professional)s?\b[^.\n!]*/g;
const OFFER_HEAD = /^\W*(?:for (?:long|short)[- ]?term rent|for rent|to let|(?:apartment|apt|flat|unit|penthouse|villa|house|studio)\s+(?:for rent|available|avail|to let)|available (?:now|from|for|immediately)|now (?:renting|available)|rental available)\b/;
function isForSaleText(t) {
  const x = String(t || '').toLowerCase();
  if (/\bfor sale\b|למכירה/.test(x.slice(0, 240))) return true;
  const rentWords = /\bfor rent\b|\bto let\b|\bper month\b|\/\s*mo(?:nth)?\b|\bper night\b|\/\s*night\b|\bsublet\b|\bmonthly\b/.test(x);
  // a price in the millions is a sale price (Miriam, 25 Sep 2026: "look at the prices")
  const millions = /(?:₪|nis|shekel|ש"ח|\$)\s?\d{1,3}(?:,\d{3}){2,}|\d{1,3}(?:,\d{3}){2,}\s?(?:₪|nis|shekel|ש"ח)|\b\d(?:\.\d{1,2})?\s?(?:m|million)\s?(?:nis|₪|shekel|dollars?|\$)|(?:₪|nis|\$)\s?\d(?:\.\d{1,2})?\s?(?:m|million)\b/i.test(x);
  if (millions && !rentWords) return true;
  return /\bfor sale\b|למכירה|\bsale price\b/.test(x) && !rentWords;
}
function saleTitle(t0, memo) {
  const orig = String(t0 || '').trim();
  if (/\bfor sale\b/i.test(orig) || !/\bavail|\bwanted\b|\bbdrm\b|\bterm\b/i.test(orig)) return orig.slice(0, 60);
  let t = orig.replace(/^\s*wanted:?\s*/i, '').replace(/\s+—.*$/, '').replace(/\b(?:short|long)[- ]?term\b/gi, '').replace(/\bavail(?:able)?\b/gi, '').replace(/\s+for (?:sukk?o[st]|pesach|passover|chag|yom tov|the chagim)\b.*$/i, '').replace(/\s{2,}/g, ' ').trim();
  let suffix = (orig.match(/\s+—\s*(.+)$/) || [])[1] || '';
  const beds = (t.match(/^(\d[\d\-–]*)\s*bdrm/i) || [])[1] || '';
  const area = (t.match(/\bin\s+(.+)$/i) || [])[1] || '';
  const m = String(memo || '').toLowerCase();
  const kind = /\bpenthouse\b/.test(m) ? 'penthouse' : /\bvilla\b/.test(m) ? 'villa' : /\btriplex\b/.test(m) ? 'triplex' : /\bduplex\b/.test(m) ? 'duplex' : /\bcottage\b/.test(m) ? 'cottage' : /\bgarden apartment\b/.test(m) ? 'garden apartment' : /\b(?:private )?house\b|\bhome\b/.test(m) ? 'house' : /\bplot\b|\bland\b/.test(m) ? 'plot' : 'apartment';
  if (suffix.toLowerCase() === kind) suffix = '';
  return ('For sale: ' + (beds ? beds + ' bdrm ' : '') + kind + (area ? ' in ' + area : '') + (suffix ? ' — ' + suffix : '')).replace(/\s{2,}/g, ' ').slice(0, 60);
}
const PERSONAL_RE = /\b(?:hatzl[ao]ch[ao]h?(?: rab[ao]h?)?|mazel tov|mazal tov|refuah shl?eim[ao]h?|davening for|davening that|thinking of you|good luck|b'?sha'?a tova|besha'?a tova|wishing you|came up on my (?:feed|youtube)|my youtube feed|on my feed|so (?:cute|funny|true)|love this|made my day|lol|haha|must watch|worth watching|check this out)\b|❤️|😂|🙏/i;
const VIDEO_LINK_RE = /youtu\.be\/|youtube\.com\/|tiktok\.com\/|instagram\.com\/(?:reel|p)\/|vimeo\.com\/|facebook\.com\/(?:watch|reel)|fb\.watch/i;
const GROUP_NOTICE_RE = /please be courteous|no[- ]?shows?\b|leave (?:us|them|people|me) hanging|group rules|rules of (?:the|this) group|this group is (?:only |strictly )?for|(?:please|pls|kindly) (?:don.?t|do not|dont) post|admin(?:s)? (?:note|reminder|message|announcement)|not the (?:place|group) for|keep (?:this|the) group (?:clean|on topic|for)|off[- ]topic|kindly refrain|removed from (?:the|this) group|no ads (?:allowed|please|in this group)|posting rules|please read the (?:description|rules)|reminder to (?:all|everyone) (?:in|on) (?:the|this) group|will be (?:blocked|removed|kicked)|this is a (?:friendly |gentle )?reminder|(?:group|chat) (?:description|guidelines)|be (?:respectful|considerate) (?:to|of)|(?:if|when) you (?:say yes|commit|agree) to a job|if your plans change/i;
// "in-house wig services" is not a house (a wig salon came in as a rental, 5 Oct 2026)
// a job written about apartments is still a job (Miriam, 7 Dec 2026: "Job. Catch such mistakes" — a travel company hiring
// someone "to find suitable apartments" for travelers went up as "Wanted: tov Ha'aretz", a Rental). A message that reads as a
// position offered or sought is never a rental, and in a job group the job wins over the apartment words.
const JOB_POST_RE = /\b(?:job (?:opportunit\w*|opening|offer|description|title)|we(?:'re| are) hiring|now hiring|is hiring|hiring (?:a|an|for)|looking (?:for|to hire) (?:someone|a person|a (?:girl|woman|lady)) to (?:handle|work|help (?:in|with|out in|me|us)|manage|run|sell|answer|join (?:our|my) (?:team|staff|business)|clean|come (?:to (?:my|our) (?:apartment|home|house) )?(?:and |to )?(?:clean|help|babysit|cook)|put (?:up )?flyers|do (?:cleaning|housework|deliveries)|cook|babysit|watch (?:my|our) (?:kids|children)|deliver|drive)|looking (?:for|to hire) (?:someone|a person) for (?:a|the) (?:job|position|role)|(?:recurring|steady|permanent) job|\bpay:|(?:looking for|seeking|need(?:ed)?|wanted:?) an? (?:assistant|secretary|office manager|sales ?(?:person|rep|agent)|representative|coordinator|bookkeeper|developer|designer|copywriter|teacher|morah|cleaner|cleaning lady|household help|babysitter|nanny|flyer distributor|delivery (?:person|driver)|driver)|commission[- ]based|on commission|salary|hourly wage|the (?:job|role|position) (?:involves|includes|requires)|(?:full|part)[- ]time (?:job|position|role)|work (?:remotely|from home)|remote (?:job|position|role|work)|send (?:your |a )?(?:cv|resume|résumé)|(?:cv|resume|résumé)s? to|apply (?:now|today|here|at|by|via)|position (?:available|open)|requirements?:|qualifications?:)\b|דרוש|דרושה|דרושים|משרה|קורות חיים/i;
// a business offering work on homes is not a rental (Miriam, 13 Dec 2026: "Huh" — a painter's "need your entire apartment repainted?
// we're here to help" went up as "Wanted: apartment in Jerusalem"): service words and no sign of a flat on offer
const HOME_SERVICE_RE = /\b(?:painting|painters?|repaint\w*|mold (?:removal|treatment)|wall repairs?|plaster(?:ing|er)|tiling|handym[ae]n|plumb(?:er|ers|ing)|electricians?|contractors?|moving (?:company|services?)|movers|pest control|exterminat\w+|cleaning (?:services?|company)|interior design\w*|free (?:estimates?|quotes?)|our services|(?:we(?:'|’)?re|we are|is) here to help)\b/i;
const FLAT_ON_OFFER_RE = /\b(?:for rent|to rent|to let|available (?:from|now|immediately)|avail\b|bdrm|\d+(?:\.5)?\s*(?:bedrooms?|rooms?)|per month|\/\s?month|a month)\b|להשכרה/i;
const homeService = (t) => HOME_SERVICE_RE.test(String(t || '')) && !FLAT_ON_OFFER_RE.test(String(t || ''));
// a retreat or trip that mentions the house the group stays in is not a rental (Miriam, 13 Dec 2026: "Huh" — a girls' surf retreat,
// "beautiful private house with a pool", went up as "Wanted: apartment"): retreat words and no sign of a flat on offer
const GETAWAY_RE = /\b(?:retreats?|shabbaton|surf(?:ing)? (?:lessons?|camp|trip)|yoga sessions?|(?:lessons?|sessions?|hike|meals)[^.\n]{0,40}\bincluded|what(?:'|’)?s included|meals (?:daily|a day))\b/i;
const getaway = (t) => GETAWAY_RE.test(String(t || '')) && !FLAT_ON_OFFER_RE.test(String(t || ''));
const HOUSING_RE = /\b(?<!in[- ])(apartments?|apt|apts|flat|dira|dirot|studios?|penthouse|cottage|duplex|basement unit|units?|houses?|villa|rooms? (?:for rent|to rent|available)|roommates?|vacation rentals?|short[- ]term rentals?|holiday (?:apartment|rental)|sublet|sublease|airbnb)\b|דירה|להשכרה/i;
// music and shows are not homes: "recorded in the studio" and "not available anywhere else" made a musical's cast album a rental (Miriam,
// 22 Dec 2026: "Huh subject? Fix all future") — unless the message plainly offers or asks for a place to live
const SHOW_RE = /\b(?:musicals?|albums?|cast recording|soundtrack|bonus tracks?|songs?|singers?|broadway|stage (?:show|production|film)|in the studio|recorded|performances?|(?:recording|music|dance|yoga|pilates|art|photo(?:graphy)?) studio)\b/i;
const HOME_SURE_RE = /\b(?:for rent|to let|sub-?let|bed ?rooms?|bdrms?|\d+(?:\.5)?\s*(?:rooms?|br|bdrm)|apartment|apt|penthouse|room ?mates?)\b|להשכרה|דירה/i;
function showNotHome(t) { return SHOW_RE.test(String(t || '')) && !HOME_SURE_RE.test(String(t || '')); }
const RENT_WORD_RE = /\b(rent|rental|rentals|renting|to let|for let|sublet|sublease|lease|available|avail|looking for|seeking|wanted|need)\b|להשכרה|מחפש/i;
function rentalIsWanted(low) {
  let t = String(low || '').toLowerCase();
  if (/\blooking for (?:a |an )?(?:\w+ ){0,3}(?:roommates?|room ?mates?|flatmates?|housemates?)\b/.test(t)) return false;   // offering a room, not asking for one
  if (OFFER_HEAD.test(t.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}*_~]/gu, ' ').trim())) return false;
  t = t.replace(TENANT_CLAUSE, ' ');
  if (RENT_REQ_STRONG.test(t)) return true;
  if (RENT_OFFER.test(t)) return false;
  return RENT_REQ_WEAK.test(t);
}
function rentalTitle(text) {
  const t = String(text || '');
  const low = t.toLowerCase();

  const NUMWORDS = {one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};
  const NUMW = '(?:one|two|three|four|five|six|seven|eight|nine|ten)';
  let beds = '';
  let m = low.match(/(\d+)\s*(?:or|to|-|,|\/)\s*(\d+)\s*(?:bdrm|bedroom|bed\b|br\b|room)/);
  if (m) beds = m[1] + '-' + m[2] + ' bdrm';
  else if ((m = low.match(/(?<![\d,.])(\d{1,2})\s*\+?\s*(?:bdrm|bedrooms?|beds?\b|br\b)/)) && Number(m[1]) >= 1 && Number(m[1]) <= 12) beds = m[1] + ' bdrm';
  else if (/\bstudio\b/.test(low)) beds = 'studio';
  else if ((m = low.match(new RegExp('\\b' + NUMW + '\\s*(?:or|to|-)\\s*' + NUMW + '\\s*(?:bdrm|bedrooms?|beds?|br\\b|room)'))))
    { const w = m[0].match(new RegExp(NUMW,'g')); beds = NUMWORDS[w[0]] + '-' + NUMWORDS[w[1]] + ' bdrm'; }
  else if ((m = low.match(new RegExp('\\b(' + NUMW + ')\\s*(?:bdrm|bedrooms?|beds?\\b|br\\b|room)'))))
    beds = NUMWORDS[m[1]] + ' bdrm';
  else if (/\b(?:single|private)\s+room\b|\broom available\b/.test(low)) beds = 'room';

  let term = '';
  const explicitShort = /\bshort[-\s]?term\b|\bnightly\b|per night|a night|\/\s*night|\bweekend\b|\bvacation\b/.test(low);
  const explicitLong  = /\blong[-\s]?term\b|\byearly\b|\bannual\b|per month|a month|\/\s*month|\bmonthly\b|year lease/.test(low);
  if (explicitShort) term = 'short term';
  else if (explicitLong) term = 'long term';

  let loc = '', locAt = Infinity;
  for (const h of HOODS) {
    const i = low.indexOf(h.toLowerCase());
    // earliest mention wins; on a tie the longer, more specific name wins
    // (so "Sanhedria Murchevet" beats "Sanhedria" at the same position)
    if (i > -1 && (i < locAt || (i === locAt && h.length > loc.length))) { locAt = i; loc = h; }
  }
  let complex = '';
  for (const c of COMPLEXES) {
    if (new RegExp('\\b' + c.replace(/\s+/g, '\\s+') + '\\b', 'i').test(t)) { complex = c; break; }
  }
  const place = complex && loc ? (complex + ', ' + loc) : (complex || loc);
  if (!loc) for (const k in HOOD_ABBR) { if (new RegExp('\\b' + k + '\\b').test(t)) { loc = HOOD_ABBR[k]; break; } }

  let hol = '';
  for (const [pat, name] of HOLIDAYS) { if (new RegExp('\\b(?:' + pat + ')\\b').test(low)) { hol = name; break; } }
  if (!hol) for (const k in HOLIDAY_ABBR) { if (new RegExp('\\b' + k + '\\b').test(t)) { hol = HOLIDAY_ABBR[k]; break; } }

  let price = '';
  const pm = t.match(/(?:₪|\$|nis\s*)?\s*(\d[\d,]{1,6})\s*(?:₪|nis|shekels?|\$)?\s*(?:\/|\s+per\s+|\s+a\s+)\s*(night|nite|month|mo\b|week)/i);
  if (pm) {
    const n = Number(pm[1].replace(/,/g, ''));
    if (n >= 20 && n <= 200000) {
      const unit = /night|nite/i.test(pm[2]) ? 'night' : /week/i.test(pm[2]) ? 'week' : 'month';
      price = (/\$/.test(pm[0]) ? '$' : '₪') + n + '/' + unit;
    }
  }

  // A monthly price means long term, a nightly one short term -- unless she
  // actually wrote "short term" / "long term", which always wins.
  if (price && !explicitShort && !explicitLong) term = /\/month$/.test(price) ? 'long term' : 'short term';
  else if (price && /\/month$/.test(price) && explicitShort && !/\bshort[-\s]?term\b/.test(low)) term = 'long term';

  // "Looking to rent" contains the words "to rent", so an offer test alone
  // read requests as offers. A request phrase now always wins.
  // An ad often opens with a sales question ("Looking for the perfect place to
  // stay this Rosh Hashanah?") and then offers an apartment FOR RENT -- that
  // is an offer, not a request. So: a clear first-person request always wins;
  // a bare "looking for" counts as a request only when nothing says it is an
  // offer (for rent / available from / renting out / sublet).
  const wants = rentalIsWanted(low);

  const head = [beds, term].filter(Boolean).join(' ');
  let out = wants
    ? 'Wanted: ' + (head || 'apartment')
    : (head || 'Apartment') + ' avail';
  if (place) out += ' in ' + place;
  if (hol)   out += ' for ' + hol;
  if (price) out += ' for ' + price;
  const feat = rentalFeature(t);
  if (feat) out += ' — ' + feat;
  return out.charAt(0).toUpperCase() + out.slice(1);
}


// ── Rental facts: bedrooms, term, price, per night/month ─────────────────────
// Read out of the text so a WhatsApp rental carries the same structured fields
// as one posted through the site's form — which is what makes the site's
// rental filters (bedrooms, short/long, price) work on it. The site runs the
// same rules for anything that arrived before this existed.
const _NUMW = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
function rentalFacts(text) {
  const low = String(text || '').toLowerCase().replace(/\s+/g, ' ');
  const out = {};
  let m;
  if (/\bstudio\b/.test(low)) out.beds = 0;
  else if ((m = low.match(/(?<![\d,])(\d{1,2}(?:\.5)?)\s*\+?\s*(?:bdrm|bdrms|bedrooms?|beds?\b|br\b|rooms?\b)/)) && parseFloat(m[1]) <= 12) out.beds = Math.round(parseFloat(m[1]));
  else if ((m = low.match(/\b(one|two|three|four|five|six|seven|eight)\s*(?:bdrm|bedrooms?|beds?\b|br\b|rooms?\b)/))) out.beds = _NUMW[m[1]];
  const isLong = /\blong[- ]?term\b|\byearly\b|\bannual\b|\blease\b|\bunfurnished\b|\bfor the year\b/.test(low);
  const isShort = /\bshort[- ]?term\b|\bsukk?o[st]\b|\bsucc?o[st]\b|\bpesach\b|\bpassover\b|\byom kippur\b|\byk\b|\brosh hashan?ah?\b|\brh\b|\bchagim\b|\bchag\b|\btishrei\b|\bholiday\b|\bvacation\b|\bweekend\b|\bshabbo?s\b|\bshabbat\b|\bper night\b|\/night|\ba night\b|\bnightly\b|\bbein hazmanim\b|\bsummer\b|\bshort[- ]?let\b/.test(low);
  if (isLong && !isShort) out.term = 'long';
  else if (isShort && !isLong) out.term = 'short';
  else if (isLong) out.term = 'long';
  const P = [
    /(?:₪|nis|shekels?|\$|usd)\s*(\d{1,3}(?:,\d{3})+|\d{3,6})\b(?:\s*(?:\/|per|a|for the)\s*(night|nite|month|mo\b|week))?/,
    /(\d{1,3}(?:,\d{3})+|\d{3,6})\s*(?:₪|nis|shekels?|sh\b|\$|usd)(?:\s*(?:\/|per|a)\s*(night|nite|month|mo\b|week))?/,
    /(\d{1,3}(?:,\d{3})+|\d{3,6})\s*(?:\/|per|a)\s*(night|nite|month|mo\b|week)/,
    /(\d{1,2})k\b(?:\s*(?:\/|per|a)\s*(night|nite|month|mo\b))?/,
  ];
  for (const re of P) {
    const mm = low.match(re);
    if (!mm) continue;
    let n = parseInt(mm[1].replace(/,/g, ''), 10);
    if (re === P[3]) n *= 1000;
    if (n < 100 || n > 200000) continue;
    out.price = String(n);
    const hit = mm[0]; out.currency = /\$|usd/.test(hit) ? '$' : /€|eur/.test(hit) ? '€' : /₪|nis|shek|\bsh\b/.test(hit) ? '₪' : '';
    const unit = mm[2] || '';
    if (/night|nite/.test(unit)) out.priceMode = 'night';
    else if (/month|mo/.test(unit)) out.priceMode = 'month';
    else if (/week/.test(unit)) out.priceMode = 'week';
    break;
  }
  // a unit only when the ad gave one; long term is monthly by nature; a short-term ad with a bare
  // number stays bare — it may be the price of the whole chag, not a night (Miriam, 7 Oct 2026)
  if (out.price && !out.priceMode) {
    if (/\b(per night|\/night|a night|nightly|\/n\b)\b/.test(low)) out.priceMode = 'night';
    else if (/\b(per month|\/month|a month|monthly|\/m\b)\b/.test(low)) out.priceMode = 'month';
    else if (/\b(per week|\/week|a week|weekly|\/wk\b)\b/.test(low)) out.priceMode = 'week';
    else if (out.term === 'long') out.priceMode = 'month';
  }
  return out;
}

// ── Message intake: Baileys message → our shape ──────────────────────────────
function innerOf(m) {
  const msg = m.message || {};
  return msg.ephemeralMessage?.message || msg.viewOnceMessage?.message || msg.viewOnceMessageV2?.message || msg;
}
function textOf(m) {
  const inner = innerOf(m);
  return inner.conversation || inner.extendedTextMessage?.text || inner.imageMessage?.caption || inner.videoMessage?.caption || inner.documentMessage?.caption || '';
}
// The contextInfo (quoted message, @mentions) lives inside whichever message
// type this happens to be.
function ctxOf(m) {
  const inner = innerOf(m);
  for (const k of Object.keys(inner)) {
    const v = inner[k];
    if (v && typeof v === 'object' && v.contextInfo) return v.contextInfo;
  }
  return null;
}
// A shared contact (vCard) → { name, phones[] }
function parseVcard(vc, fallbackName) {
  const name = (String(vc || '').match(/^FN:(.+)$/m) || [])[1] || fallbackName || '';
  const phones = [];
  for (const line of String(vc || '').split(/\r?\n/)) {
    if (!/^(?:item\d+\.)?TEL/i.test(line)) continue;
    const waid = (line.match(/waid=(\d+)/) || [])[1];
    const raw = line.split(':').slice(1).join(':').trim();
    const p = normalizePhone(waid ? '+' + waid : raw) || normalizePhone(raw);
    if (p && !phones.includes(p)) phones.push(p);
  }
  return { name: stripEmoji(name).trim(), phones };
}
function cardsOf(m) {
  const inner = innerOf(m);
  const out = [];
  if (inner.contactMessage) out.push(parseVcard(inner.contactMessage.vcard, inner.contactMessage.displayName));
  if (inner.contactsArrayMessage && Array.isArray(inner.contactsArrayMessage.contacts))
    for (const c of inner.contactsArrayMessage.contacts) out.push(parseVcard(c.vcard, c.displayName));
  return out.filter(c => c.name || c.phones.length);
}
// A link with WhatsApp's own preview (title / description)
function linkOf(m) {
  const e = innerOf(m).extendedTextMessage;
  if (!e) return null;
  const url = e.canonicalUrl || e.matchedText || (urlsInText(e.text || '')[0]);
  if (!url) return null;
  return { url, title: stripEmoji(e.title || '').trim(), description: stripEmoji(e.description || '').trim().slice(0, 200) };
}
// Names we have seen people use, by phone/id -- so "@Sara" can become a real
// name and number in a comment.
const NAMES_FILE = path.join(__dirname, 'names.json');
let NAMES = new Map();
try { NAMES = new Map(JSON.parse(fs.readFileSync(NAMES_FILE, 'utf8'))); } catch (e) {}
const saveNames = () => { try { fs.writeFileSync(NAMES_FILE, JSON.stringify([...NAMES].slice(-20000))); } catch (e) {} };
function imageOf(m) {
  const inner = innerOf(m);
  if (inner.imageMessage) return inner.imageMessage;
  // a flyer sent as a file to keep its quality (Miriam, 6 Oct 2026: "nothing can be missed")
  const d = inner.documentMessage || inner.documentWithCaptionMessage?.message?.documentMessage;
  if (d && (/^image\//i.test(String(d.mimetype || '')) || /\.(jpe?g|png|webp)$/i.test(String(d.fileName || '')))) return Object.assign({}, d, { mimetype: /^image\//i.test(String(d.mimetype || '')) ? d.mimetype : 'image/jpeg', _asDocument: true });
  return null;
}
function docOf(m) {
  const msg = m.message || {};
  const inner = msg.ephemeralMessage?.message || msg.viewOnceMessage?.message || msg;
  return inner.documentMessage || inner.documentWithCaptionMessage?.message?.documentMessage || null;
}
// the words of a PDF (first pages), tidied like OCR text
async function pdfText(buf) {
  try {
    const { PDFParse } = require('pdf-parse');
    const parser = new PDFParse({ data: new Uint8Array(buf) });
    const r = await parser.getText({ last: 3 }); try { await parser.destroy(); } catch (e) {}
    const text = String(r && r.text || '').replace(/--\s*\d+ of \d+\s*--/g, ' ').replace(/\s+/g, ' ').trim();
    return readsLikeText(text) ? text.substring(0, 1500) : '';
  } catch (e) { log('   PDF not read: ' + (e && e.message)); return ''; }
}
async function intake(sock, m, chatName) {
  const key = m.key || {};
  const participant = key.participant || key.remoteJid || '';
  // For @lid participants WhatsApp gives a privacy id (14-15 digits), not a
  // phone. Only keep it if it actually validates -- this is where the bogus
  // "+201..." numbers on the site were coming from.
  const rawId = participant ? participant.split('@')[0].split(':')[0] : '';
  // Newer WhatsApp groups identify people by a privacy id (@lid), not their
  // number. Baileys usually supplies the real number alongside it
  // (participantAlt); failing that, ask its lid→number mapping. This is what
  // lets "pls pm me" posts carry the poster's own number.
  let pnJid = key.participantAlt || key.remoteJidAlt || '';
  if (!pnJid && /@lid$/i.test(participant)) {
    try {
      const map = sock && sock.signalRepository && sock.signalRepository.lidMapping;
      if (map && typeof map.getPNForLID === 'function') { const r = await map.getPNForLID(participant); if (r) pnJid = String(r); }
    } catch (e) {}
  }
  if (!pnJid && /@lid$/i.test(participant)) { const d = LIDS[digitsOf(participant)]; if (d) pnJid = d + '@s.whatsapp.net'; }
  const pnDigits = pnJid ? String(pnJid).split('@')[0].split(':')[0] : '';
  const phone = pnDigits ? normalizePhone('+' + pnDigits) : (/@lid$/i.test(participant) ? '' : normalizePhone('+' + rawId));
  if (pnDigits && m.pushName) NAMES.set(pnDigits, m.pushName);
  const sender = m.pushName || 'Member';
  const body = (textOf(m) || '').trim();
  let media = null;
  const img = imageOf(m);
  if (img) {
    try {
      const buf = await downloadMediaMessage(m, 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage });
      // a big flyer (a 5 MB poster) used to be dropped whole, message and all (Miriam, 6 Oct 2026: the Shukaroo
      // flyer never arrived): it is shrunk to fit the site's 3 MB limit instead
      let out = buf;
      if (buf && buf.length >= 2_900_000) { try { const { Jimp } = require('jimp'); const im = await Jimp.read(buf); const w = Math.min(im.width, 1600); im.resize({ w }); out = await im.getBuffer('image/jpeg', { quality: 78 }); if (out.length >= 2_900_000) { im.resize({ w: 1100 }); out = await im.getBuffer('image/jpeg', { quality: 70 }); } log('   📷 big picture shrunk: ' + Math.round(buf.length / 1e6) + ' MB → ' + Math.round(out.length / 1e5) / 10 + ' MB'); } catch (e) { log('   📷 could not shrink a big picture: ' + (e && e.message)); out = null; } }
      if (out && out.length < 2_900_000) media = { base64: out.toString('base64'), mime: out === buf ? (img.mimetype || 'image/jpeg') : 'image/jpeg' };
      else if (buf) log('   📷 picture too big to keep (' + Math.round(buf.length / 1e6) + ' MB)');
    } catch (e) {}
  }
  // a flyer sent as a PDF: its words count like the words on a picture (Miriam, 5 Oct 2026)
  let docText = '';
  const doc = docOf(m);
  if (doc && (/pdf/i.test(doc.mimetype || '') || /\.pdf$/i.test(doc.fileName || ''))) {
    try {
      const buf = await downloadMediaMessage(m, 'buffer', {}, { logger: pino({ level: 'silent' }), reuploadRequest: sock.updateMediaMessage });
      if (buf && buf.length < 8_000_000) docText = await pdfText(buf);
    } catch (e) { log('   PDF skipped: ' + (e && e.message)); }
  }
  const ts = Number(m.messageTimestamp || 0) * 1000;
  if (rawId && m.pushName) { NAMES.set(rawId, m.pushName); }
  const ctx = ctxOf(m) || {};
  const quotedId = ctx.stanzaId || '';
  const quotedBy = String(ctx.participant || '');   // who wrote the message being replied to
  // the words of the message being replied to (WhatsApp carries them inside the reply), so an
  // answer still says what it answers even when the question itself never reached us (Miriam, 6 Oct 2026)
  let quotedText = '';
  try { const q = ctx.quotedMessage || {}; const qi = q.ephemeralMessage?.message || q.viewOnceMessage?.message || q;
    quotedText = String(qi.conversation || qi.extendedTextMessage?.text || qi.imageMessage?.caption || qi.videoMessage?.caption || qi.documentMessage?.caption || '').replace(/\s+/g, ' ').trim().slice(0, 300); } catch (e) {}
  const mentions = (ctx.mentionedJid || []).map(j => String(j).split('@')[0].split(':')[0]).filter(Boolean);
  const cards = cardsOf(m);
  const link = linkOf(m);
  // A contact card or a link with no words is still a real answer.
  let kind = classify(body + (docText && !body ? ' ' + docText.slice(0, 300) : ''), !!media || !!docText);
  // a group's own etiquette reminder ("please say if you can't make it", "no ads") is never a post (Miriam, 24 Sep 2026)
  if (GROUP_NOTICE_RE.test(body)) kind = 'chatter';
  // a group invite is never a post, however it is dressed up ("looking for a remote job click the link below",
  // "the chat is full, here is the new one") — Miriam, 13 Oct 2026, again
  const inviteWords = body.replace(/https?:\/\/\S+/g, ' ').replace(/whatsapp group invite|group invite|join (?:the |our |this )?(?:group|chat)|invite link|click (?:on )?(?:the |this )?link|the link below|link below|here is the new one|chat is full|new (?:chat|group)|link to (?:the )?chat|see link|press (?:the )?link|tap (?:the )?link/gi, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter((w) => w && !/^(?:the|a|an|to|for|of|in|on|and|or|is|are|be|this|that|here|there|new|our|your|you|we|us|all|everyone|please|pls|now|also|just|get|more|info|looking|job|jobs|remote|chat|group|link|below|above|click|join|welcome|share|forward)$/i.test(w));
  const inviteOnly = /chat\.whatsapp\.com\//i.test(body) && inviteWords.length < 8 && !normalizePhone(body) && !/\d{3,}\s*(?:nis|₪|\$|shekel)|\$\s*\d/i.test(body);
  // a personal message with a video link ("this came up on my feed… hatzlocha raba tomorrow in court") is
  // chatter, not an answer (Miriam, 13 Oct 2026: it became a public post)
  const personalNote = PERSONAL_RE.test(body) && (!link || VIDEO_LINK_RE.test(link) || VIDEO_LINK_RE.test(body)) && !cards.length;
  if ((cards.length || link) && (kind === 'chatter' || kind === 'info') && !inviteOnly && !personalNote) kind = 'answer';
  // "He is part of Meuhedet… here are his locations": words about someone named earlier in the chat are an answer, not a
  // post of their own (Miriam, 9 Nov 2026: "it's missing the name of the dr")
  if ((kind === 'info' || kind === 'chatter') && /^(?:he|she|they|his|her|their|here (?:are|is) (?:his|her|their))\b/i.test(body.trim()) && (quotedId || body.length > 40) && !cards.length) kind = 'answer';
  if (personalNote && (kind === 'answer' || kind === 'info')) kind = 'chatter';
  // in a rental group, a housing message is a Rental even without "for rent"
  if (kind !== 'rental' && kind !== 'chatter' && kind !== 'question' && isRentalChat(chatName) && RENT_STRONG.test(body) && body.length > 25 && !GIVE_APPEAL_RE.test(body) && !JOB_POST_RE.test(body) && !homeService(body) && !getaway(body)) kind = 'rental';
  // a home offered or looked for is a Rental in ANY group — "studios to rent in Rechavia?",
  // "vacation rental on Paran after Sukkos" — so it goes public with the rentals (Miriam, 25 Sep 2026)
  if (kind !== 'rental' && kind !== 'chatter' && HOUSING_RE.test(body) && RENT_WORD_RE.test(body) && body.length > 20 && !GROUP_NOTICE_RE.test(body) && !GIVE_APPEAL_RE.test(body) && !JOB_POST_RE.test(body) && !isJobChat(chatName) && !homeService(body) && !getaway(body)) kind = 'rental';
  if (kind === 'rental' && isRaffle(body)) kind = 'info';
  if (kind === 'rental' && showNotHome(body)) kind = 'info';
  return { id: key.id || String(Date.now()+Math.random()), ts, chat: chatName, sender, phone, body, media, docText, kind,
           quotedId, quotedText, quotedBy, mentions, cards, link,
           // where a private "your post is up" note can be sent (real number first, privacy id as fallback)
           jid: pnJid || participant, fromMe: !!key.fromMe,
           forwarded: !!(ctx && (ctx.isForwarded || Number(ctx.forwardingScore) > 0)) };
}


// ── Threads ─────────────────────────────────────────────────────────────────
// Every WhatsApp message we turn into (or fold into) a post is remembered by
// its message id, so a reply that quotes it -- an hour or a day later -- lands
// as a comment on that post instead of becoming a choppy post of its own.
const THREADS_FILE = path.join(__dirname, 'threads.json');
let THREADS = new Map();   // messageId → { post, dedupeKey, ts }
try { THREADS = new Map(JSON.parse(fs.readFileSync(THREADS_FILE, 'utf8'))); } catch (e) {}
const saveThreads = () => { try { fs.writeFileSync(THREADS_FILE, JSON.stringify([...THREADS].slice(-20000))); } catch (e) {} };
function rememberThread(msgIds, post) {
  for (const id of msgIds) if (id) THREADS.set(id, { post: post.id, dedupeKey: post.dedupeKey, ts: Date.now() });
  saveThreads();
}
// The last open question per chat: an answer that quotes nothing but arrives
// within a few hours still belongs to it.
const LAST_Q = new Map();   // chatName → { id, post, ts }
const ANSWER_WINDOW_MS = 3 * 3600 * 1000;
// Every message seen lately, by id, so a reply can be followed back up its chain of quotes to the question it answers —
// "He is part of Meuhedet, here are his locations" quoted "Which hospital?", which quoted "try Dr. Joava", which answered
// "Recommendation for an orthopedic surgeon…" (Miriam, 9 Nov 2026: "all these posts need to be clear").
const MSGS_FILE = path.join(__dirname, 'seen-msgs.json');
let MSGS = new Map();   // messageId → { chat, sender, body, ts, quotedId, quotedText, kind }
try { MSGS = new Map(JSON.parse(fs.readFileSync(MSGS_FILE, 'utf8'))); } catch (e) {}
function noteMsg(m) {
  if (!m || !m.id) return;
  MSGS.set(m.id, { chat: m.chat, sender: m.sender, body: String(m.body || '').slice(0, 600), ts: m.ts, quotedId: m.quotedId || '', quotedText: m.quotedText || '', kind: m.kind });
}
function saveMsgs() {
  try {
    const cutoff = Date.now() - 48 * 3600 * 1000;
    MSGS = new Map([...MSGS].filter(([, v]) => v && v.ts > cutoff).slice(-4000));
    fs.writeFileSync(MSGS_FILE, JSON.stringify([...MSGS]));
  } catch (e) {}
}
// the messages this one replies to, nearest first (the quoted one, what that quoted, …), up to six steps; a message
// whose quote we never saw still gives the quoted words WhatsApp carried; an answer that quotes nothing follows the
// chat's last open question
const ASKED_RE = /\?|\b(?:anyone|anybody|someone|somebody|seeking|looking for|searching for|in search of|recommend\w*|where can|where do|who has|who knows|who can|know of|does any|do any|is there|are there|need(?:ed|s|ing)?\b|iso\b|wanted|number for|contact for|phone for|suggestions?|ideas? for|advice|help (?:me|with|finding))\b|מחפש|מחפשת|מישהו|מישהי|המלצ|צריכ|איפה|יש למישה/i;
// a quoted message really asks something only when it reads as a request: an advert with a catchy "Is it cold outside?" or "everything
// a family needs" is not a question (Miriam, 11 Dec 2026: a grocery advert went on top of a road-works notice as "Someone asked")
const ASK_STRONG_RE = /\b(?:anyone|anybody|someone|somebody|does any|do any|who has|who knows|who can|where can|where do|know of|recommend\w*|looking for|seeking|searching for|in search of|iso|suggestions?|advice|help (?:me|with|finding))\b|מחפש|מחפשת|מישהו|מישהי|המלצ|יש למישה|איפה/i;
function reallyAsked(t) {
  const s = stripEmoji(String(t || '')).replace(/https?:\/\/\S+/g, ' ').trim();
  if (!s || !ASKED_RE.test(s)) return false;
  // a business's own pitch ("Looking for a reliable painter? Signature Finish is here to help!") is an advert, not a question
  if ((s.length > 200 && homeService(s)) || /\b(?:we offer|call us|contact us|message us|dm us|book (?:now|today)|free (?:estimates?|quotes?)|is here to help|we(?:'|’)?re here)\b/i.test(s)) return false;
  if (ASK_STRONG_RE.test(s)) return true;
  return s.length <= 220 && ((s.length <= 160 && /\?\s*$/.test(s)) || !AD_RE.test(s));   // a short plain question ("Is it open today?"), never a long advert
}
function chainOf(m) {
  const out = []; const seenIds = new Set([m.id]);
  let id = m.quotedId, text = m.quotedText;
  if (!id && m.kind === 'answer') { const lq = LAST_Q.get(m.chat); if (lq && m.ts - lq.ts < ANSWER_WINDOW_MS) id = lq.id; }
  for (let hop = 0; hop < 6 && id && !seenIds.has(id); hop++) {
    seenIds.add(id);
    const a = MSGS.get(id);
    if (!a) { if (text) out.push({ id, body: text, sender: '' }); break; }
    out.push({ id, body: a.body, sender: a.sender, ts: a.ts, kind: a.kind });
    id = a.quotedId; text = a.quotedText;
  }
  return out;
}
// a person named in the exchange ("Dr. Joava", "Rabbi Cohen") — the title must carry it
function nameIn(texts) {
  for (const t of texts) {
    const m = String(t || '').match(/\b((?:Dr|Doctor|Prof|Professor|Rabbi|Rav|Rebbetzin|Rabbanit|Mrs|Mr|Ms|Nurse)\.?\s*[A-Z][\w'’-]{1,}(?:\s+[A-Z][\w'’-]{1,})?)/);
    if (m) return m[1].replace(/^(Dr|Prof|Mrs|Mr|Ms)\.?\s*/, '$1. ').replace(/\s+/g, ' ').trim();
  }
  return '';
}

// How a reply reads as a comment: its words, then any contact card, link or
// @mention spelled out with a name and number.
function nameFor(digits) { return NAMES.get(digits) || ''; }
function commentTextOf(m) {
  const parts = [];
  let text = stripEmoji(m.body || '').trim();
  // "@~Sara" / "@972…" → the person, spelled out below with a number
  if ((m.mentions || []).length) {
    text = text.replace(/@~?[\w.\-]+/g, (all) => {
      const d = all.replace(/\D/g, '');
      const nm = d ? nameFor(d) : '';
      return nm ? nm : '';
    }).replace(/\s{2,}/g, ' ').trim();
  }
  if (m.link && text && text.replace(m.link.url, '').trim().length < 3) text = '';
  if (text) parts.push(text);
  for (const c of (m.cards || [])) {
    const line = [c.name, c.phones.join(', ')].filter(Boolean).join(' — ');
    if (line) parts.push(line);
  }
  if (m.link) parts.push([m.link.title, m.link.url].filter(Boolean).join(' — '));
  for (const d of (m.mentions || [])) {
    const nm = nameFor(d); const ph = /^\d{9,13}$/.test(d) ? normalizePhone('+' + d) : '';
    if (nm || ph) {
      const line = [nm || 'Contact', ph].filter(Boolean).join(' — ');
      if (!parts.some(p => p.includes(line))) parts.push(line);
    }
  }
  return parts.join('\n').trim();
}
function phonesOfMsg(m) {
  const out = new Set(phonesInText(m.body || ''));
  for (const c of (m.cards || [])) c.phones.forEach(p => out.add(p));
  for (const d of (m.mentions || [])) { const p = /^\d{9,13}$/.test(d) ? normalizePhone('+' + d) : ''; if (p) out.add(p); }
  return [...out];
}

// A question, as a title: the topic, not the whole sentence.
function questionTitle(text) {
  let t = stripEmoji(String(text || '')).replace(/\s+/g, ' ').trim();
  t = t.replace(/^(?:hi|hello|hey|good (?:morning|evening|afternoon))[,!. ]*/i, '');
  t = t.replace(/^(?:or|and|also|so|ok|okay)[,\s]+/i, '');
  t = t.replace(/\?.*$/, '').replace(/[.!]+$/, '').trim();
  const FILL = '(?:(?:a|an|the|of|any|some|good|great|reliable|nice|decent|number|numbers|contact|contacts|info|details|name|names|leads?|recs?|recommendations?)\\s+(?:for\\s+|of\\s+)?)*';
  const seek = new RegExp('^(?:does |do )?(?:anyone|anybody|someone|any1|ne1|any one)\\s+(?:here\\s+)?(?:have|has|hv|got|know(?:s)?(?: of)?|recommend(?:s)?|use(?:s|d)?)\\s+' + FILL, 'i');
  const seek2 = /^(?:any (?:leads?|recs?|recommendations?|suggestions?|ideas?|info)\s+(?:for|on|of|about)\s+|looking for\s+(?:a |an |the |some )?|(?:i |we )?need\s+(?:a |an |the |some )?(?:recommendation for |rec for |good )?|who (?:has|knows|does|is doing|is giving|gives|makes|sells|can recommend)\s+(?:a |an |the )?|where can (?:i|we|one) (?:find|get|buy)\s+(?:a |an |the |some )?|is there (?:a |an |any |anyone who )?|can (?:anyone|someone) recommend\s+(?:a |an |the )?|(?:any|anyone) recs? for\s+)/i;
  let core = t, seeking = false;
  if (seek.test(t)) { core = t.replace(seek, ''); seeking = true; }
  else if (seek2.test(t)) { core = t.replace(seek2, ''); seeking = true; }
  else if (/^(?:does |do )?(?:anyone|anybody|someone)\s+/i.test(t)) { core = t.replace(/^(?:does |do )?(?:anyone|anybody|someone)\s+/i, ''); }
  core = core.replace(/\s+(?:that|who|which)\s+(?:talks?|speaks?|is|are|can|does|do|will|would|has|have)\b.*$/i, '')
             .replace(/\s+(?:please|pls|plz|tia|thanks|thank you|urgent(?:ly)?)\b.*$/i, '')
             .replace(/\s+(?:to recommend|recommendation)$/i, '')
             .trim();
  const words = core.split(' ').filter(Boolean);
  if (words.length > 9) core = words.slice(0, 9).join(' ');
  if (!core) return '';
  const acronym = /^[A-Z]{2,}/.test(core);       // "IV hydration" stays "IV"
  core = core.charAt(0).toUpperCase() + core.slice(1);
  if (!seeking) return core;
  return 'Seeking ' + (acronym ? core : core.charAt(0).toLowerCase() + core.slice(1));
}

// Who a reply belongs to: the post of the message it quotes, or of the last
// open question in that chat if it looks like an answer.
const FOLLOWUP_MS = 15 * 60 * 1000;
const LAST_ACT = new Map();   // chatName → { ts, post, cluster, people:Set }
function noteActivity(chat, m, ref) {
  const cur = LAST_ACT.get(chat) || { people: new Set() };
  cur.ts = m.ts; if (ref.cluster) { cur.cluster = ref.cluster; cur.post = null; } else { cur.post = ref.sent; cur.cluster = null; }
  cur.people.add(m.sender); LAST_ACT.set(chat, cur);
}
function resolveParent(m, batchIndex) {
  const viaBatch = (id) => {
    const e = batchIndex.get(id);
    if (!e) return null;
    return e.kind === 'sent' ? { sent: e.target } : { cluster: e };
  };
  if (m.quotedId) {
    const b = viaBatch(m.quotedId); if (b) return b;
    const t = THREADS.get(m.quotedId);
    if (t) return { sent: t };
    // further up the chain of quotes: a reply to a reply to a question still belongs to the question's thread
    for (const a of chainOf(m).slice(1)) { const b2 = viaBatch(a.id); if (b2) return b2; const t2 = THREADS.get(a.id); if (t2) return { sent: t2 }; }
  }
  const isAnswerish = m.kind === 'answer' || (m.cards && m.cards.length) || m.link;
  if (isAnswerish) {
    const lq = LAST_Q.get(m.chat);
    if (lq && m.ts - lq.ts < ANSWER_WINDOW_MS) {
      const b = viaBatch(lq.id); if (b) return b;
      if (lq.post) return { sent: lq.post };
    }
  }
  // A short follow-up right after a thread was active -- "Where is she
  // located?" / "Mem gimmel" -- belongs to that thread when it's a question
  // or comes from someone already in the conversation.
  const la = LAST_ACT.get(m.chat);
  if (la && m.ts - la.ts < FOLLOWUP_MS && m.kind !== 'question' && m.kind !== 'rental' && m.kind !== 'ad') {
    const short = stripEmoji(m.body || '').length <= 80;
    const asks = /\?/.test(m.body || '');
    if ((asks || la.people.has(m.sender)) && short && !m.media) {
      if (la.cluster) return { cluster: la.cluster };
      if (la.post) return { sent: la.post };
    }
  }
  return null;
}

// A photo sent on its own, right before or right after a person's own text
// (the rental, then the picture of it as a second message), belongs to that
// text: the photo joins the post instead of becoming a post of its own that is
// nothing but the words read off the picture -- which left the real post with
// no picture at all (Miriam, 18 Sep 2026: "ensure a pic is never missed").
const PAIR_MS = 4 * 60 * 1000;
const bareOf = (m) => !!(m && m.media) && stripEmoji(m.body || '').trim().length < 4;
function pairPhotos(msgs) {
  const out = [];
  const held = new Map();   // text message id -> photos sent just BEFORE it, waiting to follow it
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m._attachTo) continue;                                    // already placed
    if (bareOf(m)) {
      // a text of hers just before this photo? the photo follows it
      for (let j = out.length - 1; j >= 0 && j >= out.length - 4; j--) {
        const t = out[j];
        if (t.sender !== m.sender) break;
        if (!bareOf(t) && (t.body || '').trim() && m.ts - t.ts < PAIR_MS) { m._attachTo = t.id; break; }
      }
      if (m._attachTo) { out.push(m); continue; }
      // a text of hers just after? hold the photo and let it follow that text
      for (let j = i + 1; j < msgs.length && j <= i + 3; j++) {
        const t = msgs[j];
        if (t.sender !== m.sender) break;
        if (!bareOf(t) && (t.body || '').trim() && t.ts - m.ts < PAIR_MS) { m._attachTo = t.id; (held.get(t.id) || held.set(t.id, []).get(t.id)).push(m); break; }
      }
      if (!m._attachTo) out.push(m);
      continue;
    }
    out.push(m);
    for (const p of (held.get(m.id) || [])) out.push(p);
  }
  return out;
}

// Group a flush window into posts and comments.
//  {kind:'combined', q, answers[]}  a question with its replies
//  {kind:'single', msgs:[m]}         a rental, an ad, a recommendation on its own
//  {kind:'comment', target, msg}     a reply to a post we already sent
function clusterThreads(msgs) {
  const out = [];
  const batchIndex = new Map();   // messageId → cluster in this batch
  for (const m of msgs) noteMsg(m);
  saveMsgs();
  for (const m of pairPhotos(msgs)) {
    // a bare photo that belongs to a text in this batch rides along with it
    if (m._attachTo) {
      const c = batchIndex.get(m._attachTo);
      if (c && c.kind !== 'sent') {
        if (c.kind === 'combined') c.answers.push(m); else c.msgs.push(m);
        batchIndex.set(m.id, c);
        continue;
      }
      // its text went to a post we already sent, or was dropped: carry on as usual
    }
    const hasStuff = (m.cards && m.cards.length) || m.link || m.media || m.docText;
    const parent = resolveParent(m, batchIndex);
    if (m.kind === 'chatter' && !hasStuff && !parent) continue;
    if (m.kind === 'chatter' && GROUP_NOTICE_RE.test(m.body || '')) continue;
    if (parent && parent.cluster) {
      const c = parent.cluster;
      if (c.kind === 'combined') c.answers.push(m); else { c.kind = 'combined'; c.q = c.msgs[0]; c.answers = [m]; }
      batchIndex.set(m.id, c);
      noteActivity(m.chat, m, { cluster: c });
      continue;
    }
    if (parent && parent.sent) {
      if (m.kind === 'chatter' && !hasStuff && stripEmoji(m.body || '').length < 4) continue;
      out.push({ kind: 'comment', target: parent.sent, msg: m });
      batchIndex.set(m.id, { kind: 'sent', target: parent.sent });   // so a reply to THIS reply follows too
      noteActivity(m.chat, m, { sent: parent.sent });
      continue;
    }
    if (m.kind === 'rental' || m.kind === 'ad') { const c = { kind: 'single', msgs: [m] }; out.push(c); batchIndex.set(m.id, c); continue; }
    if (m.kind === 'question') {
      const c = { kind: 'combined', q: m, answers: [] };
      out.push(c); batchIndex.set(m.id, c);
      LAST_Q.set(m.chat, { id: m.id, ts: m.ts, post: null });
      LAST_ACT.set(m.chat, { ts: m.ts, cluster: c, post: null, people: new Set([m.sender]) });
      continue;
    }
    if (m.kind === 'chatter') continue;
    // a reply whose question is not in this chat's last hours: the same question may be on the site already
    // (asked in another group, or earlier) — then the reply is a comment there, never a post of its own
    // (14 Oct 2026: "The store next to Bandana has mainly cotton clothing" went up as a Company page)
    if (isAnswerish(m) && !m.media) { const q = siteQuestionFor(m); if (q) { out.push({ kind: 'comment', target: { post: q.id }, msg: m }); batchIndex.set(m.id, { kind: 'sent', target: { post: q.id } }); noteActivity(m.chat, m, { sent: { post: q.id } }); log('   ↳ answers "' + String(q.title || '').slice(0, 50) + '" on the site'); continue; } }
    const c = { kind: 'single', msgs: [m] }; out.push(c); batchIndex.set(m.id, c);
  }
  return out;
}
const isAnswerish = (m) => m.kind === 'answer' || (m.kind === 'info' && stripEmoji(m.body || '').length < 240 && !/\?/.test(m.body || ''));
const STOP_Q = new Set(['about','after','again','also','anyone','anybody','around','because','before','best','could','does','every','found','from','good','great','have','here','jerusalem','just','know','knows','looking','maybe','more','much','near','need','nice','only','other','place','please','really','recommend','recommendation','recommendations','seeking','should','some','someone','something','store','stores','thank','thanks','that','their','there','these','they','thing','things','this','very','want','what','when','where','which','while','with','would','your']);
const qWords = (t) => new Set(String(t || '').toLowerCase().replace(/[^a-z\u05d0-\u05ea\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 5 && !STOP_Q.has(w)));
// the site's open questions of the last two days (any group) that share a telling word with this reply
function siteQuestionFor(m) {
  const words = qWords(m.body); if (!words.size) return null;
  const since = Date.now() - 48 * 3600 * 1000;
  let best = null, bestN = 0;
  for (const u of Object.values(global._updItems || {})) {
    if (!u || u.source !== 'whatsapp' || (u.created || 0) < since || !(u.types || []).some((t) => /items\s*\/\s*questions/i.test(String(t)))) continue;
    if (!/\?/.test(String(u.memo || '')) && !/^seeking\b/i.test(String(u.title || ''))) continue;
    const qw = qWords(String(u.title || '') + ' ' + String(u.memo || '').slice(0, 400));
    let n = 0; for (const w of words) if (qw.has(w)) n++;
    if (n > bestN) { bestN = n; best = u; }
  }
  return bestN >= 1 ? best : null;
}

// A comment on a post the site already has.
async function sendComment(target, m) {
  const content = m._content || commentTextOf(m);
  if (!content) return false;
  const post = typeof target === 'string' ? { post: target } : target;
  try {
    await heldFirst(post.post); await heldFirst(post.dedupeKey);
    const r = await fetch(INGEST_URL + '?file=updates', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY },
      body: JSON.stringify({ file: 'updates', action: 'comment', group: m.chat || '',
        target: { id: post.post, dedupeKey: post.dedupeKey || '' },
        comment: { author: m.sender || 'Member', content: content.slice(0, 2000), timestamp: m.ts || Date.now() } }),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.ok && /comments are off/i.test(String(j.skipped || ''))) return 'off';   // the site keeps no WhatsApp replies: the caller decides what else to do with it
    if (r.ok && j.ok) { log('   ↳ comment added to "' + (j.title || post.post) + '": ' + content.slice(0, 50).replace(/\n/g, ' ')); THREADS.set(m.id, { post: post.post, dedupeKey: post.dedupeKey, ts: Date.now() }); saveThreads(); return true; }
    log('   ↳ comment not added (' + r.status + ' ' + (j.error || '') + ')');
    return false;
  } catch (e) { log('   ↳ comment failed: ' + (e && e.message)); return false; }
}

// ── Is this message actually a job? ─────────────────────────────────────────
const JOB_RE = /\b(hiring|jobs?|position|opening|vacanc\w*|employ\w*|salary|per hour|an hour|hourly|nis|shekel|shifts?|part[- ]?time|full[- ]?time|remote|work from home|resume|cv|apply|wanted|needed|seeking|looking to hire|looking for (?:a |an |some(?:one|body) |girls? |woman |lady |help|cleaner|babysit|tutor|teacher|driver|secretary|assistant|nanny|worker|staff|counsel)|available (?:to|for) (?:work|babysit|help|clean|tutor)|(?:i'?m|we'?re|we are) available)\b|₪/i;
const NOT_JOB_RE = /\b(this (?:chat|group)|the (?:chat|group)|admins?|rules|clog|will be (?:deleted|removed)|please (?:do not|don'?t)|reminder|welcome to|group description|shop our|% off|discount|sale\b|our (?:store|shop|website|collection)|order now|free delivery|delivery available|in stock|new arrivals|gift|shoes|dresses|boutique|honey dish|simanim)\b/i;
// A tzedaka appeal, a fundraiser, a medical campaign: never a job, whatever
// group it arrived in (Miriam, 11 Sep 2026)
const APPEAL_RE = /\b(appeal|tzedak\w*|tzedok\w*|charity|charidy|gofundme|rayze|jgive|donat(?:e|ion|ions) (?:to|for|now|here|today|generously)|please (?:donate|give|help)|help (?:us|her|him|them|the \w+ family) (?:pay|cover|afford|continue|raise)|chesed fund|hachnosas kallah|hachnasat kallah|medical (?:bills|treatments?|expenses)|cancer|chemo|dialysis|in the (?:zechus|merit) of|refuah shl\w+|yeshuah|tehillim|mi shebeirach|a devoted (?:mother|father|wife|husband)|mother of \d+|father of \d+|widow|orphans?|yesomim|almanah)\b/i;
function isAppeal(text) { return APPEAL_RE.test(String(text || '')); }
// a lottery, raffle or prize draw is a fundraiser, never a rental, whatever home it offers as the
// prize ("3 days left to join the huge United Hatzalah lottery" was filed as a ₪120,000 rental; Miriam, 7 Oct 2026)
const RAFFLE_RE = /\b(lottery|lotteries|raffle|raffles|prize draw|the draw will|grand prize|winner will|chinese auction|silent auction)\b|הגרלה|הגרלת|פרס ראשון/i;
function isRaffle(text) { const t = String(text || ''); return RAFFLE_RE.test(t) && !/\bfor rent\b|\bto let\b|\bsublet\b|להשכרה/i.test(t); }
function looksLikeJob(text) {
  const t = String(text || '');
  return JOB_RE.test(t) && !NOT_JOB_RE.test(t) && !isAppeal(t);
}

// ── Babysitting: one running thread instead of a post per message ───────────
// Every "seeking a babysitter" and every "I'm available" from any group lands
// as a comment on the same thread, in the sender's name, with her number.
const BABYSIT_ID = 'wa_BABYSIT';
const BABYSIT_RE = /babysit|baby-?sitt?|mother'?s?\s*helper|\bnanny\b|au\s*pair|\bmetapelet\b|מטפלת|בייביסיטר|(?:watch|mind|sit with|hang(?: out)? with|play with|walk|entertain)\s+(?:my|the|our|a)\s+(?:kids?|baby|children|girls?|boys?|toddler|little|\d+\s*(?:kids|children|year))|gan\s*pick\s*-?up|pick(?:ing)?\s*up\s+(?:my|the|our)\s+(?:kids?|children|daughter|son|baby)|(?:sleeping|napping)\s+(?:baby|kids|children)|\bhelp(?:ing)? with (?:our|my|the) (?:daughter|son|baby|kids?|children|toddler|little ones?|girls?|boys?)\b|\b(?:play|playing|spend(?:ing)? time) with (?:her|him|them|our|my|the) (?:\d+[- ]?(?:month|year)[- ]old|daughter|son|baby|kids?|children|toddler|little ones?)?|\b(?:look(?:ing)? after|mind(?:ing)?|watch(?:ing)?) (?:our|my|the) (?:daughter|son|baby|kids?|children|toddler|little ones?|girls?|boys?)\b|\bsomeone to come to our home\b.{0,80}\b(?:daughter|son|baby|kids?|children|toddler)\b/i;
// "Take my toddler" and a baby's age by themselves are not babysitting (Miriam, 27 Nov 2026: "This isn't a babysitting question" —
// a mother asking for a dermatologist "I can take my toddler to" sat on the thread, and so did "any afternoon gan for a 15 month
// old?"). Taking a child somewhere counts only when it is to or from gan or school; an age counts only when the message is not
// about a doctor, a gan or a baby's things.
const BABY_AGE_RE = /\b\d+[- ]?month[- ]old\b/i;
const NOT_BABYSIT_RE = /\b(?:dermatolog\w*|p(?:a)?ediatric\w*|doctors?|dr\.?|dentists?|orthodont\w*|rash|fever|infection|medicine|antibiotics?|vaccin\w*|allerg\w*|specialist|therap\w+|kup(?:at|ah|ot)|meuchedet|maccabi|clalit|leumit|tipat chalav|urgent care|terem|appointment|ultrasound|x-?ray|blood tests?)\b|\b(?:gan|ganim|playgroup|daycare|maon|cheder)\b|\b(?:stroller|car ?seat|crib|high ?chair|bassinet|diapers?|formula|carrier|clothes|toys?)\b|\bfor sale\b|\bselling\b|\bgiving away\b/i;
// in a jobs chat "available" is a sitter offering herself, unless the message is someone asking or hiring
const JOB_ASK_RE = /^\s*(?:hi[!,. ]*)?(?:anyone|any one|looking for|need(?:ed)?|seeking|is there|who can)\b|\b(?:needed|hiring|we are seeking|salesperson|position|salary)\b/i;
// the phrasings the first pattern missed (14 Oct 2026: "watch my eleven month old", "watch a few kids", "pick up a 2 yo from gan")
const BS_NUMW = '(?:\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|a few|some|several|couple of)';
const BABYSIT_RE2 = new RegExp('\\b(?:watch|take care of|look(?:ing)? after|mind|sit with|care for|be with|stay with|entertain|supervise)\\s+(?:my|the|our|a|an|' + BS_NUMW + ')\\s+(?:\\w+\\s+){0,2}(?:kids?|baby|babies|children|girls?|boys?|toddlers?|infant|newborn|little ones?|twins|yo\\b|y\\.o\\.|month[- ]olds?|year[- ]olds?)|\\b(?:pick(?:ing)?\\s*up|collect(?:ing)?)\\s+(?:my|the|our|a|an|' + BS_NUMW + ')\\s+(?:\\w+\\s+){0,2}(?:kids?|child|children|daughter|son|baby|toddler|yo\\b|year[- ]old)\\b|\\b(?:take|bring)\\s+(?:my|the|our|a|an|' + BS_NUMW + ')\\s+(?:\\w+\\s+){0,2}(?:kids?|child|children|daughter|son|baby|toddler|yo\\b|year[- ]old)\\b.{0,40}\\b(?:to|from)\\s+(?:gan|school|playgroup|daycare|cheder|chug|the park)\\b|\\bfrom (?:gan|school|playgroup|daycare|the babysitter)\\b.*\\b(?:kids?|child|children|daughter|son|baby|toddler|yo\\b|year[- ]old)|\\b(?:kids?|child|children|daughter|son|baby|toddler|yo\\b|year[- ]old)\\b.*\\bfrom (?:gan|school|playgroup|daycare)\\b|\\bchildcare\\b|\\bchild ?minder\\b|\\bbedtime (?:help|routine)\\b', 'i');
const SELFAD_RE = /\b(?:i'?m|i am|we are|we'?re)\s+(?:currently\s+|also\s+)?available\b|\bavailable\s+(?:today|tonight|tomorrow|this|to|for)\b|\blooking for (?:babysitting|cleaning|work|a job|jobs|hours)\b|\bseminary girls?\b.*\b(?:available|looking)\b/i;
// ── Cleaners: the same idea, a second shared thread (Miriam, 8 Sep 2026) ────
const CLEAN_ID = 'wa_CLEANERS';
const CLEAN_RE = /\bclean(?:er|ers|ing)\b|\b(?:available|able|happy|free|looking|love|like) to clean\b|\bto clean (?:homes?|houses?|apartments?|your|for)\b|\bclean(?:ing)? (?:lady|ladies|help|woman|women|girl|person|job|jobs|work)\b|house ?keep(?:er|ers|ing)|\bmaid\b|\bozeret\b|עוזרת(?:\s*בית)?|מנק[הה]|נ?ניקיון|נקיון|house ?help|domestic help|\bhelp (?:with|around) the house\b|\bhousework\b|\bironing\b|\bkitchen help\b|\bfolding laundry\b|\borganiz(?:ing|er)\s+(?:help|my|the|your)\b/i;
const NOT_CLEAN_RE = /dry[- ]?clean|carpet|upholster|window[- ]clean|clean(?:ing)? (?:fee|included|supplies|products?|robot|machine)|\bfor sale\b|\bvacuum\b|\bteeth\b|clean eating|\bclean (?:apartment|apt|flat|room|house|unit|condition)\b|\bgutter|\bduct|\bsofa clean|\bcouch/i;
const THREAD_DEFS = {
  [BABYSIT_ID]: { title: 'Babysitting in Jerusalem — requests & sitters available',
    memo: 'One running thread for every babysitting request and every sitter offering herself, from all the groups. Each comment is one message, newest at the bottom, with the number to contact.' },
  [CLEAN_ID]: { title: 'Cleaners in Jerusalem — requests & cleaners available',
    memo: 'One running thread for everyone looking for cleaning help and every cleaner (or cleaning service) offering, from all the groups. Each comment is one message, newest at the bottom, with the number to contact.' },
};
function isBabysit(text, chatName) {
  const t = String(text || '');
  if (BABYSIT_RE.test(t)) return true;
  if (BABY_AGE_RE.test(t) && !NOT_BABYSIT_RE.test(t)) return true;
  // a gan or school hiring staff is a job, not a babysitting request
  // a request for tehillim or tefillos, or news, is never babysitting, whatever child it mentions (Miriam, 13 Nov 2026)
  if (/tehill?im|t[e']?fill?os|tefill?ot|refu[a']?h? shleim|\bhy"?d\b|\bnews\b/i.test(t) && !BABYSIT_RE.test(t)) return false;
  if (BABYSIT_RE2.test(t) && !/\b(?:gan|school|daycare|playgroup|kindergarten|nursery)\b.{0,40}\b(?:is looking for|looking for|seeks?|seeking|hiring|needs?)\s+(?:a |an )?(?:\w+\s+){0,2}(?:staff|assistant|teacher|ganenet|aide|worker|morah)\b/i.test(t)) return true;
  if (isJobChat(chatName) || /babysit|sitter/i.test(String(chatName || ''))) return SELFAD_RE.test(t) && !CLEAN_RE.test(t) && !JOB_ASK_RE.test(t);
  return false;
}
function isCleaner(text, chatName) {
  const t = String(text || '');
  if (isRentalChat(chatName) && !/cleaning lady|ozeret|עוזרת/i.test(t)) return false;
  if (NOT_CLEAN_RE.test(t) && !/cleaning lady|ozeret|עוזרת/i.test(t)) return false;
  if (CLEAN_RE.test(t)) return true;
  if (/clean/i.test(String(chatName || ''))) return SELFAD_RE.test(t);
  return false;
}
// which shared thread a message belongs to, if any
// a girl OFFERING ("I'm available", "my name is …, I have experience", "I'm looking for a babysitting job") against a
// family ASKING ("Looking for a babysitter tonight", "Anyone available to…", "Looking to hire…"): whichever is said first wins
const HELP_OFFER_RE = /^\s*(?:hi|hey|hello|shalom)?[!,.\s]*(?:i'?m|im|i am)\s+[a-z]|^\s*available\b|\bi'?m \w+,? (?:a |an )?(?:[\w-]+,? ){0,3}(?:nanny|babysitter|sitter|cleaner|sem(?:inary)? girl|student)\b|\b(?:my name is|i(?:'?m| am) (?:a |an )?(?:\w+ ){0,2}(?:available|sem(?:inary)? girl|nanny|babysitter|cleaner|experienced|free)|i (?:can|do|have (?:lots of |a lot of |\d+ years? (?:of )?)?experience|love kids)|(?:i'?m |i am |im )(?:looking|available) (?:for|to do) (?:a |some |any )?(?:\w+ ){0,2}(?:jobs?|work|hours|babysitting|cleaning|laundry|ironing|organizing)|(?:if|in case) (?:anyone|someone|you) needs?)\b/i;
const HELP_ASK_RE = /\b(?:looking (?:for|to hire)|anyone|any (?:sem(?:inary)? )?girls?|need(?:ed|s)?|in need of|is there (?:a|any)|who can|someone (?:to|who))\b/i;
function isHelpOffer(text) { const t = String(text || ''); const o = t.search(HELP_OFFER_RE), a = t.search(HELP_ASK_RE); return o >= 0 && (a < 0 || o <= a); }
function threadFor(text, chatName) {
  if (isBabysit(text, chatName)) return BABYSIT_ID;
  if (isCleaner(text, chatName)) return CLEAN_ID;
  return '';
}
async function ensureThread(id) {
  global._threadOk = global._threadOk || {};
  if (global._threadOk[id]) return true;
  const def = THREAD_DEFS[id]; if (!def) return false;
  const item = { id, dedupeKey: id, source: 'whatsapp', group: 'All groups', author: 'Chutznik', title: def.title, memo: def.memo,
    types: ['Jobs'], status: 'public', created: Date.now() - 1000, comments: [] };
  try {
    const r = await fetch(INGEST_URL + '?file=updates', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY }, body: JSON.stringify({ file: 'updates', items: [item] }) });
    if (r.ok) global._threadOk[id] = true;
  } catch (e) {}
  return !!global._threadOk[id];
}
async function ensureBabysitThread() { return ensureThread(BABYSIT_ID); }
function babysitLine(m, chatName) {
  let content = commentTextOf(m) || stripEmoji(m.body || '').trim();
  if (!content) return '';
  const inText = phonesInText(content);
  if (!inText.length) {
    if (m.phone) content += '\n📞 ' + m.phone;
    else content += '\n📞 number not shared';
  }
  return content.slice(0, 2000);
}
async function sendBabysit(cl, chatName, threadId) {
  const tid = threadId || BABYSIT_ID;
  const msgs = cl.kind === 'combined' ? [cl.q, ...cl.answers] : cl.msgs;
  if (!await ensureThread(tid)) return false;
  let sent = 0;
  for (const m of msgs) {
    const key = (tid === CLEAN_ID ? 'cl_' : 'bs_') + contentKey(m.body || '');
    if (SEEN.has(key)) continue;
    const content = babysitLine(m, chatName);
    if (!content || content.length < 4) continue;
    const ok = await sendComment({ post: tid }, Object.assign({}, m, { _content: content }));
    if (ok) { SEEN.add(key); sent++; }
  }
  if (sent) { saveSeen(); log('   ' + (tid === CLEAN_ID ? '🧹' : '👶') + ' ' + sent + (tid === CLEAN_ID ? ' cleaning' : ' babysitting') + ' message(s) added to the shared thread'); }
  return sent > 0;
}

// ── Build the final Chutznik post from a cluster ─────────────────────────────
// One store item, one post. The caption she writes for the picture is the
// description; the first strong line of it becomes the title. Published at
// once, under Items. Hebrew is translated with the original kept underneath.
async function buildAptItem(m, chatName, capFallback) {
  const tag = String(m.id || (Date.now() + '' + Math.random())).replace(/[^a-zA-Z0-9]/g, '').slice(-16);
  const bodyRaw = (String(m.body || '').trim()) || (capFallback || '');
  const attachments = []; let ocr = m.docText || '';
  if (m.media) {
    const url = await uploadImage(m.media.base64, m.media.mime, 'apt' + tag, 0);
    if (url) attachments.push({ url, name: 'photo.jpg' });
    if (!bodyRaw) { const t = await ocrImage(m.media.base64); if (t) ocr = t; }
  }
  const contacts = { phones: [...new Set([...phonesInText(bodyRaw), ...waLinkPhones(bodyRaw)])], emails: emailsInText(bodyRaw), urls: urlsInText(bodyRaw) };
  let body = cleanBody(bodyRaw, contacts) || cleanBody(ocr, contacts);
  let title = smartTitle(body, 'item', chatName);
  if (!title || /^From /.test(title)) title = 'Item';
  const wordless = !String(body || '').trim() || title === 'Item';   // nothing to say what it is: her review, not the public site
  let memo = summarize(body, 700) || title;
  if (langOf(title)) { const en = await toEnglish(title); if (en) title = en.slice(0, 150); }
  memo = await englishMemo(memo);
  return {
    id: 'wa_apt' + tag,
    source: 'aptitem',
    group: chatName,
    title: stripEmoji(title).slice(0, 150),
    memo,
    types: ['Items / Questions'],
    author: chatName,
    contactPhone: contacts.phones[0] || '',
    contactWebsite: contacts.urls[0] || '',
    status: wordless ? 'pending' : 'public',
    attachments,
    created: m.ts || Date.now(),
    dedupeKey: 'wa_apt' + tag,   // one key per photo, so every picture is its own post
  };
}

async function buildPost(cluster, chatName) {
  const msgs = cluster.kind === 'combined' ? [cluster.q, ...cluster.answers] : cluster.msgs;
  const first = msgs[0];
  const tag = first.id.replace(/[^a-zA-Z0-9]/g, '').slice(-16);

  // images: upload + OCR
  const attachments = []; const ocrTexts = []; const ocrByMsg = new Map(); const photoHashes = [];
  let idx = 0;
  for (const m of msgs) {
    if (m.docText && !ocrTexts.includes(m.docText)) { ocrTexts.push(m.docText); ocrByMsg.set(m.id, m.docText); }
    if (!m.media) continue;
    const url = await uploadImage(m.media.base64, m.media.mime, tag, idx++);
    if (url) { attachments.push({ url, name: 'photo' + idx + '.jpg' }); photoHashes.push(photoSha(m.media.base64)); }
    const t = await ocrImage(m.media.base64);
    // two photos of the same flyer read the same: keep the words once
    const tk = t ? t.toLowerCase().replace(/[^a-z0-9\u0590-\u05ff]+/g, '').slice(0, 60) : '';
    if (t && !ocrTexts.some((x) => x.toLowerCase().replace(/[^a-z0-9\u0590-\u05ff]+/g, '').slice(0, 60) === tk)) { ocrTexts.push(t); ocrByMsg.set(m.id, t); }
    if (idx >= 6) break;
  }

  // Contact details are lifted OUT of the text and into their own fields, so
  // the message body reads cleanly and the site can render them properly.
  const rawAll = msgs.map(m => m.body).join('\n') + (ocrTexts.length ? '\n' + ocrTexts.join('\n') : '');
  const contacts = {
    phones: [...new Set([...phonesInText(rawAll), ...waLinkPhones(rawAll), ...msgs.map(m => m.phone).filter(Boolean)])],
    emails: emailsInText(rawAll),
    urls:   urlsInText(rawAll),
  };

  let title, memo;
  const comments = [];
  if (cluster.kind === 'combined') {
    // The question is the post -- short title, the ask itself as the body --
    // and every reply is a comment, in the replier's name, with any contact
    // card, link or @mention written out as a name and number.
    const q = cleanBody(cluster.q.body, contacts);
    title = questionTitle(cluster.q.body) || smartTitle(q, 'question', chatName);
    memo  = summarize(q, 700);
    for (const a of cluster.answers) {
      let content = commentTextOf(a);
      const flyer = ocrByMsg.get(a.id);
      if (flyer) content = (content ? content + '\n' : '') + 'From the flyer: ' + summarize(cleanBody(flyer, contacts), 300);
      if (!content || content.length < 2) continue;
      const last = comments[comments.length - 1];
      if (last && last.author === (a.sender || 'Member') && Math.abs((a.ts || 0) - last.timestamp) < 2 * 60 * 1000) {
        last.content = (last.content + '\n' + content).slice(0, 2000);
        continue;
      }
      comments.push({ author: a.sender || 'Member', content: content.slice(0, 2000), timestamp: a.ts || first.ts });
    }
  } else if (first.cards && first.cards.length && first.kind !== 'rental' && first.kind !== 'ad') {
    // A shared contact with a word of praise: the contact is the post.
    const card = first.cards[0];
    title = card.name || smartTitle(cleanBody(first.body, contacts), first.kind, chatName);
    const praise = stripEmoji(first.body || '').trim();
    const asked = (first.quotedText && reallyAsked(first.quotedText)) ? 'Someone asked: \u201c' + stripEmoji(first.quotedText) + '\u201d' : '';   // only a real question (7 Dec 2026)
    memo = [asked, praise, ...first.cards.map(c => [c.name, c.phones.join(', ')].filter(Boolean).join(' — '))].filter(Boolean).join('\n\n');
    if (asked) title = 'Recommended: ' + smartTitle(cleanBody(first.quotedText, contacts), 'question', chatName).replace(/^(?:anyone|does anyone|do you|who)\s+(?:know|have|has|recommend)s?\s*(?:a |an |of |the )?/i, '').replace(/\?+$/, '').slice(0, 60) + (card.name ? ' \u2014 ' + card.name : '');
  } else if (first.link && first.link.title && !first.kind.match(/rental|ad/)) {
    title = first.link.title.slice(0, 90);
    memo = [stripEmoji(first.body || '').replace(first.link.url, '').trim(), first.link.description, first.link.url].filter(Boolean).join('\n');
  } else {
    let cleaned = cleanBody(first.body, contacts);
    // Rentals get Miriam's structured title; everything else keeps its own words.
    // a photo with no words of its own: the words on the picture are the post
    // (Miriam, 20 Sep 2026: titles must be the actual summary, never "From <group>")
    // "no words of its own" includes a bare wa.me link or a phone number with a
    // flyer: the flyer is the post, the link goes underneath (Miriam, 5 Oct 2026)
    const picWords = ocrTexts.length ? cleanBody(ocrTexts.join(' '), contacts) : '';
    const bodyJunk = !hasTitleWords(cleaned);
    const fromPic = ((!cleaned || bodyJunk) && picWords) ? picWords : '';
    if (bodyJunk && fromPic) { const link = cleaned; cleaned = ''; memo = summarize(fromPic, 900) + (link ? '\n\n' + link : ''); }
    title = first.kind === 'rental'
      ? rentalTitle(first.body + ' ' + (cleaned || fromPic))
      : smartTitle(cleaned || fromPic || first.body, first.kind, chatName);
    if (!(bodyJunk && fromPic)) memo = summarize(cleaned || fromPic, 900);
    // a reply whose question never became a post of its own: the question goes on top, so the
    // answer reads as an answer ("I used him and he's fantastic" alone said nothing)
    // the whole exchange this reply belongs to goes on top — the question at the root, then the steps down to this
    // answer — and the person named along the way goes into the title (Miriam, 9 Nov 2026: "it's missing the name of the dr")
    let chain = cluster.kind !== 'combined' ? chainOf(first) : [];   // her own earlier words too: the name is often there ("try Dr. Joava")
    // (7 Dec 2026, Miriam: "Lashes and Chanukah? Is this bunching all authors things together? No! I just mean same concepts".)
    // A brewery's flyer was sent as a reply to a lash artist's advert; the advert went on top as "Someone asked: …", the post
    // was titled from it, and the two businesses became one post. A message only carries what it replies to when that was a
    // question or a request; a reply to an advert, a notice or a bare link is a post of its own.
    if (chain.length) { const rootTxt = stripEmoji(String((chain[chain.length - 1] || {}).body || '')).replace(/https?:\/\/\S+/g, ' ');
      if (!reallyAsked(rootTxt)) chain = []; }
    if (chain.length && !/^wanted/i.test(title)) {
      const lines = chain.slice().reverse().map(a => stripEmoji(a.body || '').replace(/\s+/g, ' ').trim().slice(0, 240)).filter(Boolean);
      const root = lines[0] || '';
      const name = nameIn(lines.concat([first.body || '']));
      const praise = first.kind === 'answer' || /\b(?:used|recommend|highly|fantastic|amazing|great|best|try|call)\b/i.test(first.body || '');
      const qTitle = root ? (questionTitle(root) || smartTitle(cleanBody(root, contacts), 'question', chatName)).replace(/^(?:anyone|does anyone|do you|who)\s+(?:know|have|has|recommend)s?\s*(?:a |an |of |the )?/i, '').replace(/\?+$/, '').slice(0, 70) : '';
      if (root) memo = 'Someone asked: \u201c' + root + '\u201d' + (lines.length > 1 ? '\n' + lines.slice(1).map(l => '\u2014 \u201c' + l + '\u201d').join('\n') : '') + '\n\n' + memo;
      const hasName = name && new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\.\s/g, '\\.?\\s*'), 'i').test(title);
      if (praise && qTitle) title = 'Recommended: ' + (name && !hasName ? name + ' \u2014 ' : '') + qTitle;
      else if (name && !hasName) title = name + ': ' + title;
    }
  }
  if (ocrTexts.length && cluster.kind !== 'combined' && stripEmoji(first.body || '').trim() && hasTitleWords(cleanBody(first.body, contacts))) {   // words of her own AND a picture: the picture's words follow
    const fromImg = summarize(cleanBody(ocrTexts.join(' '), contacts), 400);
    if (fromImg) memo += '\n\nFrom the attached image: ' + fromImg;
  }
  if (!memo || memo.length < 3) memo = summarize(cleanBody(first.body, contacts), 900) || title;
  // English on the site: a Hebrew message is translated (best effort); the
  // Hebrew original stays underneath so nothing is lost
  memo = await englishMemo(memo);
  if (langOf(title)) { const en = await toEnglish(title); if (en) title = en.slice(0, 150); }
  // a message that was only a flag or a few emoji with a flyer (Miriam, 6 Oct 2026): the words come from the flyer, in English
  if (stripEmoji(title).replace(/[^\p{L}\p{N}]/gu, '').length < 3) {
    const words = stripEmoji(String(memo || '').split('\n').find((l) => stripEmoji(l).replace(/[^\p{L}\p{N}]/gu, '').length >= 3) || '');
    title = words ? smartTitle(words, kind, chatName) : 'Flyer';   // never the chat's name (26 Nov 2026)
    if (stripEmoji(String(memo || '')).replace(/[^\p{L}\p{N}]/gu, '').length < 3) memo = 'See the picture.';
  }

  const allText = msgs.map(m => m.body).join(' ') + ' ' + ocrTexts.join(' ')
    + ' ' + msgs.flatMap(m => (m.cards || []).map(c => c.name)).join(' ')
    + ' ' + msgs.map(m => m.link ? (m.link.title + ' ' + m.link.description) : '').join(' ');
  // numbers from cards and @mentions count as the post's contact too -- and
  // for a question, the answers' numbers come first; the asker's own number
  // is not the recommendation.
  if (cluster.kind === 'combined') {
    const fromAnswers = [];
    for (const a of cluster.answers) for (const p of phonesOfMsg(a)) if (!fromAnswers.includes(p)) fromAnswers.push(p);
    const askerOwn = cluster.q.phone ? [cluster.q.phone] : [];
    contacts.phones = fromAnswers.concat(contacts.phones.filter(p => !fromAnswers.includes(p) && !askerOwn.includes(p)));
    // A question nobody has answered yet: the asker's own WhatsApp number is
    // the way to reply to her, so it goes on the post.
    if (!contacts.phones.length && cluster.q.phone) contacts.phones.push(cluster.q.phone);
  } else {
    for (const m of msgs) for (const p of phonesOfMsg(m)) if (!contacts.phones.includes(p)) contacts.phones.push(p);
    // "pls pm me" / "dm me" / "message me" with no number in the text: the
    // sender's own number is the contact.
    const pm = /\b(?:pm|dm|message|msg|whatsapp|text|contact|call)\s+(?:me|us)\b|\bpm\b|\bp\.m\.?\b|\bprivate(?:ly)?\b|\bpls\s+pm\b/i.test(allText);
    if ((pm || first.kind === 'question') && first.phone && !contacts.phones.includes(first.phone)) contacts.phones.unshift(first.phone);
    // No contact of any kind in the text (no number, no link, no card): the
    // poster's own WhatsApp number is the only way to reach her, so it goes
    // on the post (Miriam, 4 Sep 2026). Cards and links still win when present.
    // ...but not for a reply or a passing tip ("H&M have very nice cotton", "the store next to Bandana"):
    // the writer is answering, not offering, and her private number must not go on a public page
    // (Miriam, 14 Oct 2026: "remove and fix")
    const replyShaped = (first.kind === 'answer' || first.kind === 'info') && stripEmoji(allText).length < 240 && !/\b(?:order|sale|book|appointment|available|avail|delivery|deliver|pm me|dm me|message me|call me|whatsapp me)\b|₪|\bnis\b|\bshekel/i.test(allText);
    if (!contacts.phones.length && !contacts.urls.length && first.phone && !replyShaped) contacts.phones.push(first.phone);
  }
  const kinds = msgs.map(m => m.kind);
  let kind = kinds.includes('rental') ? 'rental' : kinds.includes('ad') ? 'ad' : cluster.kind === 'combined' ? 'question' : 'info';
  // A job chat carries more than jobs: admin notices, shop ads, chatter. Only
  // what reads like a job (offered or sought) goes live as a Job; the rest
  // waits for Miriam like any other group message.
  // a housing request/offer in a rental group (asked as a question, with or
  // without replies) is a Rental too, with the structured rental title
  if (kind !== 'rental' && isRentalChat(chatName) && RENT_STRONG.test(allText) && !GIVE_APPEAL_RE.test(allText) && !JOB_POST_RE.test(allText) && !homeService(allText) && !getaway(allText)) { kind = 'rental'; title = rentalTitle(first.body + ' ' + allText); }
  const jobChat = isJobChat(chatName);
  // a job offered or sought is a Job wherever it was filed: a job group, or words that plainly offer a position (7 Dec 2026)
  if (kind === 'rental' && homeService(allText)) { kind = 'ad'; title = smartTitle(cleanBody(first.body, contacts), 'ad', chatName); }
  if (kind === 'rental' && getaway(allText)) { kind = 'ad'; title = smartTitle(cleanBody(first.body, contacts), 'ad', chatName); }
  if (kind === 'rental' && showNotHome(allText)) { kind = 'info'; title = smartTitle(cleanBody(first.body, contacts), 'info', chatName); }
  if (kind === 'rental' && JOB_POST_RE.test(allText) && (jobChat || !isRentalChat(chatName))) { kind = 'info'; title = smartTitle(cleanBody(first.body, contacts), 'job', chatName); }
  if ((jobChat || JOB_POST_RE.test(allText)) && kind !== 'rental' && looksLikeJob(allText)) kind = 'job';
  if (isRaffle(allText)) kind = 'appeal';
  if (isAppeal(allText) && kind !== 'rental') kind = 'appeal';
  // A rental is a Rental. The generic classifier was tagging plenty of them
  // "Items / Questions", which is why apartments showed up under questions.
  let types = categoriesFor(allText, kind);
  if (kind === 'rental') types = ['Rental'];
  // a property for sale is "For Sale", never a rental (Miriam, 23 Sep 2026)
  if (kind === 'rental' && isForSaleText(allText)) { types = ['For Sale']; title = saleTitle(title, allText); }
  if (kind === 'job') types = ['Jobs'];
  if (kind === 'appeal') types = ['Chesed'];
  if (!Array.isArray(types) || !types.length) types = ['Community'];

  // Structured rental fields, so the site's filters treat this like a form post.
  const facts = kind === 'rental' ? rentalFacts(title + '\n' + memo + '\n' + allText) : {};

  return {
    id: 'wa_' + tag,
    source: 'whatsapp',
    group: chatName,
    ...facts,
    title: stripEmoji(title).substring(0, 150),
    memo,
    types,
    // A question-and-answers post is Chutznik's own digest; a plain forward
    // still says which group it came from.
    author: cluster.kind === 'combined' ? 'Chutznik' : chatName,
    senderName: first.sender || '',      // used only when the site folds this into a shared thread
    comments,
    lastCommentTime: comments.length ? Math.max(...comments.map(c => c.timestamp)) : undefined,
    _msgIds: msgs.map(m => m.id),
    _senderPhone: String(first.phone || ''),   // who wrote it (the business merge below needs the sender, not a number quoted in a reply)
    _photoHashes: photoHashes,                  // the pictures' fingerprints: the same photo again from the same sender joins its post
    _senderJid: String(first.jid || ''),
    contactPhone: contacts.phones[0] || '',
    contactWebsite: contacts.urls[0] || '',
    // Rentals go live immediately; everything else still waits for Miriam.
    status: (kind === 'rental' || kind === 'job') ? 'public' : 'pending',
    attachments,
    created: first.ts,
    // Content-only key so the same ad posted into several groups collapses
    // into one item instead of three.
    dedupeKey: 'wa_' + contentKey(allText),
    _contentKey: contentKey(allText),
    _kind: kind,
  };
}

// ── Jobs by email: the Nshei Jobs list, read from Miriam's work Gmail ────────
// Set in .env:  GMAIL_USER=miriampessyswork@gmail.com  GMAIL_APP_PASSWORD=xxxx
// (a Google "app password" -- not the normal password). Every message from
// JOB_MAIL_FROM (default nsheijobs@gmail.com) becomes a public Jobs post.
const GMAIL_USER = process.env.GMAIL_USER || '';
const GMAIL_APP_PASSWORD = String(process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
const JOB_MAIL_FROM = (process.env.JOB_MAIL_FROM || 'nsheijobs@gmail.com').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const MAIL_MINUTES = Number(process.env.MAIL_MINUTES || 5);
// Nshei sends the same job again after a while: it goes up again once the earlier one is a week old
// (Miriam, 13 Oct 2026: seven came, five went up). Every email left out is logged with the reason.
const JOBSEEN_FILE = path.join(__dirname, 'jobs-seen.json');
let JOBSEEN = {}; try { JOBSEEN = JSON.parse(fs.readFileSync(JOBSEEN_FILE, 'utf8')) || {}; } catch (e) {}
const saveJobSeen = () => { try { const cut = Date.now() - 60 * 86400000; for (const k of Object.keys(JOBSEEN)) if (JOBSEEN[k] < cut) delete JOBSEEN[k]; fs.writeFileSync(JOBSEEN_FILE, JSON.stringify(JOBSEEN)); } catch (e) {} };
const JOB_REPEAT_DAYS = Number(process.env.JOB_REPEAT_DAYS || 7);
function cleanMailText(t) {
  let x = String(t || '').replace(/\r/g, '');
  // list footers and quoted replies
  x = x.replace(/--\s*\n[\s\S]*?(You received this message because|To unsubscribe|Visit this group|To view this discussion)[\s\S]*$/i, '');
  x = x.replace(/\n(?:You received this message because|To unsubscribe from this group|To view this discussion|Visit this group at)[\s\S]*$/i, '');
  x = x.replace(/\n>.*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  return x;
}
function cleanMailSubject(sub) {
  return String(sub || '').replace(/^\s*(?:(?:re|fw|fwd)\s*:\s*)+/i, '').replace(/\[[^\]]*\]\s*/g, '').trim();
}
async function pollJobMail() {
  if (!GMAIL_USER || !GMAIL_APP_PASSWORD) return;
  let ImapFlow, simpleParser;
  try { ({ ImapFlow } = require('imapflow')); ({ simpleParser } = require('mailparser')); }
  catch (e) { log('✉️  jobs mail: run  npm i imapflow mailparser  in /opt/chutznik-bridge'); return; }
  const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD }, logger: false });
  let sent = 0;
  try {
    await client.connect();
    // Gmail's "All Mail" catches the list even when a filter skips the inbox
    let box = '[Gmail]/All Mail';
    try { await client.mailboxOpen(box); } catch (e) { box = 'INBOX'; await client.mailboxOpen(box); }
    const since = new Date(Date.now() - JOBS_HOURS * 3600 * 1000);
    let uids = [];
    for (const from of JOB_MAIL_FROM) {
      const found = await client.search({ from, since }, { uid: true });
      for (const u of (found || [])) if (!uids.includes(u)) uids.push(u);
    }
    for (const uid of uids) {
      let parsed;
      try {
        const msg = await client.fetchOne(uid, { source: true, envelope: true }, { uid: true });
        if (!msg || !msg.source) continue;
        parsed = await simpleParser(msg.source);
      } catch (e) { continue; }
      const mid = 'em_' + String(parsed.messageId || uid).replace(/[<>\s]/g, '').slice(0, 80);
      if (SEEN.has(mid)) continue;
      const fromAddr = String((parsed.from && parsed.from.value && parsed.from.value[0] && parsed.from.value[0].address) || '').toLowerCase();
      if (!JOB_MAIL_FROM.includes(fromAddr)) { SEEN.add(mid); log('✉️  jobs mail: left out, not from ' + JOB_MAIL_FROM[0] + ' but ' + fromAddr + ' · "' + cleanMailSubject(parsed.subject).slice(0, 60) + '"'); continue; }
      const subject = cleanMailSubject(parsed.subject);
      const text = cleanMailText(parsed.text || (parsed.html ? String(parsed.html).replace(/<[^>]+>/g, ' ') : ''));
      if (!subject && text.length < 20) { SEEN.add(mid); log('✉️  jobs mail: left out, empty email'); continue; }
      const body = text.length > 1400 ? text.slice(0, 1400).replace(/\s+\S*$/, '') + '…' : text;
      const phones = phonesInText(text);
      const urls = urlsInText(text).filter(u => !/googlegroups\.com|google\.com\/url|unsubscribe/i.test(u));
      let mailto = (text.match(/[\w.+-]+@(?!googlegroups)[\w-]+\.[\w.]+/) || [])[0] || '';
      // every job needs a way to reply: the email's Reply-To, else its sender
      if (!mailto && !phones.length) {
        const rt = parsed.replyTo && parsed.replyTo.value && parsed.replyTo.value[0] && parsed.replyTo.value[0].address;
        mailto = String(rt || fromAddr || '').replace(/@googlegroups\.com$/i, '@gmail.com');
      }
      const created = parsed.date ? new Date(parsed.date).getTime() : Date.now();
      const item = {
        id: mid,
        source: 'email',
        group: 'Nshei Jobs',
        title: (subject || body.split('\n')[0] || 'Job posting').slice(0, 150),
        memo: body + (mailto && !body.includes(mailto) ? '\n\nContact: ' + mailto : ''),
        types: ['Jobs'],
        area: '',
        communities: [],
        author: 'Nshei Jobs',
        contactPhone: phones[0] || '',
        contactWebsite: urls[0] || (mailto ? 'mailto:' + mailto : ''),
        attachments: [],
        created,
        dedupeKey: 'em_' + contentKey(subject + ' ' + text),
        _contentKey: contentKey(subject + ' ' + text),
        status: 'public',
      };
      // a babysitting request joins the shared thread instead of standing alone (14 Oct 2026)
      if (isBabysit(subject + '\n' + text, 'Nshei Jobs')) {
        try {
          const ok = await sendBabysit({ kind: 'single', msgs: [{ id: mid, body: (subject ? subject + '\n' : '') + body, ts: created, senderName: 'Nshei Jobs', phone: phones[0] || '' }] }, 'Nshei Jobs');
          if (ok) { SEEN.add(mid); SEEN.add(item.dedupeKey); saveSeen(); log('✉️  jobs mail: babysitting request joined the shared thread · "' + item.title.slice(0, 60) + '"'); continue; }
        } catch (e) {}
      }
      const baseKey = item.dedupeKey, prevAt = JOBSEEN[baseKey] || 0;
      if (prevAt && Date.now() - prevAt < JOB_REPEAT_DAYS * 86400000) { SEEN.add(mid); log('✉️  jobs mail: left out, the same job went up ' + Math.round((Date.now() - prevAt) / 3600000) + 'h ago · "' + item.title.slice(0, 60) + '"'); continue; }
      // a repeat gets a fresh key: the site keeps every key it ever had and would turn the old one away
      if (prevAt || SEEN.has(baseKey)) item.dedupeKey = baseKey + '_' + new Date().toISOString().slice(0, 10);
      const ok = await sendToQueue(item);
      if (ok) { SEEN.add(mid); SEEN.add(baseKey); JOBSEEN[baseKey] = Date.now(); saveJobSeen(); sent++; log('✉️  jobs mail: up · "' + item.title.slice(0, 70) + '"'); }
      else log('✉️  jobs mail: the site did not take it · "' + item.title.slice(0, 60) + '"');
    }
    saveSeen();
  } catch (e) {
    const inner = e && e.errors && e.errors[0] && e.errors[0].message;   // AggregateError: the first of the connection errors
    log('✉️  jobs mail: ' + (e && e.message ? e.message.slice(0, 160) : e) + (inner ? ' (' + String(inner).slice(0, 120) + ')' : ''));
  } finally { try { await client.logout(); } catch (e) {} }
  if (sent) log('✉️  jobs mail: ' + sent + ' new job post(s) published');
}
if (GMAIL_USER && GMAIL_APP_PASSWORD) {
  setTimeout(pollJobMail, 30 * 1000);
  setInterval(pollJobMail, MAIL_MINUTES * 60 * 1000);
  log('✉️  jobs mail: watching ' + GMAIL_USER + ' for ' + JOB_MAIL_FROM.join(', ') + ' every ' + MAIL_MINUTES + ' min');
} else {
  log('✉️  jobs mail: off (set GMAIL_USER and GMAIL_APP_PASSWORD in .env to turn it on)');
}

// ── Jerusaguide: one email to whoever posts or asks about a rental or a job ──
//    (built 15 Sep 2026; JG_MODE=off in .env until Miriam is in the group —
//    JG_MODE=dry rehearses in the log, JG_MODE=live sends. See scripts/jerusaguide-mail.js)
//    JG_MODE in bridge-settings.json on the site overrides the .env (off | dry | suggest | live);
//    suggest emails Miriam the notes to send herself (13 Oct 2026). The round runs
//    either way and looks at the mode each time, so a switch on the site needs no restart.
// ── the site's ledgers (Miriam, 22–23 Oct 2026): contacted (never twice), the admin's WhatsApp outbox,
//    memory bundles every three hours, jerusaguide leads. See scripts/site-link.js.
// nothing goes out on Shabbos — Israel's or America's (Miriam, 24 Oct 2026); see scripts/shabbos.js
const SH = { isShabbos() { try { return require(path.join(__dirname, 'scripts', 'shabbos.js')).isShabbos(); } catch (e) { return false; } },
  quiet(what) { if (!this.isShabbos()) return false; const k = 'shabbos:' + what; if (!global._shSaid || global._shSaid !== k) { global._shSaid = k; log('🕯️ Shabbos — ' + what + ' waits until after Shabbos (New York time)'); } return true; } };
let SL = null;
(function loadLink() {
  const modPath = path.join(__dirname, 'scripts', 'site-link.js');
  // the file rides along with the self-update; until it is here, look again every two minutes (23 Oct 2026: the first restart ran without it)
  if (!fs.existsSync(modPath)) { if (!global._linkWaitSaid) { global._linkWaitSaid = true; log('🔗 site link: waiting for scripts/site-link.js (the self-update brings it)'); } setTimeout(loadLink, 2 * 60 * 1000); return; }
  try {
    SL = require(modPath); global._SL = SL;
    SL.init({ site: SITE, key: INGEST_KEY, log, sock: () => global._sock, optedOut: (d) => { const k = String(d || '').replace(/\D/g, '').slice(-9); return !!k && OPTOUT.has(k); } });
    setTimeout(() => { try { SL.start(); } catch (e) { log('🔗 site link: ' + (e && e.message)); } }, 20 * 1000);
  } catch (e) { SL = null; log('🔗 site link failed to load: ' + (e && e.message)); }
  // the droplet watches the site from the outside (3 Nov 2026): if chutznik.org or Vercel stop answering, the owners hear by email
  // the site watcher and the Romema map script (4 Nov 2026): they arrive with the self-update a little after a restart, so
  // each is looked for every two minutes until it is there, then started once
  const later = (rel, tag) => { let done = false; const tryIt = () => { if (done) return; const fp = path.join(__dirname, 'scripts', rel); if (!fs.existsSync(fp)) return; done = true; try { require(fp).start(log); } catch (e) { log(tag + ' failed to load: ' + (e && e.message)); } }; tryIt(); const iv = setInterval(() => { tryIt(); if (done) clearInterval(iv); }, 2 * 60 * 1000); };
  later('site-watch.js', '🩺 site watch');
  // the real streets of Romema for the site's Buildings map, fetched here because the site cannot reach OpenStreetMap
  later('romema-map.js', '🗺️ romema map');
  // every post with an address, placed on the map (6 Nov 2026)
  later('post-geo.js', '📍 post map');
  later('special-places.js', '⭐ special places');
  // newsletter sign-up confirmations in the jerusaguide inbox, opened once each (30 Nov 2026)
  later('signup-confirm.js', '✉️ sign-up confirmations');
  // the magazine issue, drawn and read here so her phone can go away after the upload (8 Nov 2026)
  later('mag-render.js', '📰 magazine');
})();
// the free picture reader: Tesseract, here on the droplet, reads the words off every public post's picture the site's
// AI has not reached (Miriam, 25 Oct 2026: "there's got to be a free unlimited tool to convert pic to text")
let OS = null;
(function loadOcr() {
  if (!OCR) return;
  const modPath = path.join(__dirname, 'scripts', 'ocr-sweep.js');
  if (!fs.existsSync(modPath)) { setTimeout(loadOcr, 2 * 60 * 1000); return; }
  try {
    OS = require(modPath); global._OS = OS;
    OS.init({ site: SITE, key: INGEST_KEY, log, items: () => global._updItems || {} });
    setTimeout(() => { try { OS.start(); } catch (e) { log('🔤 ' + (e && e.message)); } }, 60 * 1000);
  } catch (e) { OS = null; log('🔤 free picture reader failed to load: ' + (e && e.message)); }
})();
(function () {
  const modPath = path.join(__dirname, 'scripts', 'jerusaguide-mail.js');
  if (!fs.existsSync(modPath)) { log('📬 jerusaguide notes: off (scripts/jerusaguide-mail.js missing)'); return; }
  const JG = require(modPath); global._JG = JG;
  // an event or a sale from the group: the site's reader titles it, picks its section and says whether it goes up or waits for
  // Miriam, exactly as for a WhatsApp advert (30 Nov 2026); one at a time, so a burst never floods the reader
  let adChain = Promise.resolve();
  const postAd = (item) => { const job = adChain.then(async () => {
    try { const c = (await curateItems([item]))[String(item.id)];
      if (c) { if (c.title && String(c.title).trim().length >= 8 && !/https?:\/\//i.test(c.title) && !/jerusa?guide/i.test(c.title)) item.title = String(c.title).trim().substring(0, 150); aiCategory(item, c);
        if (c.publish) { item.status = 'public'; item.curated = 'published'; } else { item.status = 'pending'; item.curated = 'waiting'; }
        log('   ✍️ group advert ' + (c.publish ? 'published' : 'waits for Miriam') + ' · "' + String(item.title).slice(0, 60) + '"' + (c.why ? ' · ' + c.why : '')); }
      else { item.status = 'pending'; item.curated = 'waiting'; }
    } catch (e) { item.status = 'pending'; item.curated = 'waiting'; }
    return sendToQueue(item); }); adChain = job.catch(() => false); return job; };
  const opts = () => ({ site: SITE, ingestKey: INGEST_KEY, to: global._jgTo || [], wa: global._jgWa || [], sock: () => global._sock, link: SL, post: postAd });
  // every few minutes, faster at night in Israel (Miriam, 14 Oct 2026: "more often, especially at night time Israel time")
  const everyNow = () => { const h = israelHour(); const night = h >= 20 || h < 8; return Math.max(2, Number(night ? (global._jgNightMinutes || process.env.JG_NIGHT_MINUTES || 3) : (global._jgMinutes || process.env.JG_MINUTES || 5))); };
  let lastRun = 0;
  setTimeout(() => { lastRun = Date.now(); JG.run(log, opts()); }, 75 * 1000);
  setInterval(() => { if (Date.now() - lastRun >= everyNow() * 60 * 1000) { lastRun = Date.now(); JG.run(log, opts()); } }, 30 * 1000);
  log('📬 jerusaguide notes: ' + JG.modeNow() + ' (.env; the site settings may change it) · watching ' + (process.env.GMAIL_USER || '?') + ' for ' + (process.env.JG_GROUP || 'jerusaguide@googlegroups.com') + ' every ' + everyNow() + ' min now (5 by day, 3 at night, Israel time)');
})();

// ── "Your post is up on Chutznik" — a private WhatsApp note to the poster ────
// Sent from this same WhatsApp account, moments after a post goes public
// (automatically, or when Miriam presses Publish). Off until switched on:
//   NOTIFY_MODE=off   nothing (default)
//   NOTIFY_MODE=dry   logs exactly what it WOULD send, sends nothing
//   NOTIFY_MODE=live  sends
// WHICH posts: the ones Miriam flags with the 📣 Notify poster button on the
// site (admin). NOTIFY_AUTO=1 would also queue every post that goes public
// (for later). However many she flags at once, the notes still go out one at
// a time, spaced out, inside the daily cap.
// Guard rails, because WhatsApp bans accounts that behave like spammers:
// only people who posted in a group we share; 08:00–22:00 Israel time only;
// at most NOTIFY_DAILY a day (default 25); 60–150 s between notes; one note
// per person per day; never to Miriam's own numbers; and anyone who replies
// STOP is never messaged -- or posted -- again.
let NOTIFY_MODE = String(process.env.NOTIFY_MODE || 'off').toLowerCase();
// Remote settings: bridge-settings.json on the site's data branch overrides
// the .env, so a switch (dry → live) needs no one at the droplet.
async function pullSettings() {
  try {
    const r = await fetch(SITE + '/api/live-data?type=settings'); if (!r.ok) return;
    const j = await r.json(); if (!j || typeof j !== 'object') return;
    { const v = String(j.WA_SEND || 'off').toLowerCase(); const on = !RECEIVE_ONLY && v === 'on', cm = !RECEIVE_ONLY && (on || v === 'comments');
      if (on !== !!global._waSendOn || cm !== !!global._waCommentsOn) { global._waSendOn = on; global._waCommentsOn = cm; log('⚙️  WhatsApp sending is ' + (on ? 'ON' : cm ? 'COMMENT NOTES ONLY (a comment on a post posted for someone tells them at once; nothing else goes out)' : 'OFF') + ' (WA_SEND in the site settings)'); } }
    // the member drive's invites (Miriam, 12 Nov 2026: "1 message every 30 minutes from 8 am to 8 pm sunday through thursday and
    // 8-12 morning friday so we dont lose access to the whatsapp"): WA_INVITES { on, gapMin } lets outbox kind 'invite' through
    // WA_PACE (12 Nov 2026): the human pace for every WhatsApp message — runs of burstMin–burstMax, then breakMin–breakMax minutes
    { const v = j.WA_PACE && typeof j.WA_PACE === 'object' ? j.WA_PACE : null; if (JSON.stringify(v) !== JSON.stringify(global._waPace || null)) { global._waPace = v; if (v) log('⚙️  WhatsApp pace: ' + JSON.stringify(v)); } }
    { const v = j.WA_INVITES && typeof j.WA_INVITES === 'object' ? j.WA_INVITES : {}; const on = !RECEIVE_ONLY && !!v.on; const sig = JSON.stringify([on, v.minGap || 0, v.maxGap || 0, v.maxDay || 0]);
      if (sig !== global._waInvitesSig) { global._waInvitesSig = sig; global._waInvitesOn = on; global._waInvites = v;
        log('⚙️  business invites are ' + (on ? 'ON — one at a time, ' + (Number(v.minGap) || 50) + '–' + (Number(v.maxGap) || 110) + ' min apart, at most ' + (Number(v.maxDay) || 8) + ' a day, Sun–Thu 8:00–20:00, Fri 8:00–12:00 (Israel)' : 'OFF') + ' (WA_INVITES in the site settings)'); } }
    if (j.NOTIFY_MODE && ['off', 'dry', 'live'].includes(String(j.NOTIFY_MODE).toLowerCase()) && String(j.NOTIFY_MODE).toLowerCase() !== NOTIFY_MODE) {
      NOTIFY_MODE = String(j.NOTIFY_MODE).toLowerCase(); log('⚙️  poster notes mode is now: ' + NOTIFY_MODE + ' (from the site settings)');
    }
    if (j.RESEEN && typeof j.RESEEN === 'object' && j.RESEEN.stamp) { let done = ''; try { done = fs.readFileSync(path.join(__dirname, 'reseen.txt'), 'utf8').trim(); } catch (e) {}
      if (global._reseenSeen !== String(j.RESEEN.stamp)) { global._reseenSeen = String(j.RESEEN.stamp); log('⚙️  RESEEN stamp on the site: ' + j.RESEEN.stamp + (done === String(j.RESEEN.stamp) ? ' (already done)' : ' (new)')); }
      if (String(j.RESEEN.stamp) !== done) { fs.writeFileSync(path.join(__dirname, 'reseen.txt'), String(j.RESEEN.stamp)); SEEN.clear(); saveSeen(); log('🔁 RESEEN ' + j.RESEEN.stamp + ': the last two days will be read again — restarting'); try { await flush(); } catch (e) {} setTimeout(() => process.exit(0), 1500); return; } }
    if (Array.isArray(j.ADS_ONLY_CHATS)) { const list = j.ADS_ONLY_CHATS.map((x) => String(x || '').trim()).filter(Boolean); if (JSON.stringify(list) !== JSON.stringify(global._adsOnlyChats || [])) { global._adsOnlyChats = list; log('⚙️  adverts only (no news) from: ' + (list.join(' | ') || 'none')); } }
    if (Array.isArray(j.SKIP_CHATS)) { const list = j.SKIP_CHATS.map((x) => String(x || '').trim()).filter(Boolean); if (JSON.stringify(list) !== JSON.stringify(global._skipChats || [])) { global._skipChats = list; log('⚙️  chats skipped: ' + list.join(' | ')); } }
    // BACKFILL_SINCE (ISO time): after an outage, ask WhatsApp for each group's older messages back to this time
    if (j.BACKFILL_SINCE !== undefined) { const t = Date.parse(String(j.BACKFILL_SINCE || '')) || 0; if (t !== (global._backfillSince || 0)) { global._backfillSince = t; BACKFILL = { since: t, chats: {} }; saveBackfill(); log(t ? '⚙️  backfill: asking ' + ((global._backfillChats || []).length ? (global._backfillChats || []).join(' | ') : 'each group') + ' for messages back to ' + new Date(t).toISOString() : '⚙️  backfill: off'); } }
    // BACKFILL_CHATS (group names, or bits of them): reach back in THESE groups
    // only. Empty/absent = every group, which is what an after-an-outage catch-up
    // wants. Naming one group is for bringing in a single feed's past content
    // without dragging a week of everything else into the review queue at once.
    if (j.BACKFILL_CHATS !== undefined) { const list = (Array.isArray(j.BACKFILL_CHATS) ? j.BACKFILL_CHATS : []).map((x) => String(x || '').trim()).filter(Boolean); if (JSON.stringify(list) !== JSON.stringify(global._backfillChats || [])) { global._backfillChats = list; BACKFILL.chats = {}; saveBackfill(); log('⚙️  backfill limited to: ' + (list.join(' | ') || '(every group)')); } }
    // RETITLE {stamp}: business-first titles for the past posts, once per stamp (titles only, nothing is published)
    // Chaim V'Chesed's articles as posts: once per stamp, and again every week on its own (Miriam, 7 Oct 2026)
    if (j.CVC && typeof j.CVC === 'object' && j.CVC.stamp) { global._cvc = { stamp: String(j.CVC.stamp), limit: Number(j.CVC.limit) || 0 }; setTimeout(cvcRun, 5000); }
    if (j.RETITLE && typeof j.RETITLE === 'object' && j.RETITLE.stamp) { global._retitle = { stamp: String(j.RETITLE.stamp), days: Number(j.RETITLE.days) || 92, all: !!j.RETITLE.all, live: !!j.RETITLE.live }; setTimeout(retitleBacklog, 3000); }
    // MILESTONES {stamp, to: 'preview'|'members'}: the "three months of Chutznik" email, once per stamp (Miriam, 5 Oct 2026)
    // BIZLIST {stamp, to:[numbers], email:[addresses]}: every business with the number its advert came from (Miriam, 8 Oct 2026)
    if (j.BIZLIST && typeof j.BIZLIST === 'object' && j.BIZLIST.stamp) { global._bizlist = { stamp: String(j.BIZLIST.stamp), to: Array.isArray(j.BIZLIST.to) ? j.BIZLIST.to.map((x) => String(x).replace(/\D/g, '')).filter((x) => x.length >= 8) : [], email: Array.isArray(j.BIZLIST.email) ? j.BIZLIST.email.map((x) => String(x).trim().toLowerCase()).filter((x) => x.includes('@')) : [] }; setTimeout(bizlistRun, 4000); }
    if (j.MILESTONES && typeof j.MILESTONES === 'object' && j.MILESTONES.stamp) { global._milestones = { stamp: String(j.MILESTONES.stamp), to: String(j.MILESTONES.to || 'preview').toLowerCase() }; setTimeout(milestonesRun, 2000); }
    // who gets the daily TODAY sheet (numbers with country code, no +)
    if (j.JG_MODE !== undefined) { const v = String(j.JG_MODE || 'off').toLowerCase(); if (['off', 'dry', 'suggest', 'live'].includes(v) && v !== (global._jgMode || '')) { global._jgMode = v; log('\u2699\ufe0f  jerusaguide notes: ' + v + ' (from the site settings)'); } }
    if (j.JG_RESUGGEST && typeof j.JG_RESUGGEST === 'object' && j.JG_RESUGGEST.stamp && global._JG) { try { if (global._JG.resuggest(String(j.JG_RESUGGEST.stamp), log)) setTimeout(() => global._JG.run(log, { site: SITE, ingestKey: INGEST_KEY, to: global._jgTo || [], wa: global._jgWa || [], sock: () => global._sock }), 3000); } catch (e) { log('📬 jerusaguide resuggest: ' + (e && e.message)); } }
    if (j.JG_MINUTES !== undefined) global._jgMinutes = Number(j.JG_MINUTES) || 0;
    if (j.JG_NIGHT_MINUTES !== undefined) global._jgNightMinutes = Number(j.JG_NIGHT_MINUTES) || 0;
    if (Array.isArray(j.JG_WA)) { const list = j.JG_WA.map((x) => String(x).replace(/\D/g, '')).filter((x) => x.length >= 8); if (JSON.stringify(list) !== JSON.stringify(global._jgWa || [])) { global._jgWa = list; log('\u2699\ufe0f  jerusaguide suggestions go on WhatsApp to: ' + (list.join(', ') || '(nobody)')); } }
    // JG_SKIP: addresses, or words of a sender's name, that never get a jerusaguide note (Miriam, 28 Oct 2026: the group's admins, Bee Dushinsky)
    if (Array.isArray(j.JG_SKIP)) { global._jgSkip = j.JG_SKIP.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean).slice(0, 200); }
    if (Array.isArray(j.JG_TO)) { const list = j.JG_TO.map((x) => String(x || '').trim().toLowerCase()).filter((x) => x.includes('@')); if (JSON.stringify(list) !== JSON.stringify(global._jgTo || [])) { global._jgTo = list; log('\u2699\ufe0f  jerusaguide suggestions go to: ' + (list.join(', ') || '(Miriam)')); } }
    if (j.DIGEST !== undefined) { const v = String(j.DIGEST || 'off').toLowerCase(); if (v !== (global._digest || 'off')) { global._digest = v; log('\u2699\ufe0f  WhatsApp digest email: ' + v); } }
    if (Array.isArray(j.DIGEST_TO)) { const list = j.DIGEST_TO.map((x) => String(x || '').trim().toLowerCase()).filter((x) => x.includes('@')); if (JSON.stringify(list) !== JSON.stringify(global._digestTo || [])) { global._digestTo = list; log('\u2699\ufe0f  WhatsApp digest goes to: ' + (list.join(', ') || '(admin)')); } }
    if (Array.isArray(j.RENTALS_TO)) { const list = j.RENTALS_TO.map((x) => String(x).replace(/\D/g, '')).filter((x) => x.length >= 8); if (JSON.stringify(list) !== JSON.stringify(global._rentalsTo || [])) { global._rentalsTo = list; log('\u2699\ufe0f  RENTALS sheet goes to: ' + (list.join(', ') || '(same as TODAY)')); } }
    if (Array.isArray(j.TODAY_TO)) { const list = j.TODAY_TO.map((x) => String(x).replace(/\D/g, '')).filter((x) => x.length >= 8); if (JSON.stringify(list) !== JSON.stringify(global._todayTo || [])) { global._todayTo = list; log('⚙️  TODAY sheet goes to: ' + (list.join(', ') || '(own number)')); } }
  } catch (e) {}
}
setInterval(pullSettings, 5 * 60 * 1000); setTimeout(pullSettings, 20 * 1000);
const RETITLE_FILE = path.join(__dirname, 'retitle-done.json');
let _retitleBusy = false;
const CVC_FILE = path.join(__dirname, 'cvc-done.json');
let _cvcBusy = false;
const BIZLIST_FILE = path.join(__dirname, 'bizlist-done.json');
let _bizlistBusy = false;
async function bizlistRun() {
  const want = global._bizlist; if (!want || !INGEST_KEY || _bizlistBusy) return;
  let done = {}; try { done = JSON.parse(fs.readFileSync(BIZLIST_FILE, 'utf8')) || {}; } catch (e) {}
  if (done[want.stamp]) return;
  if (!global._sock) { log('📇 business list: WhatsApp not connected yet — next round'); return; }
  _bizlistBusy = true;
  try {
    if (!fs.existsSync(path.join(__dirname, 'scripts', 'bizlist.js'))) { try { await syncExtras(); } catch (e) {} }
    try { delete require.cache[require.resolve('./scripts/bizlist.js')]; } catch (e) {}
    let B; try { B = require('./scripts/bizlist.js'); } catch (e) { log('📇 business list: script not here yet — next round'); return; }
    const to = want.to.length ? want.to : ((global._todayTo && global._todayTo.length) ? global._todayTo : (MY_NUMBERS[0] ? [MY_NUMBERS[0]] : []));
    const emailTo = want.email.length ? want.email : ((global._digestTo && global._digestTo.length) ? global._digestTo : DIGEST_DEFAULT_TO);
    const report = await B.run({ SITE, KEY: INGEST_KEY, log, posted: POSTED, to, emailTo, sock: global._sock });
    done[want.stamp] = { doneAt: Date.now(), report }; fs.writeFileSync(BIZLIST_FILE, JSON.stringify(done));
    log('📇 ' + report);
  } catch (e) { log('📇 business list: ' + (e && e.message)); }
  finally { _bizlistBusy = false; }
}
async function cvcRun(force) {
  if (_cvcBusy || !INGEST_KEY) return;
  let done = {}; try { done = JSON.parse(fs.readFileSync(CVC_FILE, 'utf8')) || {}; } catch (e) {}
  const want = global._cvc; const stampNew = want && !done[want.stamp];
  const weekly = (Date.now() - (done._lastRun || 0)) > 7 * 86400000 && !!done._lastRun;
  if (!stampNew && !weekly && !force) return;
  _cvcBusy = true;
  try {
    if (!fs.existsSync(path.join(__dirname, 'scripts', 'cvc-sync.js'))) { try { await syncExtras(); } catch (e) {} }
    try { delete require.cache[require.resolve('./scripts/cvc-sync.js')]; } catch (e) {}
    let C; try { C = require('./scripts/cvc-sync.js'); } catch (e) { log('📚 Chaim V\'Chesed: script not here yet — next round'); return; }
    if (stampNew) done[want.stamp] = { startedAt: Date.now() };   // on disk only when finished: a restart resumes where it stopped
    const report = await C.run({ SITE, KEY: INGEST_KEY, log, limit: want ? want.limit : 0 });
    // nothing read at all (their site unreachable, the reader down): not done — the next round tries again
    const empty = /: 0 new post\(s\), 0 skipped, 0 failed/.test(String(report));
    if (empty) { if (stampNew) delete done[want.stamp]; log('📚 ' + report + ' — nothing could be read this time; trying again in six hours'); }
    else { done._lastRun = Date.now(); if (stampNew) done[want.stamp].report = report; log('📚 ' + report); }
    fs.writeFileSync(CVC_FILE, JSON.stringify(done));
  } catch (e) { log('📚 Chaim V\'Chesed: ' + (e && e.message)); }
  finally { _cvcBusy = false; }
}
setInterval(cvcRun, 6 * 3600 * 1000);
// ── the curator's catch-up: a post whose publish-or-wait call failed (the reader was rate-limited, the site
//    did not answer) went to the queue with no decision at all. Every ten minutes the queue is asked again for
//    such posts of the last two days and the reader decides now (Miriam, 14 Oct 2026: "advertisements for
//    businesses and events … all going to the unverified section instead of being auto-published" — every
//    curate call that afternoon had answered 429).
let _catchupBusy = false;
async function curateCatchup() {
  if (!CURATE || !INGEST_KEY || _catchupBusy) return;
  if (!aiAllowed('catchup', 5)) return;   // five reader calls a round (40 posts), within the catch-up allowance
  _catchupBusy = true;
  try {
    const r = await fetch(SITE + '/api/live-data?type=updates&queue=1&t=' + Date.now(), { headers: { 'x-ingest-key': INGEST_KEY, 'User-Agent': 'chutznik-bridge' } }); const all = r.ok ? await r.json() : [];
    const since = Date.now() - 5 * 86400000;   // five days back (12 Nov 2026: "catch up all the things that aren't there")
    // once: every plain "waiting" post of those days is decided again under today's rules (the same-seller hold is gone)
    let rejudge = false; try { rejudge = fs.readFileSync(path.join(__dirname, 'catchup-rejudge.txt'), 'utf8').trim() !== '2026-11-12b'; } catch (e) { rejudge = true; }
    // a "waiting" question is asked about again once replies have come in (Miriam, 14 Oct 2026: "only answers")
    const judgedWith = (it) => { const m = /^waiting:(\d+)$/.exec(String(it.curated || '')); return m ? Number(m[1]) : (String(it.curated || '') === 'waiting' ? 0 : -1); };
    const again = (it) => judgedWith(it) >= 0 && (it.comments || []).length > judgedWith(it);
    const todo = (Array.isArray(all) ? all : []).filter((it) => it && it.status === 'pending' && (!it.curated || again(it) || (rejudge && it.curated === 'waiting')) && curatable(it) && (it.created || 0) >= since && !inviteAd(String(it.title || '') + '\n' + String(it.memo || ''))).sort((a, b) => (a.created || 0) - (b.created || 0));
    const list = todo.slice(0, 40); const allDone = todo.length <= 40;   // the re-check stamp waits until every waiting post of the five days was seen
    if (!list.length) { if (rejudge) { try { fs.writeFileSync(path.join(__dirname, 'catchup-rejudge.txt'), '2026-11-12b'); } catch (e) {} } return; }
    let published = 0, waiting = 0, failed = 0;
    for (let i = 0; i < list.length; i += 8) {
      const batch = list.slice(i, i + 8);
      let out = {}; try { out = await curateItems(batch); } catch (e) {}
      if (!Object.keys(out).length) { failed += batch.length; await new Promise((res) => setTimeout(res, 5000)); continue; }   // still no reader: the posts stay for next time
      for (const it of batch) {
        const c = out[String(it.id)]; if (!c) { failed++; continue; }
        const patch = { curated: c.publish ? 'published' : 'waiting:' + (it.comments || []).length };   // 'waiting:N' = decided again with N replies, so the re-check moves on
        if (c.title && String(c.title).trim().length >= 8 && !/https?:\/\//i.test(c.title)) patch.title = String(c.title).trim().substring(0, 150);
        if (c.publish) patch.status = 'public';
        if (c.category && !/^(Rental|Jobs)$/.test(String((it.types || [])[0] || ''))) patch.types = [c.category];   // the reader's section for it (15 Nov 2026)
        try { await heldFirst(it.id); const pr = await fetch(INGEST_URL, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY }, body: JSON.stringify({ file: 'updates', id: String(it.id), patch }) }); if (!pr.ok) { failed++; continue; } } catch (e) { failed++; continue; }
        if (c.publish) { published++; log('   ✍️ published late · "' + String(patch.title || it.title || '').slice(0, 60) + '"' + (c.why ? ' · ' + c.why : '')); } else waiting++;
        await new Promise((res) => setTimeout(res, 350));
      }
      await new Promise((res) => setTimeout(res, 3000));
    }
    if (rejudge && !failed && allDone) { try { fs.writeFileSync(path.join(__dirname, 'catchup-rejudge.txt'), '2026-11-12b'); } catch (e) {} }
    log('✍️ catch-up: ' + list.length + ' undecided post(s) → ' + published + ' published, ' + waiting + ' wait for Miriam' + (failed ? ', ' + failed + ' still undecided' : ''));
  } catch (e) { log('✍️ catch-up: ' + (e && e.message)); }
  finally { _catchupBusy = false; }
}
setInterval(curateCatchup, 10 * 60 * 1000);
setTimeout(curateCatchup, 90 * 1000);
async function retitleBacklog() {
  const want = global._retitle; if (!want || !INGEST_KEY || _retitleBusy) return;
  let done = {}; try { done = JSON.parse(fs.readFileSync(RETITLE_FILE, 'utf8')) || {}; } catch (e) {}
  if (done[want.stamp]) return;
  _retitleBusy = true;
  try {
    done[want.stamp] = { startedAt: Date.now(), running: true };   // written to disk only when finished, so a restart resumes it
    const r = await fetch(SITE + '/api/live-data?type=updates&queue=1&t=' + Date.now()); const all = r.ok ? await r.json() : [];
    const since = Date.now() - want.days * 86400000;
    // every external post (WhatsApp, magazine, feeds): title and text checked against each other and
    // against the first picture; rentals and jobs included (Miriam, 6 Oct 2026: "review every single post")
    const reviewable = (it) => it && !/^wa_(BABYSIT|CLEANERS)$/.test(String(it.id)) && (want.all || it.curated !== 'reviewed') && (!want.live || it.status === 'public');   // live: only what is up on the site (Miriam, 10 Nov 2026)
    // the reader needs its key on the site; without it there is nothing to do (and nothing is marked)
    const probe = await curateItems([{ id: 'probe', title: 'probe', memo: 'A test post for the reader.', group: '', attachments: [], contactPhone: '' }]);
    if (!probe || !Object.keys(probe).length) { log('✍️ review (' + want.stamp + '): the site reader did not answer — nothing done, will try again next round'); delete done[want.stamp]; fs.writeFileSync(RETITLE_FILE, JSON.stringify(done)); return; }
    const list = (Array.isArray(all) ? all : []).filter((it) => reviewable(it) && (it.created || 0) >= since).sort((a, b) => (b.created || 0) - (a.created || 0));
    log('✍️ review (' + want.stamp + '): ' + list.length + ' post(s) to go through');
    let changed = 0, flagged = [];
    for (let i = 0; i < list.length; i += 8) {
      const batch = list.slice(i, i + 8);
      const out = await curateItems(batch, true);
      if (!Object.keys(out).length) { await new Promise((res) => setTimeout(res, 5000)); continue; }   // a failed call: nothing is marked, the posts stay for next time
      await new Promise((res) => setTimeout(res, 6500));   // the free Gemini tier allows a handful of calls a minute (Miriam, 7 Oct 2026: no paid key)
      for (const it of batch) {
        const c = out[String(it.id)]; if (!c) continue;
        const patch = { curated: 'reviewed' };
        if (c.title && c.title !== it.title) patch.title = c.title.substring(0, 150);
        if (c.memo && c.memo !== it.memo) patch.memo = c.memo.substring(0, 4000);
        if (c.flag) { flagged.push(String(it.id) + ' · ' + String(it.title || '').slice(0, 40) + ' · ' + c.flag); patch.curated = 'flagged: ' + c.flag; }
        try { await heldFirst(it.id); const pr = await fetch(INGEST_URL, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY }, body: JSON.stringify({ file: 'updates', id: String(it.id), patch }) }); if (pr.ok && (patch.title || patch.memo)) changed++; } catch (e) {}
        await new Promise((res) => setTimeout(res, 350));
      }
      if ((i / 8) % 10 === 9) { log('✍️ review: ' + Math.min(i + 8, list.length) + ' of ' + list.length + ' done, ' + changed + ' changed'); done[want.stamp].progress = i + 8; fs.writeFileSync(RETITLE_FILE, JSON.stringify(done)); }
    }
    done[want.stamp].doneAt = Date.now(); done[want.stamp].changed = changed; done[want.stamp].flagged = flagged; fs.writeFileSync(RETITLE_FILE, JSON.stringify(done));
    log('✍️ review (' + want.stamp + ') → ' + changed + ' post(s) changed of ' + list.length + (flagged.length ? ' · flagged: ' + flagged.slice(0, 20).join(' | ') : ''));
  } catch (e) { log('✍️ retitle: ' + (e && e.message)); }
  finally { _retitleBusy = false; }
}
// the milestones email: sent once per stamp, to Miriam (preview) or to every member
const MILESTONES_FILE = path.join(__dirname, 'milestones-sent.json');
let _milestonesBusy = false;
async function milestonesRun() {
  const want = global._milestones; if (!want || !INGEST_KEY || _milestonesBusy) return;
  let sent = {}; try { sent = JSON.parse(fs.readFileSync(MILESTONES_FILE, 'utf8')) || {}; } catch (e) {}
  if (sent[want.stamp]) return;
  _milestonesBusy = true;
  try {
    // the script arrives with the self-update; fetch it now if it is not here yet
    if (!fs.existsSync(path.join(__dirname, 'scripts', 'milestones.js'))) { try { await syncExtras(); } catch (e) {} }
    try { delete require.cache[require.resolve('./scripts/milestones.js')]; } catch (e) {}   // always the newest copy
    let M; try { M = require('./scripts/milestones.js'); } catch (e) { log('📈 milestones: script not here yet (' + (e && e.message || '').split('\n')[0] + ') — next round'); return; }
    sent[want.stamp] = { startedAt: Date.now(), to: want.to }; fs.writeFileSync(MILESTONES_FILE, JSON.stringify(sent));   // never twice, even if it fails halfway
    const report = await M.sendMilestones({ SITE, KEY: INGEST_KEY, mode: want.to === 'members' ? 'members' : 'preview', previewTo: ['mpfederman@gmail.com'], log, pause: 900 });
    sent[want.stamp].report = report; sent[want.stamp].doneAt = Date.now(); fs.writeFileSync(MILESTONES_FILE, JSON.stringify(sent));
    log('📈 milestones (' + want.stamp + ') → ' + report);
    // the same sheet as a PDF, to Miriam's WhatsApp like the daily one (ready for a status)
    try {
      const sock = global._sock; const me = sock && sock.user ? String(sock.user.id || '').split(':')[0].split('@')[0] : '';
      const num = MY_NUMBERS[0] || me;
      if (sock && num) {
        try { delete require.cache[require.resolve('./scripts/milestones-pdf.js')]; } catch (e) {}
        const P = require('./scripts/milestones-pdf.js');
        const { pdf } = await P.makeMilestonesSheet(SITE, INGEST_KEY);
        await Promise.race([sock.sendMessage(num + '@s.whatsapp.net', { document: pdf, mimetype: 'application/pdf', fileName: 'Chutznik-3-months.pdf', caption: '📈 *Chutznik is 3 months old* — the sheet with the newest shaitel machers, rentals and jobs, every card opens its post. powered by chutznik.org' }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('send timed out')), 90000))]);
        log('📈 milestones sheet (PDF) → ' + num);
      }
    } catch (e) { log('📈 milestones sheet: ' + (e && e.message)); }
  } catch (e) { log('📈 milestones: ' + (e && e.message)); }
  finally { _milestonesBusy = false; }
}
const NOTIFY_AUTO = String(process.env.NOTIFY_AUTO || '0') === '1';
const NOTIFY_DAILY = Number(process.env.NOTIFY_DAILY || 25);
const NOTIFY_FROM = Number(process.env.NOTIFY_FROM_HOUR || 8), NOTIFY_TO = Number(process.env.NOTIFY_TO_HOUR || 22);
const MY_NUMBERS = (process.env.MY_NUMBERS || '').split(',').map(x => x.replace(/\D/g, '')).filter(Boolean);
const POSTED_FILE = path.join(__dirname, 'posted.json');
const OPTOUT_FILE = path.join(__dirname, 'optout.json');
let POSTED = {}; try { POSTED = JSON.parse(fs.readFileSync(POSTED_FILE, 'utf8')) || {}; } catch (e) {}
let OPTOUT = new Set(); try { OPTOUT = new Set(JSON.parse(fs.readFileSync(OPTOUT_FILE, 'utf8'))); } catch (e) {}
const savePosted = () => { try {
  // keep the file small: drop entries older than 30 days
  const cut = Date.now() - 30 * 24 * 3600 * 1000;
  for (const k of Object.keys(POSTED)) if ((POSTED[k].ts || 0) < cut) delete POSTED[k];
  fs.writeFileSync(POSTED_FILE, JSON.stringify(POSTED));
} catch (e) {} };
const saveOptout = () => { try { fs.writeFileSync(OPTOUT_FILE, JSON.stringify([...OPTOUT])); } catch (e) {} };
// everyone who ever got a "your post is up" note — each person hears from us once
const TOLD_FILE = path.join(__dirname, 'told.json');
let TOLD = new Set(); try { TOLD = new Set(JSON.parse(fs.readFileSync(TOLD_FILE, 'utf8'))); } catch (e) {}
for (const e of Object.values(POSTED)) if (e && e.sentLive) { const k = optKey(e); if (k) TOLD.add(k); }
const saveTold = () => { try { fs.writeFileSync(TOLD_FILE, JSON.stringify([...TOLD])); } catch (e) {} };
function optKey(m) { return String((m && (m.phone || m.jid)) || '').replace(/\D/g, '').slice(-9) || ''; }
function isOptedOut(m) { const k = optKey(m); return !!k && OPTOUT.has(k); }
function rememberPosted(post, msg, cluster) {
  try {
    const src = (cluster && cluster.kind === 'combined') ? cluster.q : msg;
    if (!src || !src.jid || src.fromMe) return;
    POSTED[post.id] = { jid: src.jid, phone: src.phone || '', name: src.sender || '', chat: src.chat || '',
      title: post.title || '', ts: Date.now(), public: post.status === 'public', notified: false };
    savePosted();
  } catch (e) {}
}
// Earlier posts that went out without a contact, whose poster we can now put
// a number to (the member list arrived later): tell the site the number.
async function backfillContacts() {
  let n = 0;
  for (const [id, e] of Object.entries(POSTED)) {
    if (e.contactDone) continue;
    let phone = e.phone || '';
    if (!phone && /@lid$/i.test(String(e.jid || ''))) phone = phoneForLid(e.jid);
    const pname = (e.name && e.name !== 'Member') ? e.name : '';
    if (!phone && !pname) continue;
    if (!phone && e.nameSent) continue;
    if (phone) e.phone = phone;
    try {
      await heldFirst(id);
      const r = await fetch(INGEST_URL + '?file=updates', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY },
        body: JSON.stringify({ file: 'updates', action: 'contact', id, phone, name: pname }) });
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) { if (phone) e.contactDone = true; else e.nameSent = true; if (j.changed) n++; }
    } catch (err) {}
  }
  savePosted();
  if (n) log('📞 contact number filled in on ' + n + ' earlier post(s)');
}
function israelHour() {
  try { return Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: 'numeric', hour12: false }).format(new Date())); }
  catch (e) { return new Date().getHours(); }
}
function todayKey() { try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date()); } catch (e) { return new Date().toISOString().slice(0, 10); } }
let NOTIFY_STATE = { day: '', sent: 0, people: {} };
// The note itself (Miriam's wording, 10 Sep 2026). Three words is enough for
// the person to recognise their own message without repeating it back at them.
const NOTE_STOP = new Set(['a', 'an', 'the', 'for', 'to', 'in', 'of', 'and', 'my', 'our', 'is', 'are', 'on', 'at', 'with', 'looking', 'wanted', 'available', 'avail']);
const NOTE_TAIL = new Set(['term', 'avail', 'available', 'needed', 'urgent', 'asap', 'now', 'please', 'pls', 'here', 'new']);
function threeWords(entry) {
  const raw = String(entry.title || entry.memo || '')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, ' ')
    .replace(/[*_~`"'()\[\]{}<>|]/g, ' ')
    .replace(/[.,;:!?\/\\-]+/g, ' ')
    .replace(/\s+/g, ' ').trim();
  // the two shapes that come up over and over, said the way a person would
  const bd = raw.match(/(\d+)\s*(?:bdrm|bdr|bedroom|bed|br)\b/i);
  if (bd) return bd[1] + ' bedroom apartment';
  const term = raw.match(/\b(short|long)\s*[- ]?\s*term\b/i);
  if (term) return term[1].toLowerCase() + ' term rental';
  let w = raw.split(' ').filter(Boolean);
  while (w.length && NOTE_STOP.has(w[0].toLowerCase())) w.shift();
  w = w.slice(0, 3);
  while (w.length && (NOTE_STOP.has(w[w.length - 1].toLowerCase()) || NOTE_TAIL.has(w[w.length - 1].toLowerCase()))) w.pop();
  return w.join(' ').toLowerCase();
}
function noteText(entry, postId) {
  const link = SITE + '/israel/#post/up_' + postId;
  const what = threeWords(entry);
  return 'hi, I just posted your message about your ' + (what || 'message')
    + ' here so more people can see it. feel free to add info;)\n' + link;
}
// A poster hears about her matches instead (Miriam, 22 Sep 2026): the people
// looking for what she offers, or the posts answering what she asked for —
// rentals, jobs, anything — from posts at most three days old. No match: the
// plain note.
async function rentalNoteOrPlain(e, postId) {
  try {
    const RM = require('./scripts/rental-match.js');
    const item = (global._updItems || {})[String(postId)];
    if (item) {
      const recent = await RM.fetchRecent(SITE);
      const m = RM.findMatches(Object.assign({}, item, { _kind: 'up' }), recent);
      if (m.length) { log('🤝 ' + m.length + ' match(es) for "' + String(item.title || '').slice(0, 40) + '"'); return RM.message(item, m, SITE); }
    }
  } catch (err) { log('🤝 matches: ' + (err && err.message)); }
  return noteText(e, postId);
}
let _notifyBusy = false, _lastUpdSha = '';
// what the site says about each post: status, whether Miriam pressed 📣, and
// (since 5 Oct 2026) a "someone replied" note she asked the bridge to send
async function refreshUpdInfo() {
  try {
    const mr = await fetch(SITE + '/api/live-data?type=meta'); const meta = mr.ok ? await mr.json() : {};
    if (meta.updates && meta.updates !== _lastUpdSha) {
      // only what changed since the last look (the whole 2 MB file was being pulled on every round — Miriam, 30 Sep 2026)
      const haveAll = global._updItems && Object.keys(global._updItems).length && global._updSince;
      // the whole list, queue included: a reply note can go to a post still waiting for review (Miriam, 6 Oct 2026)
      const r = await fetch(SITE + '/api/live-data?type=updates&queue=1' + (haveAll ? '&since=' + (global._updSince - 90000) : ''));
      if (r.ok) { const j = await r.json();
        if (j && j.delta && haveAll) { for (const u of (j.items || [])) { global._updInfo[String(u.id)] = { status: u.status, notify: u.notify, notified: u.notified }; global._updItems[String(u.id)] = u; }
          if (typeof j.count === 'number' && j.count !== Object.keys(global._updItems).length) { global._updSince = 0; }   // something was removed: the whole file next round
          else { global._updSince = j.now || Date.now(); _lastUpdSha = meta.updates; } }
        else if (Array.isArray(j)) { _lastUpdSha = meta.updates; global._updInfo = {}; global._updItems = {}; for (const u of j) { global._updInfo[String(u.id)] = { status: u.status, notify: u.notify, notified: u.notified }; global._updItems[String(u.id)] = u; } global._updSince = Date.now(); } }
    }
  } catch (e) {}
  return global._updInfo || {};
}
// Miriam pressed "Notify poster — they got a reply" inside a post: the site
// stored the note (replyNote) and we send it from her number, right away,
// whatever the hour, the daily limit or the one-note-per-person rule — she
// asked for this one herself. replyNoted marks it done on the site.
let _replyBusy = false;
async function replyNotes() {
  if (_replyBusy || SH.quiet('reply notes')) return; _replyBusy = true;
  try {
    await refreshUpdInfo();
    const items = Object.values(global._updItems || {}).filter((u) => u && u.replyNote && !u.replyNoted);
    if (!items.length) return;
    const sock = global._sock; if (!sock) { log('📲 reply note: ' + items.length + ' waiting, WhatsApp not connected yet'); return; }
    for (const u of items) {
      const id = String(u.id);
      const e = POSTED[id] || {};
      let jid = e.jid || '';
      if (!jid) { let d = String(u.contactPhone || e.phone || '').replace(/\D/g, ''); if (d.startsWith('0')) d = '972' + d.slice(1); if (d.length >= 11 && d.length <= 13) jid = d + '@s.whatsapp.net'; }
      const mark = async (patch) => { try { await heldFirst(id); await fetch(INGEST_URL, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY }, body: JSON.stringify({ file: 'updates', id, patch }) }); } catch (err) {} };
      if (!jid) { log('📲 reply note: no number on ' + id + ' — skipped'); u.replyNoted = Date.now(); await mark({ replyNoted: u.replyNoted }); continue; }
      const who = optKey({ jid }); if (who && OPTOUT.has(who)) { log('📲 reply note: ' + who + ' opted out — skipped'); u.replyNoted = Date.now(); await mark({ replyNoted: u.replyNoted }); continue; }
      // never twice: whoever the site ever wrote to, from any button, is not written to again (Miriam, 26 Oct 2026)
      try { if (SL && await SL.contactedHas(jid.split('@')[0])) { log('📲 reply note: ' + jid.split('@')[0] + ' was written to before — skipped'); u.replyNoted = Date.now(); await mark({ replyNoted: u.replyNoted }); continue; } } catch (err) {}
      if (SL && SL.sendAllowed) { const why = SL.sendAllowed(); if (why) { SL.paceLog(why, 'reply notes'); break; } }   // one at a time, the rest next round
      try { if (SL && SL.sendDone) SL.sendDone(); await sock.sendMessage(jid, { text: String(u.replyNote) }); log('📲 reply note → ' + jid.split('@')[0] + ': "' + String(u.title || '').slice(0, 50) + '"'); try { if (SL) SL.contactedAdd(jid.split('@')[0], 'reply', id); } catch (err) {} }
      catch (err) { log('📲 reply note failed → ' + jid.split('@')[0] + ': ' + (err && err.message)); u._replyTries = (u._replyTries || 0) + 1; if (u._replyTries >= 3) { u.replyNoted = Date.now(); await mark({ replyNoted: u.replyNoted }); } continue; }
      u.replyNoted = Date.now(); await mark({ replyNoted: u.replyNoted });
    }
  } catch (e) { log('📲 reply note: ' + (e && e.message)); }
  finally { _replyBusy = false; }
}
setInterval(replyNotes, 90 * 1000);
setTimeout(replyNotes, 60 * 1000);

async function notifyPosters() {
  if (NOTIFY_MODE === 'off' || _notifyBusy || SH.quiet('poster notes')) return;
  _notifyBusy = true;
  try {
    const day = todayKey();
    if (NOTIFY_STATE.day !== day) NOTIFY_STATE = { day, sent: 0, people: {} };
    // still to do: never told, or only "told" in a dry run (the site is the
    // source of truth — a post Miriam flagged that the site never saw notified)
    const pending = Object.entries(POSTED).filter(([, e]) => e.jid && (!e.notified || (!e.sentLive && !e.skipped)));
    if (!pending.length) return;
    const info = await refreshUpdInfo();
    const hour = israelHour();
    const flaggedN = pending.filter(([id]) => info[String(id)] && info[String(id)].notify && !info[String(id)].notified).length;
    const sig = pending.length + '/' + flaggedN + '/' + NOTIFY_MODE + '/' + Object.keys(info).length;
    if (sig !== global._notifySig) { global._notifySig = sig; log('📣 notify check: ' + pending.length + ' remembered post(s) still to tell, ' + flaggedN + ' flagged on the site (site list: ' + Object.keys(info).length + ' items) · ' + hour + ':00 Israel'); }
    if (hour < NOTIFY_FROM || hour >= NOTIFY_TO) return;
    for (const [postId, e] of pending) {
      const u = info[String(postId)];
      if (u && u.notified) { e.notified = true; e.sentLive = true; e.notifiedAt = u.notified; continue; }   // the site already knows
      const flagged = !!(u && u.notify);
      if (e.notified && !flagged) continue;   // marked in an earlier dry run and not flagged: nothing to do
      const isPublic = e.public || (u && u.status === 'public');
      if (!flagged && !(NOTIFY_AUTO && isPublic)) continue;
      if (NOTIFY_STATE.sent >= NOTIFY_DAILY) { log('📣 notify: daily limit reached (' + NOTIFY_DAILY + ')'); return; }
      const who = optKey(e);
      if (!who) { e.notified = true; e.skipped = 'no number'; continue; }
      if (OPTOUT.has(who)) { e.notified = true; e.skipped = 'opted out'; continue; }
      if (MY_NUMBERS.some(n => n.endsWith(who) || who.endsWith(n.slice(-9)))) { e.notified = true; e.skipped = 'own number'; continue; }
      // one note per person, ever (Miriam, 8 Sep 2026): whoever was already
      // told about one post is never messaged about another
      if (NOTIFY_STATE.people[who] || TOLD.has(who)) { e.notified = true; e.skipped = 'already told'; continue; }
      // …and whoever the site itself ever wrote to, from any button (Miriam, 22 Oct 2026: never twice)
      try { if (SL && await SL.contactedHas(who)) { e.notified = true; e.skipped = 'contacted before'; continue; } } catch (err) {}
      const text = await rentalNoteOrPlain(e, postId);
      if (NOTIFY_MODE === 'dry') {
        // a rehearsal: say what would go, once, and leave the post waiting for live mode
        if (!e.dryLogged) { e.dryLogged = true; savePosted(); log('📣 notify (dry run, NOT sent) → ' + (e.phone || e.jid) + ' [' + (e.name || '?') + ']: ' + text.replace(/\n/g, ' / ').slice(0, 220)); }
        continue;
      } else {
        const sock = global._sock;
        if (!sock) return;
        if (SL && SL.sendAllowed) { const why = SL.sendAllowed(); if (why) { SL.paceLog(why, 'poster notes'); return; } }   // one at a time, the rest next round
        try { if (SL && SL.sendDone) SL.sendDone(); await sock.sendMessage(e.jid, { text }); log('📣 notify → ' + (e.phone || e.jid) + ' [' + (e.name || '?') + ']: "' + e.title.slice(0, 50) + '"'); }
        catch (err) { log('📣 notify failed → ' + (e.phone || e.jid) + ': ' + (err && err.message)); e.tries = (e.tries || 0) + 1; if (e.tries >= 3) e.notified = true; continue; }
      }
      e.notified = true; e.sentLive = true; e.notifiedAt = Date.now(); NOTIFY_STATE.sent++; NOTIFY_STATE.people[who] = true;
      TOLD.add(who); saveTold();
      try { if (SL && NOTIFY_MODE === 'live') SL.contactedAdd(who, 'notify', postId); } catch (err) {}
      savePosted();
      if (NOTIFY_MODE === 'live') {
        try { await heldFirst(postId); await fetch(INGEST_URL, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY },
          body: JSON.stringify({ file: 'updates', id: String(postId), patch: { notified: e.notifiedAt } }) }); } catch (err) {}
      }
      await new Promise(r => setTimeout(r, 60000 + Math.floor(Math.random() * 90000)));   // 60–150 s between notes
    }
    savePosted();
  } catch (e) { log('📣 notify: ' + (e && e.message)); }
  finally { _notifyBusy = false; }
}
setInterval(notifyPosters, 3 * 60 * 1000);
setTimeout(notifyPosters, 45 * 1000);
log('📣 poster notes: ' + NOTIFY_MODE + (NOTIFY_MODE !== 'off' ? ' · ' + (NOTIFY_AUTO ? 'every public post' : 'only posts flagged with 📣 on the site') + ' · max ' + NOTIFY_DAILY + '/day · ' + NOTIFY_FROM + ':00–' + NOTIFY_TO + ':00 Israel time' : ' (NOTIFY_MODE=dry to rehearse, live to send)'));

// ── Buffering: collect per-chat, flush every FLUSH_MINUTES ───────────────────
const buffers = new Map(); // chatName → msgs[]
// ── Self-update ──────────────────────────────────────────────────────────────
// Every 10 minutes the bridge looks at its own newest version on GitHub. When
// it differs, it checks that the new file parses, keeps a copy of the current
// one (bridge.prev.js), swaps, flushes what it holds and exits -- pm2 brings
// it straight back up on the new code. package.json changes trigger npm
// install first. This is what lets fixes land without anyone typing on the
// droplet.
const SELF_RAW = 'https://raw.githubusercontent.com/mpfed6556/chutznik-collectors/main/';
let _updating = false;
// the helper files that ride along with bridge.js (the daily sheet, its fonts)
const EXTRA_FILES = ['scripts/shabbos.js', 'scripts/signup-confirm.js', 'scripts/signup-domains.json', 'scripts/shul-times.js', 'scripts/site-link.js', 'scripts/site-watch.js', 'scripts/romema-map.js', 'scripts/ml-footprints.js', 'scripts/post-geo.js', 'scripts/special-places.js', 'scripts/mag-render.js', 'scripts/ocr-sweep.js', 'scripts/milestones.js', 'scripts/milestones-pdf.js', 'scripts/cvc-sync.js', 'scripts/bizlist.js', 'scripts/rental-match.js', 'scripts/events-lib.js', 'scripts/today-pdf.js', 'scripts/rentals-pdf.js', 'scripts/events-sync.js', 'scripts/jerusaguide-mail.js', 'fonts/DejaVuSans.ttf', 'fonts/DejaVuSans-Bold.ttf', 'fonts/logo.png', 'fonts/lady.png',
  'fonts/PlayfairDisplay-Bold.ttf', 'fonts/PlayfairDisplay-Regular.ttf', 'fonts/Lora-Regular.ttf', 'fonts/Lora-Bold.ttf', 'fonts/FrankRuhlLibre-Bold.ttf',
  'fonts/bg-base.png', 'fonts/bg-top.png', 'fonts/bg-bot.png',
  'fonts/bg2-base.png', 'fonts/bg2-tl.png', 'fonts/bg2-tr.png', 'fonts/bg2-bot.png'];
// helper modules the bridge holds in memory: a new copy on disk does nothing until a restart
// (13 Oct 2026: the jerusaguide rules were updated three times on disk and the old ones kept running)
const LOADED_HELPERS = /shabbos\.js|signup-confirm\.js|shul-times\.js|site-link\.js|site-watch\.js|romema-map\.js|ml-footprints\.js|post-geo\.js|special-places\.js|mag-render\.js|ocr-sweep\.js|jerusaguide-mail\.js|rental-match\.js|events-lib\.js|events-sync\.js|milestones(?:-pdf)?\.js|cvc-sync\.js|bizlist\.js|today-pdf\.js|rentals-pdf\.js$/;
async function syncExtras() {
  let n = 0, reload = [];
  for (const rel of EXTRA_FILES) {
    try {
      const dst = path.join(__dirname, rel);
      const bin = /\.(ttf|png|jpg|webp)$/i.test(rel);
      if (bin && fs.existsSync(dst)) continue;                       // binaries: fetched once
      const r = await fetch(SELF_RAW + rel + '?t=' + Date.now(), { headers: { 'Cache-Control': 'no-cache' } });
      if (!r.ok) continue;
      const buf = Buffer.from(await r.arrayBuffer());
      if (!buf.length) continue;
      if (!bin && fs.existsSync(dst) && fs.readFileSync(dst).equals(buf)) continue;
      if (!bin && /\.js$/.test(rel)) {
        const tmp = dst.replace(/\.js$/, '') + '.next.js';   // keep the .js so `node --check` reads it as a script
        fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(tmp, buf);
        try { require('child_process').execFileSync(process.execPath, ['--check', tmp], { stdio: 'ignore' }); } catch (e) { try { fs.unlinkSync(tmp); } catch (e2) {} continue; }
        fs.renameSync(tmp, dst);
        if (LOADED_HELPERS.test(rel) && require.cache[require.resolve(dst)]) reload.push(rel);
      } else { fs.mkdirSync(path.dirname(dst), { recursive: true }); fs.writeFileSync(dst, buf); }
      n++;
      if (/events-sync/.test(rel)) setTimeout(() => { try { eventsRound(); } catch (e) {} }, 5000);   // a new collector runs at once
    } catch (e) {}
  }
  if (n) log('⬆️  ' + n + ' helper file(s) updated');
  if (reload.length) { log('⬆️  ' + reload.join(', ') + ' changed and is already loaded — restarting'); try { await flush(); } catch (e) {} setTimeout(() => process.exit(0), 1500); }
}
async function selfUpdate() {
  if (global._qrMode) return;   // never restart under her hands while she is scanning the QR
  if (_updating) return; _updating = true;
  try {
    try { await syncExtras(); } catch (e) {}
    const r = await fetch(SELF_RAW + 'bridge.js?t=' + Date.now(), { headers: { 'Cache-Control': 'no-cache' } });
    if (!r.ok) return;
    const code = await r.text();
    if (code.length < 20000 || !/^\/\/|^'use strict'|^const |^#!/.test(code)) return;
    const cur = fs.readFileSync(__filename, 'utf8');
    if (code === cur) return;
    const hash = require('crypto').createHash('sha256').update(code).digest('hex');
    const verFile = path.join(__dirname, 'self-version.txt');
    let applied = ''; try { applied = fs.readFileSync(verFile, 'utf8').trim(); } catch (e) {}
    if (applied === hash) return;   // this very version was already applied: not a new one, no restart (7 Oct 2026: the bridge was restarting every ten minutes)
    fs.writeFileSync(verFile, hash);
    const tmp = path.join(__dirname, 'bridge.next.js');
    fs.writeFileSync(tmp, code);
    try { require('child_process').execFileSync(process.execPath, ['--check', tmp], { stdio: 'ignore' }); }
    catch (e) { log('⬆️  update skipped: the new bridge.js does not parse'); try { fs.unlinkSync(tmp); } catch (e2) {} return; }
    // dependencies, if they changed
    try {
      const pr = await fetch(SELF_RAW + 'package.json?t=' + Date.now());
      if (pr.ok) {
        const pkg = await pr.text();
        const mine = fs.existsSync(path.join(__dirname, 'package.json')) ? fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8') : '';
        if (pkg.trim() && pkg !== mine) {
          fs.writeFileSync(path.join(__dirname, 'package.json'), pkg);
          log('⬆️  package.json changed — npm install');
          try { require('child_process').execSync('npm install --omit=dev --no-audit --no-fund', { cwd: __dirname, stdio: 'ignore', timeout: 180000 }); } catch (e) { log('npm install failed: ' + (e && e.message)); }
        }
      }
    } catch (e) {}
    try { fs.copyFileSync(__filename, path.join(__dirname, 'bridge.prev.js')); } catch (e) {}
    fs.renameSync(tmp, __filename);
    log('⬆️  new bridge version downloaded — restarting');
    try { await flush(); } catch (e) {}
    setTimeout(() => process.exit(0), 1500);
  } catch (e) {} finally { _updating = false; }
}
setInterval(selfUpdate, 10 * 60 * 1000);
setTimeout(selfUpdate, 90 * 1000);
// a dependency added since the last install (pdf-parse, 5 Oct 2026): install it once, in the background
setTimeout(() => { try { require.resolve('pdf-parse'); } catch (e) {
  log('📦 pdf-parse not installed — npm install');
  try { require('child_process').execSync('npm install --omit=dev --no-audit --no-fund', { cwd: __dirname, stdio: 'ignore', timeout: 180000 }); log('📦 npm install done'); } catch (e2) { log('📦 npm install failed: ' + (e2 && e2.message)); }
} }, 30 * 1000);

// ── Status heartbeat ─────────────────────────────────────────────────────────
// Every 10 minutes the last log lines and a few counters go to the site's data
// store (bridge-status.json on the data branch), so the bridge can be checked
// without logging in to the droplet.
function logKeep(s) { LOG_RING.push(new Date().toISOString().slice(11, 19) + ' ' + s); if (LOG_RING.length > 120) LOG_RING.shift(); }
// the pairing code to the owners, through the site's mailer
// after a logout: one email, then quiet — the site's watchdog reminds every six hours on its own
async function emailLoggedOutOnce() {
  const f = path.join(__dirname, 'pair-state.json'); let st = {}; try { st = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch (e) {}
  const outAt = global._loggedOut || Date.now();
  if (st.loggedOutAt && Math.abs(st.loggedOutAt - outAt) < 60000 && st.emailedAt) return;   // this logout was already announced (a restart does not announce it again)
  try { fs.writeFileSync(f, JSON.stringify({ loggedOutAt: outAt, emailedAt: Date.now() })); } catch (e) {}
  const to = String(process.env.OWNER_EMAILS || 'mpfederman@gmail.com,miriam@chutznik.org').split(',').map((x) => x.trim()).filter(Boolean);
  const when = new Date(outAt).toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem' });
  const body = 'WhatsApp logged the Chutznik bridge out (' + when + ' Israel time). Nothing comes in from the groups until it is linked again.\n\n'
    + 'To link it, from your phone:\n  1. Open the admin: https://chutznik.org/admin → the WhatsApp bridge tile → "Get a pairing code". The code appears on the tile within a minute and is good for about two minutes; a fresh one follows on its own for ten minutes.\n'
    + '  2. WhatsApp → Settings → Linked devices → Link a device → "Link with phone number instead" → type the code.\n\n'
    + 'This is the only email about it; the watchdog reminds you every six hours while the feed stays down.\n— Chutznik';
  try {
    const r = await fetch(SITE + '/api/send-email', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY, 'User-Agent': 'chutznik-bridge' }, body: JSON.stringify({ type: 'custom', to, subject: '⚠️ Chutznik: WhatsApp logged the bridge out — link it again from the admin', body }) });
    log('✉️ logged-out note ' + (r.ok ? 'emailed to ' + to.join(', ') : 'failed (' + r.status + ')'));
  } catch (e) { log('✉️ logged-out note failed: ' + (e && e.message)); }
}
// WhatsApp refusing the account (403): one alarm per spell, phone + email through the site (a restart does not ring again)
async function alarmRefusedOnce(why, code) {
  const f = path.join(__dirname, 'refused-state.json'); let st = {}; try { st = JSON.parse(fs.readFileSync(f, 'utf8')) || {}; } catch (e) {}
  if (st.alarmedAt && Date.now() - st.alarmedAt < 12 * 3600e3) return;
  try { fs.writeFileSync(f, JSON.stringify(Object.assign({}, st, { alarmedAt: Date.now() }))); } catch (e) {}
  const to = String(process.env.OWNER_EMAILS || 'mpfederman@gmail.com,miriam@chutznik.org').split(',').map((x) => x.trim()).filter(Boolean);
  const when = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem' });
  const body = (why || 'WhatsApp refused the Chutznik bridge') + ' (' + (code || 403) + ') at ' + when + ' Israel time. ' + (Number(code) === 440 ? 'The same link was opened somewhere else, so the bridge stepped back instead of fighting over it.' : 'That usually means WhatsApp has restricted the account.') + ' Nothing comes in from the groups, and nothing is sent.\n\n'
    + 'Open WhatsApp on the phone with the bridge\'s number. If it says the account cannot use WhatsApp, tap Request review.\n\nThe bridge has STOPPED and will not try again by itself. When WhatsApp on the phone is working normally, open the admin → the WhatsApp bridge tile → "Try to connect once".\n— Chutznik';
  try {
    const r = await fetch(SITE + '/api/send-email', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY, 'User-Agent': 'chutznik-bridge' }, body: JSON.stringify({ type: 'custom', to, subject: '⛔ WhatsApp is refusing the Chutznik bridge', body, whatsappAlert: true }), signal: AbortSignal.timeout(20000) });
    log('🚨 refused alarm ' + (r.ok ? 'sent (phone + email)' : 'failed (' + r.status + ')'));
  } catch (e) { log('🚨 refused alarm failed: ' + (e && e.message)); }
}
// once let in again, the next refusal rings again
function refusedClear() { try { fs.unlinkSync(path.join(__dirname, 'refused-state.json')); } catch (e) {} }
// ── WhatsApp pushing the bridge away (Miriam, 26 Nov 2026: "if it looks like it's locking you out don't relink on your own!").
//    A refusal (403 and its like) or a session taken over stops the bridge dead: one alarm to her phone and email, the reason on
//    the admin's tile, and no further attempt — not after a wait, not after a restart, not after an update — until she presses
//    "Try to connect once" on the tile (WA_RETRY in the site settings). The stop is kept on disk so a restart respects it.
const REFUSED_FILE = path.join(__dirname, 'refused-state.json');
function refusedState() { try { return JSON.parse(fs.readFileSync(REFUSED_FILE, 'utf8')) || {}; } catch (e) { return {}; } }
function stopRefused(code, why) {
  // at the console, linking by QR: say it there and end — she is watching, and nothing may loop
  if (global._qrMode) { console.log('\n⛔ ' + why + ' (' + code + '). Stopped. Do not try again now: open WhatsApp on the phone, check that the account is working normally, and tell Claude what it shows.\n'); setTimeout(() => process.exit(1), 1500); return; }
  global._sock = null; global._f403 = (global._f403 || 0) + 1; if (!global._f403At) global._f403At = Date.now(); global._stopWhy = why; global._stopCode = code;
  try { fs.writeFileSync(REFUSED_FILE, JSON.stringify(Object.assign({}, refusedState(), { stoppedAt: global._f403At, code, why }))); } catch (e) {}
  alarmRefusedOnce(why, code).catch(() => {});
  log('⛔ ' + why + ' (' + code + '). The bridge has stopped and will NOT try again by itself — it waits for "Try to connect once" on the admin\'s bridge tile.');
  try { sendStatus(); } catch (e) {}
  retryIdle();
}
function retryIdle() {
  if (global._retryIdleTimer) return;
  global._retryIdleTimer = setInterval(async () => {
    try {
      const r = await fetch(SITE + '/api/live-data?type=settings&t=' + Date.now(), { signal: AbortSignal.timeout(15000) }); if (!r.ok) return;
      const j = await r.json(); const at = Number(j && j.WA_RETRY) || 0;
      if (!at || at === (global._retryHandled || 0) || at < (global._f403At || 0) || Date.now() - at > 30 * 60000) return;   // only a press made after the stop, and a fresh one
      global._retryHandled = at; clearInterval(global._retryIdleTimer); global._retryIdleTimer = null;
      try { const st = refusedState(); delete st.stoppedAt; fs.writeFileSync(REFUSED_FILE, JSON.stringify(st)); } catch (e) {}
      log('🔄 "Try to connect once" pressed in the admin — one attempt now');
      start();
    } catch (e) {}
  }, 30 * 1000);
}
// while logged out: every 20 s, is there a fresh PAIR_NOW on the site? (the admin's bridge tile writes it)
function pairIdle() {
  if (global._pairIdleTimer) return;
  global._pairIdleTimer = setInterval(async () => {
    try {
      const r = await fetch(SITE + '/api/live-data?type=settings&t=' + Date.now(), { signal: AbortSignal.timeout(15000) }); if (!r.ok) return;
      const j = await r.json(); const at = Number(j && j.PAIR_NOW) || Date.parse(String(j && j.PAIR_NOW || '')) || 0;
      if (!at || at === (global._pairHandled || 0) || Date.now() - at > 15 * 60000) return;
      global._pairHandled = at; global._pairUntil = Date.now() + 10 * 60000; global._pairCount = 0;
      // the number to link comes with the request (Miriam, 27 Oct 2026: "I'm not using my own number") — a new account, not the old one
      { const want = String(j.PAIR_PHONE || '').replace(/\D/g, ''); if (want.length >= 10 && want.length <= 15) { global._pairPhoneReq = want; log('🔗 linking +' + want.slice(0, -4).replace(/\d/g, '•') + want.slice(-4)); } }
      log('🔗 pairing requested from the admin — asking WhatsApp for a code');
      pairIdleStop(); start();
    } catch (e) {}
  }, 20 * 1000);
}
function pairIdleStop() { if (global._pairIdleTimer) { clearInterval(global._pairIdleTimer); global._pairIdleTimer = null; } }
async function emailPairingCode(code, phone) {
  const to = String(process.env.OWNER_EMAILS || 'mpfederman@gmail.com,miriam@chutznik.org').split(',').map((x) => x.trim()).filter(Boolean);
  const body = 'WhatsApp logged the Chutznik bridge out (' + new Date(global._loggedOut || Date.now()).toLocaleString('en-GB', { timeZone: 'Asia/Jerusalem' }) + ' Israel time). Nothing comes in from the groups until it is linked again.\n\n'
    + 'Link it again from your phone, no computer needed:\n  1. WhatsApp → Settings → Linked devices → Link a device\n  2. Tap "Link with phone number instead"\n  3. Type this code:   ' + code + '\n\n'
    + 'The code is for +' + phone + ' and works for a few minutes. If it has expired, wait for the next email — a fresh code comes every ten minutes, up to six times, then stop and tell Claude.\n\n'
    + 'Why this happens: WhatsApp drops a linked device when many notes go to numbers that never wrote to it. The bridge now sends at most one note every few minutes.\n— Chutznik';
  try {
    const r = await fetch(SITE + '/api/send-email', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY, 'User-Agent': 'chutznik-bridge' }, body: JSON.stringify({ type: 'custom', to, subject: '📱 Link the Chutznik bridge again — code ' + code, body }), signal: AbortSignal.timeout(30000) });
    log('🔗 pairing code ' + code + (r.ok ? ' emailed to ' + to.join(', ') : ' — email failed (' + r.status + ')'));
  } catch (e) { log('🔗 pairing code email failed: ' + (e && e.message)); }
}
async function sendStatus() {
  try {
    const status = {
      node: process.version, at: new Date().toISOString(), version: (fs.statSync(__filename).mtime || '').toString(), pid: process.pid, up: Math.round(process.uptime()),
      connected: !!(global._sock && global._sock.user), refused: global._f403At ? { since: new Date(global._f403At).toISOString(), times: global._f403 || 0, stopped: true, why: global._stopWhy || '', code: global._stopCode || 0 } : null, receiveOnly: RECEIVE_ONLY, loggedOut: global._loggedOut ? new Date(global._loggedOut).toISOString() : null, pairing: global._pairCount || 0, pairCode: global._pairCode || null, pairCodeAt: global._pairCodeAt || 0, pairUntil: global._pairUntil || 0, me: global._sock && global._sock.user ? String(global._sock.user.id || '').split(':')[0] : '',
      lids: Object.keys(LIDS).length, seen: SEEN.size, posted: Object.keys(POSTED).length, notifyMode: NOTIFY_MODE, waSend: RECEIVE_ONLY ? 'off' : global._waSendOn ? 'on' : (global._waCommentsOn ? 'comments' : 'off'),
      log: LOG_RING.slice(-80),
      wa: waReport(),
      events: global._eventsReport || null,
      jerusaguide: global._jgReport || null,
      signups: global._signupReport || null,
      link: (SL && SL.report) ? SL.report() : null,
      ocr: (OS && OS.report) ? OS.report() : null,
    };
    await fetch(INGEST_URL + '?file=updates', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY },
      body: JSON.stringify({ file: 'updates', action: 'status', status }) });
  } catch (e) {}
}
setInterval(sendStatus, 10 * 60 * 1000);
setTimeout(sendStatus, 30 * 1000);

// ── "TODAY in Jerusalem" — the day's events as a clickable PDF, to Miriam's
//    own WhatsApp each morning there are more than 3 (Miriam, 8 Sep 2026).
//    She posts it on her status; every event has a Read-more button.
const TODAY_FILE = path.join(__dirname, 'today-sent.json');
const TODAY_MIN_EVENTS = Number(process.env.TODAY_MIN_EVENTS || 1);   // every morning there's anything on (was 4 — Miriam, 14 Sep 2026)
const TODAY_HOUR = Number(process.env.TODAY_HOUR || 7);              // from 7:00 Israel time
let _todayBusy = false;
async function todaySheet() {
  if (_todayBusy) return; _todayBusy = true;
  try {
    const day = todayKey();
    let sent = {}; try { sent = JSON.parse(fs.readFileSync(TODAY_FILE, 'utf8')) || {}; } catch (e) {}
    if (sent[day]) return;
    const hour = israelHour();
    if (hour < TODAY_HOUR || hour >= 13) return;          // mornings only; after 13:00 the day is half gone
    if (SH.quiet('the TODAY sheet')) return;
    const sock = global._sock; if (!sock || !sock.user) return;
    const T = require('./scripts/today-pdf.js');
    const { events, pdf, png } = await T.makeTodaySheet(SITE);
    if (events.length < TODAY_MIN_EVENTS) { if (!sent['_checked_' + day]) { log('📅 today: ' + events.length + ' event(s) — under ' + TODAY_MIN_EVENTS + ', no sheet'); sent['_checked_' + day] = true; fs.writeFileSync(TODAY_FILE, JSON.stringify(sent)); } return; }
    if (!pdf) return;
    const me = String(sock.user.id || '').split(':')[0].split('@')[0];
    const to = (global._todayTo && global._todayTo.length) ? global._todayTo : [MY_NUMBERS[0] || me];
    const nice = new Date().toLocaleDateString('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'long', month: 'long', day: 'numeric' });
    const okTo = [];
    for (const num of to) {
      const jid = num + '@s.whatsapp.net';
      try {
        await Promise.race([
          sock.sendMessage(jid, { document: pdf, mimetype: 'application/pdf', fileName: 'Today-in-Jerusalem-' + day + '.pdf',
            caption: '📅 *TODAY in Jerusalem* — ' + nice + '\n' + events.length + ' events, each with a Read-more button to its post. Ready for your status — powered by chutznik.org' }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('send timed out')), 90000)),
        ]);
        // the picture too, ready to post as a status (29 Oct 2026: the new status-size design)
        if (png) { try { await sock.sendMessage(jid, { image: png, mimetype: 'image/png', caption: '📅 Today in Jerusalem — for your status' }); } catch (e) {} }
        okTo.push(num);
      } catch (e) { log('📅 today sheet to ' + num + ' failed: ' + (e && e.message)); }
      await new Promise((r) => setTimeout(r, 4000));
    }
    if (!okTo.length) return;
    sent[day] = Date.now(); for (const k of Object.keys(sent)) if (k.startsWith('_checked_')) delete sent[k];
    fs.writeFileSync(TODAY_FILE, JSON.stringify(sent));
    log('📅 today sheet sent to ' + okTo.join(', ') + ' (' + events.length + ' events)');
  } catch (e) { log('📅 today sheet: ' + (e && e.message)); }
  finally { _todayBusy = false; }
}
setInterval(todaySheet, 15 * 60 * 1000);
setTimeout(todaySheet, 90 * 1000);

// ── The daily RENTALS sheet (Miriam, 20 Sep 2026): the same stationery as the
//    TODAY sheet, one card per rental that went public in the last day, each
//    linking to its post. Mornings, once a day, to RENTALS_TO (else TODAY_TO).
const RENTALS_FILE = path.join(__dirname, 'rentals-sent.json');
const RENTALS_HOUR = Number(process.env.RENTALS_HOUR || 8);
let _rentalsBusy = false;
async function rentalsSheet() {
  if (_rentalsBusy) return; _rentalsBusy = true;
  try {
    const day = todayKey();
    let sent = {}; try { sent = JSON.parse(fs.readFileSync(RENTALS_FILE, 'utf8')) || {}; } catch (e) {}
    if (sent[day]) return;
    const hour = israelHour();
    if (hour < RENTALS_HOUR || hour >= 14) return;
    if (SH.quiet('the rentals sheet')) return;
    const sock = global._sock; if (!sock || !sock.user) return;
    const R = require('./scripts/rentals-pdf.js');
    const { offers, wanted, pdf } = await R.makeRentalsSheet(SITE);
    if (!pdf) { if (!sent['_checked_' + day]) { log('🔑 rentals: nothing new today — no sheet'); sent['_checked_' + day] = true; fs.writeFileSync(RENTALS_FILE, JSON.stringify(sent)); } return; }
    const me = String(sock.user.id || '').split(':')[0].split('@')[0];
    const to = (global._rentalsTo && global._rentalsTo.length) ? global._rentalsTo : ((global._todayTo && global._todayTo.length) ? global._todayTo : [MY_NUMBERS[0] || me]);
    const nice = new Date().toLocaleDateString('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'long', month: 'long', day: 'numeric' });
    const okTo = [];
    for (const num of to) {
      const jid = num + '@s.whatsapp.net';
      try {
        await Promise.race([
          sock.sendMessage(jid, { document: pdf, mimetype: 'application/pdf', fileName: 'Rentals-in-Jerusalem-' + day + '.pdf',
            caption: '🔑 *RENTALS in Jerusalem* — ' + nice + '\n' + offers.length + ' new listing' + (offers.length === 1 ? '' : 's') + (wanted.length ? ' + ' + wanted.length + ' looking for a place' : '') + ', each linking to its post — powered by chutznik.org' }),
          new Promise((_, rej) => setTimeout(() => rej(new Error('send timed out')), 90000)),
        ]);
        okTo.push(num);
      } catch (e) { log('🔑 rentals sheet to ' + num + ' failed: ' + (e && e.message)); }
      await new Promise((r) => setTimeout(r, 4000));
    }
    if (!okTo.length) return;
    sent[day] = Date.now(); for (const k of Object.keys(sent)) if (k.startsWith('_checked_')) delete sent[k];
    fs.writeFileSync(RENTALS_FILE, JSON.stringify(sent));
    log('🔑 rentals sheet sent to ' + okTo.join(', ') + ' (' + offers.length + ' + ' + wanted.length + ' wanted)');
  } catch (e) { log('🔑 rentals sheet: ' + (e && e.message)); }
  finally { _rentalsBusy = false; }
}
setInterval(rentalsSheet, 15 * 60 * 1000);
setTimeout(rentalsSheet, 150 * 1000);

// ── The WhatsApp digest email (Miriam, 20 Sep 2026: "12 hr digest for whatsapp"):
//    twice a day, 8:00 and 20:00 Israel time, one email listing every WhatsApp
//    post of the last twelve hours — what went live, and what waits in the
//    review queue — each line a link to its post. To DIGEST_TO in
//    bridge-settings.json, else Miriam's inbox. Goes out through the site's own
//    mail function with the ingest key, so it is logged like every other email.
const DIGEST_FILE = path.join(__dirname, 'digest-sent.json');
const DIGEST_SLOTS = [8, 20];
const DIGEST_DEFAULT_TO = ['mpfederman@gmail.com'];
let _digestBusy = false;
function digestEsc(v) { return String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
// off unless DIGEST is "on" in bridge-settings.json (Miriam, 11 Oct 2026: "stop sending these")
const digestOn = () => String(global._digest || 'off').toLowerCase() === 'on';
async function waDigest() {
  if (!digestOn()) return;
  if (_digestBusy) return; _digestBusy = true;
  try {
    const hour = israelHour();
    const slot = DIGEST_SLOTS.find((h) => hour >= h && hour < h + 3);
    if (slot === undefined) return;
    const key = todayKey() + '-' + slot;
    let sent = {}; try { sent = JSON.parse(fs.readFileSync(DIGEST_FILE, 'utf8')) || {}; } catch (e) {}
    if (sent[key]) return;
    if (!INGEST_KEY) return;
    const r = await fetch(SITE + '/api/live-data?type=updates&queue=1&t=' + Date.now());
    if (!r.ok) return;
    const all = await r.json(); if (!Array.isArray(all)) return;
    const since = Date.now() - 12 * 3600 * 1000, now = Date.now() + 60000;
    const items = all.filter((p) => p && p.source === 'whatsapp' && (p.created || 0) >= since && (p.created || 0) <= now && !/^wa_(BABYSIT|CLEANERS)$/.test(String(p.id)))
      .sort((a, b) => (b.created || 0) - (a.created || 0));
    const live = items.filter((p) => p.status === 'public'), queued = items.filter((p) => p.status !== 'public');
    const nice = new Date().toLocaleDateString('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'long', month: 'long', day: 'numeric' }) + (slot === 8 ? ', morning' : ', evening');
    const when = (p) => new Date(p.created).toLocaleTimeString('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' });
    const link = (p) => SITE + '/post/up_' + encodeURIComponent(String(p.id));
    const row = (p) => '<tr><td style="padding:6px 8px 6px 0;color:#9a8c80;font-size:12px;white-space:nowrap;vertical-align:top">' + when(p) + '</td>'
      + '<td style="padding:6px 0"><a href="' + link(p) + '" style="color:#3a2920;font-weight:700;text-decoration:none">' + digestEsc(String(p.title || '(untitled)').slice(0, 90)) + '</a>'
      + '<div style="font-size:12px;color:#9a8c80">' + digestEsc(String(p.group || '').slice(0, 50)) + ((p.types || []).length ? ' · ' + digestEsc(String(p.types[0])) : '') + '</div></td></tr>';
    const section = (title, list, note) => '<h3 style="font-family:Georgia,serif;font-weight:700;color:#6b2a0c;font-size:16px;margin:22px 0 6px">' + title + ' <span style="color:#c4845f">' + list.length + '</span></h3>'
      + (list.length ? '<table style="border-collapse:collapse;width:100%">' + list.slice(0, 150).map(row).join('') + '</table>' + (list.length > 150 ? '<div style="color:#9a8c80;font-size:12px">…and ' + (list.length - 150) + ' more on the site</div>' : '') : '<div style="color:#b8aa9c;font-size:13px">' + note + '</div>');
    const html = '<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;font-size:14px;line-height:1.5;color:#3a2920;max-width:640px">'
      + '<div style="font-family:Georgia,serif;font-size:22px;font-weight:700;color:#6b2a0c">WhatsApp on Chutznik — the last 12 hours</div>'
      + '<div style="color:#9a8c80;font-size:13px;margin-bottom:6px">' + digestEsc(nice) + ' · ' + live.length + ' went live, ' + queued.length + ' waiting for you</div>'
      + section('Went live', live, 'Nothing went live in these twelve hours.')
      + section('Waiting in your review queue', queued, 'Nothing is waiting — the queue is clear.')
      + '<div style="margin:22px 0"><a href="' + SITE + '/israel" style="display:inline-block;background:#c4845f;color:#fff;border-radius:99px;padding:11px 24px;text-decoration:none;font-weight:700">Open the review queue →</a></div>'
      + '<div style="color:#b8aa9c;font-size:11px">Sent twice a day, 8:00 and 20:00 Israel time, by the WhatsApp bridge.</div></div>';
    const text = 'WhatsApp on Chutznik — the last 12 hours (' + nice + ')\n\nWent live (' + live.length + '):\n' + live.slice(0, 150).map((p) => '• ' + String(p.title || '').slice(0, 90) + ' — ' + link(p)).join('\n')
      + '\n\nWaiting in the review queue (' + queued.length + '):\n' + queued.slice(0, 150).map((p) => '• ' + String(p.title || '').slice(0, 90) + ' — ' + link(p)).join('\n');
    const to = (global._digestTo && global._digestTo.length) ? global._digestTo : DIGEST_DEFAULT_TO;
    const rr = await fetch(SITE + '/api/send-email', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY, 'User-Agent': 'chutznik-bridge' },
      body: JSON.stringify({ type: 'custom', to, subject: 'WhatsApp digest — ' + live.length + ' live, ' + queued.length + ' to review (' + nice + ')', body: text, html }) });
    const rt = (await rr.text().catch(() => '')).slice(0, 200);
    if (!rr.ok) { log('📨 digest: mail failed ' + rr.status + ' ' + rt); return; }
    sent[key] = Date.now(); for (const k of Object.keys(sent)) if (k < todayKey()) delete sent[k];
    fs.writeFileSync(DIGEST_FILE, JSON.stringify(sent));
    log('📨 digest sent to ' + to.join(', ') + ' (' + live.length + ' live, ' + queued.length + ' queued) · ' + rt);
  } catch (e) { log('📨 digest: ' + (e && e.message)); }
  finally { _digestBusy = false; }
}
setInterval(waDigest, 15 * 60 * 1000);
setTimeout(waDigest, 240 * 1000);
// One look at the site's email function after each start: deployed? keys there?
// does its log line land? The answer goes into the status log.
setTimeout(async () => {
  try {
    const r = await fetch(SITE + '/api/send-email?check=1', { headers: { 'x-ingest-key': INGEST_KEY, 'User-Agent': 'chutznik-bridge' }, signal: AbortSignal.timeout(30000) });
    log('📧 send-email check: HTTP ' + r.status + ' ' + (await r.text()).slice(0, 300));
  } catch (e) { log('📧 send-email check: ' + (e && e.message)); }
}, 90 * 1000);

// ── What's on in Jerusalem: the events sources (Reconnect Shiurim, the Kotel,
//    the municipality, iTravelJerusalem) are read from here every 2 hours too —
//    the droplet is in Israel and always on. Report goes out with the status.
const EV_SEEN_FILE = path.join(__dirname, 'seen-events.json');
let _evBusy = false;
async function eventsRound() {
  if (_evBusy) return; _evBusy = true;
  try {
    process.env.INGEST_URL = process.env.INGEST_URL || INGEST_URL; process.env.INGEST_KEY = process.env.INGEST_KEY || INGEST_KEY;
    const modPath = path.join(__dirname, 'scripts', 'events-sync.js');
    if (!fs.existsSync(modPath)) return;
    delete require.cache[require.resolve(modPath)];
    const ev = require(modPath);
    let seen = new Set(); try { seen = new Set(JSON.parse(fs.readFileSync(EV_SEEN_FILE, 'utf8'))); } catch (e) {}
    const st = {};
    const n = await ev.run(seen, st, true);
    fs.writeFileSync(EV_SEEN_FILE, JSON.stringify([...seen].slice(-20000)));
    global._eventsReport = st._events || st;
    log('📆 events round (' + (ev.VERSION || '?') + '): ' + n + ' new · ' + Object.entries((st._events || {}).sources || {}).map(([k, v]) => k + ': ' + String(v).slice(0, 60)).join(' | '));
  } catch (e) { log('📆 events round failed: ' + (e && e.message)); global._eventsReport = { error: String(e && e.message) }; }
  finally { _evBusy = false; }
}
setInterval(eventsRound, 2 * 60 * 60 * 1000);
setTimeout(eventsRound, 3 * 60 * 1000);

async function flush() {
  const waiting = [...buffers.values()].reduce((n, a) => n + a.length, 0);
  if (!waiting) return;
  for (const [chatName, msgs] of buffers) {
    if (!msgs.length) continue;
    buffers.set(chatName, []);
    msgs.sort((a, b) => (a.ts || 0) - (b.ts || 0));
    // The "Apt test" feed: every photo becomes its own Item post, published at
    // once. A line she TYPES just before a photo captions that one photo if it has none.
    // 26 Nov 2026 (a bunch of forwarded flyers came out crossed: a picture with no words took the words of the message
    // before it, some twice over; one got a made-up title): a forwarded message never lends or borrows words — a forwarded
    // picture stands on its own words or on what is written in the picture, a forwarded text is a post of its own — and a
    // typed line is used for one photo only, never carried further down the bunch.
    if (isAptTestChat(chatName)) {
      const nPhotos = msgs.filter((m) => m.media).length;
      log('🛍️  ' + chatName + ': ' + msgs.length + ' msg(s) → ' + nPhotos + ' item post(s)');
      let typed = null;   // her own text-only line, waiting for the photo that follows it
      const sendApt = async (m, cap) => {
        try {
          const post = await buildAptItem(m, chatName, cap);
          if (SEEN.has(post.dedupeKey)) return;
          const ok = await sendToQueue(post);
          if (ok) { SEEN.add(post.dedupeKey); saveSeen(); }
        } catch (e) { log('   apt item failed: ' + (e && e.message)); }
      };
      for (const m of msgs) {
        const cap = String(m.body || '').trim();
        if (!m.media) {
          if (m.forwarded) { if (cap.length >= 25) await sendApt(m, ''); typed = null; continue; }   // a forwarded text: its own post
          if (typed && String(typed.body || '').trim().length >= 25) await sendApt(typed, '');          // an earlier line no photo followed
          typed = cap ? m : null; continue;
        }
        const lend = (!cap && !m.forwarded && typed && Math.abs((m.ts || 0) - (typed.ts || 0)) < 3 * 60000) ? String(typed.body || '').trim() : '';
        if (!lend && typed && String(typed.body || '').trim().length >= 25) await sendApt(typed, '');
        typed = null;
        await sendApt(m, lend);
      }
      if (typed && String(typed.body || '').trim().length >= 25) await sendApt(typed, '');
      continue;
    }
    const clusters = clusterThreads(msgs);
    const nPosts = clusters.filter(c => c.kind !== 'comment').length, nCmts = clusters.length - nPosts;
    log('📦 ' + chatName + ': ' + msgs.length + ' msg(s) → ' + nPosts + ' post(s)' + (nCmts ? ' + ' + nCmts + ' comment(s) on earlier posts' : ''));
    for (const cl of clusters) {
      try {
        if (cl.kind === 'comment') {
          const r = await sendComment(cl.target, cl.msg);
          // the site takes no WhatsApp replies (22 Oct 2026); in a jobs group a reply that is itself a job — a bump, a job
          // quoting an old one, "still looking for a babysitter…" — used to vanish here (1 Nov 2026: "why so few jobs")
          if (r !== 'off' || !isJobChat(chatName) || !(looksLikeJob(cl.msg.body) || threadFor(cl.msg.body, chatName))) continue;
          cl = { kind: 'single', msgs: [cl.msg] };
        }
        const firstMsg = cl.kind === 'combined' ? cl.q : (cl.msgs && cl.msgs[0]);
        const tid = firstMsg ? threadFor(firstMsg.body, chatName) : '';
        // in a jobs group, someone ASKING for a babysitter, a cleaner or help with the kids and the laundry is offering a
        // job: her own post, like any other job (1 Nov 2026). The shared threads keep the girls' "I'm available" offers;
        // a request sent there was turned away by the site (the cleaners thread takes only offers, and no number = no entry)
        if (tid && isJobChat(chatName) && firstMsg && !isHelpOffer(firstMsg.body)) { /* a job of its own */ }
        else if (tid) { await sendBabysit(cl, chatName, tid); continue; }
        const post = await buildPost(cl, chatName);
        const msgIds = post._msgIds || []; delete post._msgIds;
        if (SEEN.has(post.dedupeKey)) {
          // the same question already went out (another group, or a re-send):
          // the replies still belong to it
          const prior = [...THREADS.values()].find(t => t.dedupeKey === post.dedupeKey);
          if (prior && cl.kind === 'combined') for (const a of cl.answers) await sendComment(prior, a);
          // (Miriam, 6 Dec 2026: "every single ad should go onto chutznik"): the very same advert — its picture and its words —
          // sent again by its own sender most of a day later is not a second post, but its thread comes back up the list.
          // Nothing of the post is rewritten (its title was already put right by the curator); only its place in the list moves.
          try { const again = cl.kind === 'combined' ? null : await photoTwin(post, cl);
            if (again && again.how === 'replace' && again.age >= 20 * 3600e3) {
              const r = await mergeInto(again.id, { created: post.created, dedupeKey: post.dedupeKey }, 'replace');
              if (r) { log('   ⇡ the same advert again after ' + Math.round(again.age / 3600e3) + 'h — its thread comes back up (' + again.id + ') · "' + String(post.title || '').slice(0, 50) + '"'); rememberPhotos(post, again.id); continue; } } } catch (e) {}
          log('   ≈ similar post already sent — skipped'); continue;
        }
        // the same photo from the same sender (1 Nov 2026: a desk and two monitors in one picture, each with its own message):
        // a minute apart, the second message's words join the first post; the same picture again within the week, with the
        // same sort of words, replaces that post's text instead of making a second one. A logo on many posts never counts.
        const twin = await photoTwin(post, cl);
        if (twin && twin.how === 'skip') { log('   ≈ the same flyer is already up this week (' + twin.id + ') — skipped · "' + String(post.title || '').slice(0, 50) + '"'); SEEN.add(post.dedupeKey); saveSeen(); continue; }
        if (twin) {
          const r = await mergeInto(twin.id, post, twin.how);
          if (r) { log('   ⇢ ' + (twin.how === 'add' ? 'joined' : 'replaced') + ' the earlier post with the same picture · "' + String(post.title || '').slice(0, 50) + '"'); SEEN.add(post.dedupeKey); saveSeen(); rememberPhotos(post, twin.id); continue; }
        }
        const ok = await sendToQueue(post);
        if (ok) {
          SEEN.add(post.dedupeKey); saveSeen(); rememberPhotos(post, post.id);
          rememberThread(msgIds, post);
          rememberPosted(post, cl.msgs ? cl.msgs[0] : cl.q, cl);
          if (cl.kind === 'combined') {
            const ref = { post: post.id, dedupeKey: post.dedupeKey };
            LAST_Q.set(chatName, { id: cl.q.id, ts: cl.q.ts, post: ref });
            const la = LAST_ACT.get(chatName); if (la && la.cluster === cl) { la.cluster = null; la.post = ref; }
          }
        }
      } catch (e) { log('   post build failed: ' + (e && e.message)); }
    }
  }
}
// Messages go to the site within seconds, not once a minute (Miriam, 17 Sep
// 2026): the buffer is checked every few seconds; a flush never overlaps another.
const FLUSH_MS = process.env.FLUSH_SECONDS ? Math.max(3, Number(process.env.FLUSH_SECONDS)) * 1000 : 8000;
let _flushing = false;
setInterval(async () => { if (_flushing) return; _flushing = true; try { await flush(); } catch (e) { try { log('flush: ' + (e && e.message)); } catch (x) {} } finally { _flushing = false; } }, FLUSH_MS);

// ── Chutznik reply drafts → Miriam's inbox ──────────────────────────────────
// The drafter writes suggested replies into drafts.json; the site emails each
// one to Miriam exactly once. This machine is always on and can reach the
// site, so it gives the site a nudge every few minutes. Cheap and idempotent.
async function nudgeDraftEmails() {
  try {
    const r = await fetch(SITE + '/api/send-email?drafts=1', { signal: AbortSignal.timeout(60000) });
    const j = await r.json().catch(() => ({}));
    if (j && j.sent) log('✉️  draft emails sent: ' + j.sent + (j.failed ? ' (failed ' + j.failed + ')' : ''));
  } catch (e) { /* the next nudge will get it */ }
}
setInterval(nudgeDraftEmails, 3 * 60 * 1000);

// ── The words on every picture and PDF (Miriam, 9 Oct 2026: "all PDF and pics needs to have their content
//    transcribed so if someone searches … it should come up"). The site reads a few picture posts at a time
//    with its AI reader; this machine, always on, gives it the nudge. New posts are read within minutes and
//    the older ones are worked through, newest first.
// ── The reader's daily allowance (14 Oct 2026: the free Gemini tier is 500 calls a day per model, and the
//    picture reader with the catch-up used it all by the afternoon, leaving Ask Chutznik "busy"). The background
//    jobs each get a share of the day; the rest stays for the women asking the site questions. A day's quota
//    answer (429 "quota") pauses every background job for an hour.
const AI_BUDGET = { pics: 120, catchup: 400, other: 60 };   // calls per UTC day (Google's day resets at midnight Pacific)
function aiAllowed(kind, calls) {
  const day = new Date().toISOString().slice(0, 10);
  if (!global._aiDay || global._aiDay !== day) { global._aiDay = day; global._aiUsed = {}; }
  if (global._aiPauseUntil && Date.now() < global._aiPauseUntil) return false;
  const used = (global._aiUsed[kind] || 0);
  if (used + (calls || 1) > (AI_BUDGET[kind] || 50)) return false;
  global._aiUsed[kind] = used + (calls || 1);
  return true;
}
function aiQuotaHit(where, msg) {
  if (!/429|quota|rate limit|RESOURCE_EXHAUSTED/i.test(String(msg || ''))) return false;
  if (!global._aiPauseUntil || Date.now() > global._aiPauseUntil) log('⏸️  ' + where + ': the reader is out of calls (' + String(msg).slice(0, 80) + ') — background reading pauses for an hour');
  global._aiPauseUntil = Date.now() + 60 * 60 * 1000;
  return true;
}
async function nudgePictureReading() {
  if (!aiAllowed('pics', 3)) return;   // three pictures a nudge, within the day's share
  try {
    const r = await fetch(SITE + '/api/live-data?type=readpics', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-ingest-key': INGEST_KEY, 'User-Agent': 'chutznik-bridge' }, body: JSON.stringify({ max: 3 }), signal: AbortSignal.timeout(60000) });
    const j = await r.json().catch(() => ({}));
    if (j && j.done) log('🖼️  words read off ' + j.done + ' picture post' + (j.done === 1 ? '' : 's') + ((j.read || []).length < j.done ? ' (' + (j.read || []).length + ' had words)' : ''));
    if (j && j.errors && j.errors.length) { log('🖼️  picture reader: ' + j.errors[0]); aiQuotaHit('picture reader', j.errors[0]); }
  } catch (e) { /* the next nudge will get it */ }
}
setInterval(nudgePictureReading, 3 * 60 * 1000);
setTimeout(nudgePictureReading, 45 * 1000);
setTimeout(nudgeDraftEmails, 20 * 1000);


// ── Connection ───────────────────────────────────────────────────────────────
const buffersPush = (name, it) => { if (!buffers.has(name)) buffers.set(name, []); buffers.get(name).push(it); };

// ── Backfill after an outage (Miriam, 16 Sep 2026): WhatsApp only hands a newly
//    paired device the odd recent message, so the bridge asks each group, on
//    demand, for the messages before the first one it sees — round after round —
//    until it is back at BACKFILL_SINCE (set in bridge-settings.json on the site).
const BACKFILL_FILE = path.join(__dirname, 'backfill.json');
let BACKFILL = { since: 0, chats: {} }; try { BACKFILL = JSON.parse(fs.readFileSync(BACKFILL_FILE, 'utf8')) || BACKFILL; } catch (e) {}
const saveBackfill = () => { try { fs.writeFileSync(BACKFILL_FILE, JSON.stringify(BACKFILL)); } catch (e) {} };
global._backfillSince = BACKFILL.since || 0;
// Is this group one the backfill is meant to reach into? No list = all of them.
function backfillOn(name) {
  const list = global._backfillChats || [];
  if (!list.length) return true;
  const n = String(name || '').toLowerCase();
  return list.some((x) => n.includes(String(x).toLowerCase()));
}
// How many rounds of 100 messages a group may walk back. A catch-up across every
// group stays short; a backfill aimed at named groups is allowed to go properly
// deep, since it is only ever a handful of chats.
function maxBackfillRounds() { return (global._backfillChats || []).length ? 40 : 8; }
// ── A gentle start (Miriam, 27 Oct 2026: "only catch up the 48 hrs like 10 min after it's linked"): for the first
//    GENTLE_MIN minutes after the link opens, live messages come in as usual but the 48-hour catch-up waits in memory,
//    nothing reaches back for older messages and the group lists are not fetched. Then the catch-up is read in slices.
const GENTLE_MS = Math.max(0, Number(process.env.GENTLE_MIN || 10)) * 60 * 1000;
const gentle = () => !!(global._linkedAt && Date.now() - global._linkedAt < GENTLE_MS);
global._histBuf = global._histBuf || [];
function holdHistory(sock, messages) { global._histBuf.push(...messages); if (!global._histSaid) { global._histSaid = true; log('🕊️ gentle start: the 48-hour catch-up waits ' + Math.round(GENTLE_MS / 60000) + ' min after linking'); } }
async function releaseHistory(sock) {
  const all = global._histBuf.splice(0); global._histSaid = false; if (!all.length) return;
  log('🕊️ gentle start over: reading the catch-up (' + all.length + ' message(s)) in slices');
  for (let i = 0; i < all.length; i += 200) { try { await handleMessages(sock, all.slice(i, i + 200), 'history'); } catch (e) {} await new Promise((r) => setTimeout(r, 3000)); }
}
async function maybeBackfill(sock, m, ts, name) {
  if (RECEIVE_ONLY || gentle()) return;
  try {
    const since = global._backfillSince || 0; if (!since || !ts || !m.key || !m.key.id) return;
    if (!backfillOn(name)) return;
    const jid = m.key.remoteJid; const st = BACKFILL.chats[jid] || (BACKFILL.chats[jid] = { oldest: 0, rounds: 0, done: false });
    if (st.done) return;
    if (!st.oldest || ts < st.oldest) { st.oldest = ts; st.oldestKey = { remoteJid: jid, fromMe: !!m.key.fromMe, id: m.key.id }; }
    if (st.oldest <= since) { st.done = true; saveBackfill(); return; }
    if (st.rounds >= maxBackfillRounds() || (st.askedAt && Date.now() - st.askedAt < 20000)) return;   // one request in flight at a time
    st.rounds++; st.askedAt = Date.now(); saveBackfill();
    await sock.fetchMessageHistory(100, st.oldestKey, st.oldest);
    log('⏪ backfill: asked ' + (await groupName(sock, jid)) + ' for 100 messages before ' + new Date(st.oldest).toISOString().slice(5, 16) + ' (round ' + st.rounds + ')');
  } catch (e) { try { log('⏪ backfill: ' + (e && e.message)); } catch (x) {} }
}
// The newest message key we have per group, kept on disk so it survives a
// restart. Only used to give a reach-back something to count back from.
const LASTKEY_FILE = path.join(__dirname, 'lastkey.json');
let LASTKEY = {}; try { LASTKEY = JSON.parse(fs.readFileSync(LASTKEY_FILE, 'utf8')) || {}; } catch (e) {}
let _lkDirty = false;
setInterval(() => { if (!_lkDirty) return; _lkDirty = false; try { fs.writeFileSync(LASTKEY_FILE, JSON.stringify(LASTKEY)); } catch (e) {} }, 60 * 1000);

// maybeBackfill only ever runs on a message the bridge has not seen before, so a
// group it is already up to date on never starts reaching back -- nothing arrives
// to set it off. When a backfill is aimed at named groups (BACKFILL_CHATS), nudge
// those groups along on a timer instead of waiting for someone to post.
async function nudgeBackfill() {
  try {
    const sock = global._sock, since = global._backfillSince || 0;
    if (RECEIVE_ONLY || !sock || !since || gentle()) return;
    if (!(global._backfillChats || []).length) return;   // targeted backfills only
    for (const jid of Object.keys(LASTKEY)) {
      const st = BACKFILL.chats[jid];
      if (st && st.done) continue;
      const name = await groupName(sock, jid);
      if (!backfillOn(name)) continue;
      const s2 = st || (BACKFILL.chats[jid] = { oldest: 0, rounds: 0, done: false });
      if (!s2.oldest) { const lk = LASTKEY[jid]; s2.oldest = lk.ts; s2.oldestKey = { remoteJid: jid, fromMe: !!lk.fromMe, id: lk.id }; }
      if (s2.oldest <= since) { s2.done = true; saveBackfill(); continue; }
      if (s2.rounds >= maxBackfillRounds() || (s2.askedAt && Date.now() - s2.askedAt < 20000)) continue;
      s2.rounds++; s2.askedAt = Date.now(); saveBackfill();
      await sock.fetchMessageHistory(100, s2.oldestKey, s2.oldest);
      log('\u23ea backfill: nudged ' + name + ' for 100 messages before ' + new Date(s2.oldest).toISOString().slice(5, 16) + ' (round ' + s2.rounds + ')');
    }
  } catch (e) { try { log('\u23ea backfill nudge: ' + (e && e.message)); } catch (x) {} }
}
setInterval(nudgeBackfill, 2 * 60 * 1000); setTimeout(nudgeBackfill, 60 * 1000);

async function handleMessages(sock, messages, label) {
  const cutoff = Date.now() - HOURS * 3600 * 1000;
  let n = 0;
  for (const m of messages) {
    try {
      const jid = m.key?.remoteJid || '';
      // ── WhatsApp Status (Miriam, 30 Nov 2026: "Will you be able to review WhatsApp status like ur doing [the groups]?").
      //    A contact's Status reaches this number when each has the other saved. It is read like a group message, as the
      //    chat "WhatsApp Status": only a Status that reads as an advert or a notice (a sale, an event, a service, with a
      //    phone or a link) goes on, and the site's reader decides on it like any group advert. Its own Status, a STOP
      //    from the person, and anything personal (no advert words) are left out; nothing is ever sent or marked as seen.
      if (jid === 'status@broadcast') {
        try {
          if (!m.message || (m.key && m.key.fromMe) || label !== 'live') continue;
          const sid = 's_' + (m.key.id || ''); if (SEEN.has(sid)) continue; SEEN.add(sid);
          const ts = Number(m.messageTimestamp || 0) * 1000; if (ts && ts < cutoff) continue;
          const it = await intake(sock, m, 'WhatsApp Status');
          if (!it.body && !it.media) continue;
          // stricter than a group: a picture with a word or two is someone's own photo, not an advert; it needs advert words, a phone or a link
          { const t = String(it.body || '') + ' ' + String(it.docText || ''); const ad = !(NEWS_RE.test(t) && !AD_RE.test(t)) && (AD_RE.test(t) || phonesInText(t).length > 0 || /https?:\/\//.test(t)) && isAdvertText(t, false);
            if (!ad) { log('⊘ WhatsApp Status · ' + (it.sender || '?') + ': not an advert, left out'); continue; } }
          if (isOptedOut(it)) continue;
          buffersPush('WhatsApp Status', it); n++;
          try { if (SL) SL.memoryPush({ src: 'whatsapp', group: 'WhatsApp Status', ts: ts || Date.now(), author: it.sender || '', text: String(it.body || '') + (it.docText ? '\n' + String(it.docText) : '') }); } catch (e) {}
          log('💬 WhatsApp Status · ' + it.sender + ' · ' + it.kind + (it.media ? ' 📷' : ''));
          if (!global._fast) { global._fast = true; setTimeout(() => { log('⚡ sending…'); flush(); }, 10000); }
        } catch (e) {}
        continue;
      }
      if (!jid.endsWith('@g.us')) {
        // a private reply: "STOP" means never message -- or post -- this person again
        try {
          if (m.key && !m.key.fromMe && label === 'live') {
            const txt = String(innerOf(m.message) && (innerOf(m.message).conversation || (innerOf(m.message).extendedTextMessage || {}).text) || '').trim();
            if (/^\s*(stop|unsubscribe|remove me|no thanks|לא תודה|תפסיקי|די)\b/i.test(txt)) {
              const k = String(jid).replace(/\D/g, '').slice(-9);
              if (k) { OPTOUT.add(k); saveOptout(); log('📣 STOP from ' + jid + ' — will not post or message again'); }
              if (NOTIFY_MODE === 'live' && !SH.isShabbos()) { try { await sock.sendMessage(jid, { text: "Okay — I won't post or message you again. Wishing you all the best 💜" }); } catch (e) {} }
            }
          }
        } catch (e) {}
        continue;                                            // groups only from here
      }
      if (!m.message) continue;                             // protocol/empty
      const ts = Number(m.messageTimestamp || 0) * 1000;
      // Remember the newest message key in each group, BEFORE the already-seen
      // check below throws it away. A reach-back has to hand WhatsApp a real
      // message to count back from, and without this the only ones we ever hold
      // are brand-new arrivals -- so a group the bridge is already up to date on
      // could never start reaching back at all (see nudgeBackfill).
      if (ts && m.key && m.key.id) { const cur = LASTKEY[jid]; if (!cur || ts > cur.ts) { LASTKEY[jid] = { id: m.key.id, fromMe: !!m.key.fromMe, ts }; _lkDirty = true; } }
      const name = await groupName(sock, jid);
      // Walk the reach-back along BEFORE the already-seen check below. What comes
      // back from a history request is mostly messages the bridge already knows,
      // and if those are dropped first, the oldest-message mark never moves and
      // the walk-back sticks on the same round for ever -- which is what it did.
      if (global._backfillSince && ts) maybeBackfill(sock, m, ts, name);   // reach further back if we were away
      const mid = 'm_' + (m.key.id || '');
      if (SEEN.has(mid)) continue;
      // job chats get the longer look-back; everything else the normal window
      // The backfill window only widens the look-back for the groups it covers;
      // every other group keeps its normal one, so a long reach-back into one
      // feed doesn't pull a week of everything else in with it.
      const myCutoff = Math.min(isJobChat(name) ? Date.now() - JOBS_HOURS * 3600 * 1000 : cutoff, (global._backfillSince && backfillOn(name)) ? global._backfillSince : Infinity);
      if (ts && ts < myCutoff) continue;                    // older than the window
      SEEN.add(mid);
      // no chat is left out any more (Miriam, 6 Oct 2026: "every single chat should be coming in"): a group on the old
      // skip lists is read for its adverts and notices, and only the messages that do not fit are left out
      const adsOnly = EXCLUDE.includes(name.toLowerCase()) || (global._skipChats || []).some((x) => x && name.toLowerCase().includes(String(x).toLowerCase())) || (global._adsOnlyChats || []).some((x) => x && name.toLowerCase().includes(String(x).toLowerCase()));
      if (adsOnly && isNewsMessage(m)) continue;
      const it = await intake(sock, m, name);
      try { require(path.join(__dirname, 'scripts', 'shul-times.js')).note(name, it, ts); } catch (e) {}   // a shul's times for the week, for its post (only listens)
      // a picture that could not be read is always logged, whatever the round (11 Dec 2026: flyers that never came in left no trace)
      if (!it.body && !it.media) { const inner0 = innerOf(m); if (label === 'live' || inner0.imageMessage || inner0.documentMessage) { const inner = inner0; log('⊘ ' + (label === 'live' ? '' : '[' + label + '] ') + name + ' · ' + (it.sender || '?') + ': nothing to post (' + Object.keys(inner).filter((k) => /Message$/.test(k)).join(',') + ')'); } continue; }
      if (adsOnly && !isAdvertText(it.body + ' ' + (it.docText || ''), !!it.media)) continue;
      if (isOptedOut(it)) continue;                          // asked us not to post her messages
      buffersPush(name, it); n++;
      try { if (SL) SL.memoryPush({ src: 'whatsapp', group: name, ts: ts || Date.now(), author: it.sender || '', text: String(it.body || '') + (it.docText ? '\n' + String(it.docText) : '') }); } catch (e) {}
      if (label === 'live') {
        log('💬 ' + name + ' · ' + it.sender + ' · ' + it.kind + (m.key.fromMe ? ' (you)' : '') + (it.media ? ' 📷' : ''));
        if (!global._fast) { global._fast = true; setTimeout(() => { log('⚡ sending…'); flush(); }, 10000); }
      }
    } catch (e) {}
  }
  if (n && label !== 'live') { log('⤴ history: collected ' + n + ' group message(s) from the last ' + HOURS + 'h'); }
  saveSeen(); saveNames();
}

// What the bridge sends is kept for a week (13 Nov 2026: Miriam's phone showed "Waiting for this message" on an invite the
// bridge had sent): when a phone — hers or the person's — can't open a message it asks for it again, and WhatsApp needs
// the sender to hand it over once more. Without a copy the asking phone waits forever.
const SENT_FILE = path.join(__dirname, 'sent-cache.json');
let SENT_CACHE = {}; try { SENT_CACHE = JSON.parse(fs.readFileSync(SENT_FILE, 'utf8')) || {}; } catch (e) {}
let _sentSaveT = null;
function rememberSent(msg) {
  try {
    if (!msg || !msg.key || !msg.key.id || !msg.message) return;
    SENT_CACHE[msg.key.id] = { m: JSON.parse(JSON.stringify(msg.message)), t: Date.now() };
    const cut = Date.now() - 7 * 864e5; const ids = Object.keys(SENT_CACHE);
    for (const id of ids) if (SENT_CACHE[id].t < cut) delete SENT_CACHE[id];
    const left = Object.keys(SENT_CACHE); if (left.length > 3000) left.sort((a, b) => SENT_CACHE[a].t - SENT_CACHE[b].t).slice(0, left.length - 3000).forEach((id) => delete SENT_CACHE[id]);
    clearTimeout(_sentSaveT); _sentSaveT = setTimeout(() => { try { fs.writeFileSync(SENT_FILE, JSON.stringify(SENT_CACHE)); } catch (e) {} }, 2000);
  } catch (e) {}
}
// the retry counter WhatsApp's library keeps per message (a plain map is all it needs)
const RETRY_MAP = new Map();
const retryCache = { get: (k) => RETRY_MAP.get(k), set: (k, v) => { RETRY_MAP.set(k, v); if (RETRY_MAP.size > 5000) RETRY_MAP.delete(RETRY_MAP.keys().next().value); }, del: (k) => RETRY_MAP.delete(k), flushAll: () => RETRY_MAP.clear() };

// linked = paired by code (registered) or by the QR (the library marks a QR link only with `account`, never `registered`)
function paired(c) { return !!(c && (c.registered || c.account)); }
// what the bridge is doing in the minute before WhatsApp drops it (30 Nov 2026: every connection dropped ~55 s after it opened,
// 408 — no word from WhatsApp for 35 s): the event loop's longest stall and what arrived, logged with each drop
if (!global._lagMon) { global._lagMon = true; let last = Date.now(); setInterval(() => { const now = Date.now(); const lag = now - last - 1000; last = now; if (lag > (global._lagMax || 0)) global._lagMax = lag; if (lag > 5000) log('⏱️ the bridge was busy for ' + Math.round(lag / 1000) + ' s (nothing else could run)'); }, 1000).unref(); }
// a CPU profile of the first 70 s of a connection, its busiest code written to the log (30 Nov 2026, the minute-long stall)
async function profileOnce(tag) {
  if (global._profBusy || (global._profN || 0) >= 3) return; global._profBusy = true; global._profN = (global._profN || 0) + 1;
  try {
    const inspector = require('inspector'); const ses = new inspector.Session(); ses.connect();
    const post = (m, p) => new Promise((ok, no) => ses.post(m, p || {}, (e, r) => e ? no(e) : ok(r)));
    await post('Profiler.enable'); await post('Profiler.setSamplingInterval', { interval: 2000 }); await post('Profiler.start');
    await new Promise((ok) => setTimeout(ok, 70000));
    const { profile } = await post('Profiler.stop'); ses.disconnect();
    const byId = new Map(profile.nodes.map((n) => [n.id, n])); const self = new Map(); const dt = profile.timeDeltas || [];
    (profile.samples || []).forEach((id, i) => { const n = byId.get(id); if (!n) return; const cf = n.callFrame; const k = (cf.functionName || '(anon)') + ' ' + String(cf.url || '').replace(/^.*node_modules\//, '').replace(/^file:\/\/.*\//, '') + ':' + (cf.lineNumber + 1); self.set(k, (self.get(k) || 0) + (dt[i] || 0)); });
    // the stack under the busiest: who called it (three levels up)
    const parent = new Map(); for (const n of profile.nodes) for (const c of (n.children || [])) parent.set(c, n);
    const top = [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    log('🧪 profile (' + tag + '): ' + top.map(([k, v]) => k + ' ' + Math.round(v / 1e6) + 's').join(' | '));
    let best = null, bestT = 0; const per = new Map(); (profile.samples || []).forEach((id, i) => per.set(id, (per.get(id) || 0) + (dt[i] || 0)));
    for (const [id, t] of per) if (t > bestT) { bestT = t; best = id; }
    const chain = []; let n = byId.get(best); for (let i = 0; n && i < 9; i++) { const cf = n.callFrame; chain.push((cf.functionName || '(anon)') + '@' + String(cf.url || '').replace(/^.*node_modules\//, '').replace(/^file:\/\/.*\//, '') + ':' + (cf.lineNumber + 1)); n = parent.get(n.id); }
    log('🧪 busiest stack: ' + chain.join(' ← '));
  } catch (e) { log('🧪 profile failed: ' + (e && e.message)); } finally { global._profBusy = false; }
}
// a contact whose encryption session has gone bad makes one message take about a minute to open, and WhatsApp drops the line
// before it is done, then hands the same message over again (30 Nov 2026: nothing came in from 16:15 UTC). Such a sender is
// noted; before the next connection their session files are set aside (never deleted) and WhatsApp builds a fresh one.
const SLOW_FILE = path.join(__dirname, 'slow-senders.json');
function asideSlowSessions() {
  let slow = {}; try { slow = JSON.parse(fs.readFileSync(SLOW_FILE, 'utf8')); } catch (e) { return; }
  const dir = path.join(__dirname, 'baileys_auth'), aside = path.join(dir, 'slow-sessions'); let moved = 0;
  try { fs.mkdirSync(aside, { recursive: true }); } catch (e) {}
  for (const jid of Object.keys(slow)) {
    const user = String(jid).split('@')[0].split(':')[0]; if (!user || !/^[\w.-]+$/.test(user)) continue;
    let files = []; try { files = fs.readdirSync(dir).filter((f) => f.startsWith('session-' + user + '.') || f.startsWith('session-' + user + '_')); } catch (e) {}
    for (const f of files) { try { fs.renameSync(path.join(dir, f), path.join(aside, f + '.' + Date.now())); moved++; } catch (e) {} }
    log('🔧 ' + jid + ': a message from them took ' + Math.round(slow[jid] / 1000) + ' s to open — their ' + files.length + ' session file(s) set aside, WhatsApp makes a fresh one');
  }
  try { fs.unlinkSync(SLOW_FILE); } catch (e) {}
  return moved;
}
function watchSlowDecrypt(sock) {
  try {
    const repo = sock.signalRepository; if (!repo || repo._czkWrapped || typeof repo.decryptMessage !== 'function') return;
    const orig = repo.decryptMessage.bind(repo); repo._czkWrapped = true;
    // every opening is timed and added up per sender for this connection; a sender over 3 s in all (or 1 s for one message) is noted
    repo.decryptMessage = async (o) => { const t = Date.now(); try { return await orig(o); } finally { const ms = Date.now() - t; const j = String((o && o.jid) || '?');
      const D = global._dec = global._dec || {}; const e = D[j] = D[j] || { n: 0, ms: 0, max: 0 }; e.n++; e.ms += ms; e.max = Math.max(e.max, ms);
      if ((e.ms > 3000 || ms > 1000) && !e.noted) { e.noted = true; let slow = {}; try { slow = JSON.parse(fs.readFileSync(SLOW_FILE, 'utf8')); } catch (x) {} slow[j] = Math.max(slow[j] || 0, e.ms); try { fs.writeFileSync(SLOW_FILE, JSON.stringify(slow)); } catch (x) {} }
      if (ms > 4000) log('🐢 a message from ' + j + ' took ' + Math.round(ms / 1000) + ' s to open'); } };
  } catch (e) {}
}
// ── How late the groups' messages are (7 Dec 2026: the site's newest WhatsApp posts were six hours old while the bridge read
//    "connected"): each group message handed over is noted for an hour — whether WhatsApp passed it on as it was sent (live) or
//    from the pile it keeps for a device that was away, how old it was on arrival, and whether it could be opened. The status
//    report carries the sums, so the delay shows on the admin's bridge tile and not only when a connection ends. Only reads.
function waNote(messages, type) {
  try {
    const W = global._wa = global._wa || { hour: [] }, now = Date.now();
    for (const m of messages || []) { const jid = (m && m.key && m.key.remoteJid) || ''; if (!jid.endsWith('@g.us')) continue; const ts = Number(m.messageTimestamp || 0) * 1000; if (!ts) continue;
      W.hour.push([now, type === 'notify' ? 1 : 0, Math.round((now - ts) / 1000), m.message ? 1 : 0]); }
    while (W.hour.length && now - W.hour[0][0] > 3600000) W.hour.shift();
    if (W.hour.length > 20000) W.hour.splice(0, W.hour.length - 20000);
  } catch (e) {}
}
function waReport() {
  try {
    const W = global._wa || { hour: [] }, c = global._conn || {}, now = Date.now();
    const sums = (rows) => { const lag = rows.map((x) => x[2]).sort((a, b) => a - b); const mins = (v) => (v == null ? null : Math.round(v / 6) / 10);
      return { n: rows.length, live: rows.filter((x) => x[1]).length, notOpened: rows.filter((x) => !x[3]).length, lagMinMedian: mins(lag.length ? lag[Math.floor(lag.length / 2)] : null), lagMinLeast: mins(lag.length ? lag[0] : null), lagMinMost: mins(lag.length ? lag[lag.length - 1] : null) }; };
    const dv = Object.values(global._dec || {});
    return { connectedSecs: Math.round((now - (c.at || now)) / 1000), frames: c.frames || 0, batches: c.upserts || 0, messages: c.msgs || 0, historyBatches: c.hist || 0, dropsInARow: global._dropN || 0,
      lastHour: sums(W.hour.filter((x) => now - x[0] < 3600000)), lastTenMin: sums(W.hour.filter((x) => now - x[0] < 600000)),
      opening: { n: dv.reduce((a, x) => a + x.n, 0), senders: dv.length, secs: Math.round(dv.reduce((a, x) => a + x.ms, 0) / 100) / 10, slowestSecs: Math.round(dv.reduce((a, x) => Math.max(a, x.max), 0) / 100) / 10 },
      longestStallSecs: Math.round((global._lagMax || 0) / 100) / 10,
      pile: global._off ? { done: !!global._off.done, handedOver: global._off.total, askedAgain: global._off.asked, sinceLastItemSecs: global._off.lastAt ? Math.round((now - global._off.lastAt) / 1000) : null, heldAtConnect: global._off.preview || null } : null };
  } catch (e) { return null; }
}
async function start() {
  global._wlogN = 0;
  // the keys are never touched again (2 Dec 2026): setting a sender's session aside on 30 Nov took the account's own one with it, and
  // the bridge's link with the phone broke (messages from the account would no longer open). A slow sender is only written in the log.
  try { const slow = JSON.parse(fs.readFileSync(SLOW_FILE, 'utf8')); for (const j of Object.keys(slow)) log('🐢 slow to open last time: ' + j + ' (' + Math.round(slow[j] / 1000) + ' s) — left as it is'); fs.unlinkSync(SLOW_FILE); } catch (e) {}
  profileOnce('connect').catch(() => {});
  global._conn = { at: Date.now(), upserts: 0, msgs: 0, hist: 0, histMsgs: 0, frames: 0 }; global._lagMax = 0;
  const { state, saveCreds } = await useMultiFileAuthState(path.join(__dirname, 'baileys_auth'));
  // the WhatsApp Web version is asked of WhatsApp itself first (30 Nov 2026: the library's own number had fallen far behind and
  // every connection dropped about a minute after it opened, 408 after 408); the library's number is only the fallback
  let version; try { if (typeof baileys.fetchLatestWaWebVersion === 'function') { const w = await baileys.fetchLatestWaWebVersion({ timeout: 15000 }); if (w && w.isLatest && Array.isArray(w.version)) version = w.version; } } catch (e) {}
  if (!version) { try { ({ version } = await fetchLatestBaileysVersion()); } catch (e) {} }
  log('🔢 WhatsApp Web version: ' + (version ? version.join('.') : 'the library default'));
  const sock = makeWASocket({
    // the library's own warnings go to the log for a while (30 Nov 2026: messages opened but never handed over), at most 40 per connection
    version, auth: state, logger: (Date.now() < Date.parse('2026-12-02T00:00:00Z')) ? pino({ level: 'warn' }, { write: (line) => { try { global._wlogN = (global._wlogN || 0) + 1; if (global._wlogN > 40) return; const j = JSON.parse(line); const m = String(j.msg || '') + (j.err ? ' · ' + String(j.err.message || j.err).slice(0, 120) : '') + (j.key ? ' · ' + String(j.key.remoteJid || '').slice(-18) : ''); log('📚 ' + (j.level >= 50 ? 'error' : 'warn') + ': ' + m.slice(0, 220)); } catch (e) {} } }) : pino({ level: 'silent' }),
    syncFullHistory: false, markOnlineOnConnect: false,
    // the phone's history hand-over held every message back (30 Nov 2026: the library waits for it before passing anything on,
    // and the phone's messages to this device would not open); the groups' own messages still come as they are sent and as the
    // backlog WhatsApp keeps for this device. HISTORY_SYNC=on in .env brings the hand-over back.
    shouldSyncHistoryMessage: () => /^on$/i.test(String(process.env.HISTORY_SYNC || '')),
    // a ping every 25 seconds, as WhatsApp Web does (2 Dec 2026): with one every two minutes (set on 30 Nov against the stalls, since
    // cured by setting the slow sessions aside) WhatsApp closed the line 43 s after every connect (428), 138 times in a row, before
    // the waiting messages were handed over. The queries keep their longer wait.
    keepAliveIntervalMs: 25000, defaultQueryTimeoutMs: 120000,
    msgRetryCounterCache: retryCache,
    getMessage: async (key) => { const e = key && SENT_CACHE[key.id]; if (e) { log('🔁 a phone asked again for message ' + key.id + ' — sent it once more'); return e.m; } return undefined; },
    // a pairing code is accepted only from a browser WhatsApp knows (27 Oct 2026: "Couldn't link device" with the old made-up name)
    browser: (baileys.Browsers && baileys.Browsers.macOS) ? baileys.Browsers.macOS('Chrome') : ['Mac OS', 'Chrome', '14.4.1'],
  });
  global._sock = sock;
  watchSlowDecrypt(sock);
  // ── Never a WhatsApp message from the site (Miriam, 27 Oct 2026, the account put under review): the socket itself refuses
  //    to send — poster notes, reply notes, the outbox, codes, sheets, lists, all of it — unless WA_SEND is 'on' in the
  //    site settings. Reading the groups goes on as before.
  //    WA_SEND 'comments' (Miriam, 9 Nov 2026): the one message allowed is the note to the person a post was posted for when
  //    someone comments on it — the outbox marks it commentNote; everything else still stops here.
  const realSend = sock.sendMessage.bind(sock);
  sock.sendMessage = async (jid, content, opts) => {
    if (RECEIVE_ONLY) { if (!global._sendOffSaid || Date.now() - global._sendOffSaid > 6 * 3600000) { global._sendOffSaid = Date.now(); log('🚫 receive only: something tried to send a WhatsApp message and was stopped (nothing goes out, whatever the site settings say)'); } throw new Error('WhatsApp sending is off (receive only)'); }
    // an invite goes on WA_INVITES alone (16 Nov 2026): WA_SEND can stay off for everything else
    if (opts && opts.invite) { const { invite, ...rest } = opts; if (global._waInvitesOn) { const r = await realSend(jid, content, rest); rememberSent(r); return r; } opts = rest; }
    if (opts && opts.commentNote) { const { commentNote, ...rest } = opts; if (global._waCommentsOn || global._waSendOn) { const r = await realSend(jid, content, rest); rememberSent(r); return r; } }
    if (!global._waSendOn) { const k = String(jid).split('@')[0]; if (!global._sendOffSaid || Date.now() - global._sendOffSaid > 600000) { global._sendOffSaid = Date.now(); log('🚫 WhatsApp sending is off — nothing sent to ' + k + ' (or anyone) until WA_SEND is on in the site settings'); } throw new Error('WhatsApp sending is off'); }
    const r = await realSend(jid, content, opts); rememberSent(r); return r;
  };
  if (RECEIVE_ONLY) {
    sock.sendPresenceUpdate = async () => {};   // never "typing…" or "online"
    if (typeof sock.presenceSubscribe === 'function') sock.presenceSubscribe = async () => {};
    if (typeof sock.readMessages === 'function') sock.readMessages = async () => {};   // never blue ticks
    sock.fetchMessageHistory = async () => { throw new Error('receive only: older messages are not asked for'); };
    sock.updateMediaMessage = async () => { throw new Error('receive only: a picture is not asked for a second time'); };
  }
  sock.ev.on('creds.update', saveCreds);
  // Pairing by code instead of the QR (Miriam, 16 Sep 2026): start with
  //   PAIR_PHONE=19295630370 node bridge.js
  // and an 8-character code is printed; on the phone: Linked devices → Link a device → Link with phone number.
  let savedNumber = ''; try { savedNumber = fs.readFileSync(path.join(__dirname, 'my-number.txt'), 'utf8').replace(/\D/g, ''); } catch (e) {}
  const pairPhone = global._qrMode ? '' : (String(process.env.PAIR_PHONE || '').replace(/\D/g, '') || (global._loggedOut ? (global._pairPhoneReq || savedNumber) : ''));
  // ── Pairing on demand (27 Oct 2026): after a logout the bridge no longer loops — a fresh socket every two minutes with a
  //    code emailed each time flooded Miriam's inbox (18 codes in forty minutes). Now one email says it is out; the admin's
  //    bridge tile asks for a code (PAIR_NOW in the site settings), the code goes into the status for the tile to show, and a
  //    fresh one follows on its own while the request is fresh (ten minutes). Between requests the bridge sits quiet.
  const onDemand = !!(global._loggedOut && (global._pairPhoneReq || savedNumber) && (global._pairUntil || 0) > Date.now());
  let pairAsked = false;
  sock.ev.on('connection.update', (u) => {
    try { if (u.receivedPendingNotifications === true) log('📥 WhatsApp says the waiting messages have all been handed over'); } catch (e) {}
    if (u.qr && pairPhone && !state.creds.registered && !pairAsked && (process.env.PAIR_PHONE || onDemand)) {
      pairAsked = true;
      setTimeout(async () => {
        try { const code = await sock.requestPairingCode(pairPhone); const nice = String(code || '').replace(/(.{4})(?=.)/, '$1-');
          console.log('\n🔗 Pairing code for +' + pairPhone + ':   ' + nice + '\n   WhatsApp → Settings → Linked devices → Link a device → "Link with phone number instead" → type the code.\n');
          if (onDemand) { global._pairCount = (global._pairCount || 0) + 1; global._pairCode = nice; global._pairCodeAt = Date.now(); log('🔗 pairing code ' + nice + ' is on the admin\'s bridge tile (good for about two minutes)'); try { await sendStatus(); } catch (e) {} } }
        catch (e) { console.log('pairing code failed: ' + (e && e.message)); if (!onDemand) qrcode.generate(u.qr, { small: true }); }
      }, 2500);
      return;
    }
    if (u.qr && !global._loggedOut) { console.log('\n📱 Scan with WhatsApp → Settings → Linked devices → Link a device:\n'); qrcode.generate(u.qr, { small: true }); }
    if (u.connection === 'open') {
      const wasOut = !!global._loggedOut || !!global._f403; if (global._f403) { log('✅ WhatsApp lets the bridge in again after ' + global._f403 + ' refusal(s)'); } refusedClear(); global._f403 = 0; global._f403At = 0; global._stopWhy = ''; global._stopCode = 0;
      clearTimeout(global._dropReset); global._dropReset = setTimeout(() => { global._dropN = 0; }, 10 * 60000);
      global._loggedOut = 0; global._pairCount = 0; global._pairCode = null; global._pairUntil = 0; pairIdleStop(); try { fs.unlinkSync(path.join(__dirname, 'pair-state.json')); } catch (e) {}
      try { const me = String(sock.user && sock.user.id || '').split(':')[0].replace(/\D/g, ''); if (me) fs.writeFileSync(path.join(__dirname, 'my-number.txt'), me); } catch (e) {}
      try { log('🪪 this device: ' + String(sock.user && sock.user.id || '') + ' · lid ' + String(sock.user && sock.user.lid || '') + ' · app-state key ' + (state.creds && state.creds.myAppStateKeyId ? 'yes' : 'NO')); } catch (e) {}
      log('✅ Connected. Watching ALL groups. History for the last ' + HOURS + 'h arrives on its own; live messages reach the site within seconds.');
      if (wasOut || global._qrMode) { try { sendStatus(); } catch (e) {} }
      // linked at the console: this one ends by itself after a few seconds and the pasted line starts the bridge the usual way
      // (26 Nov 2026) — nothing to press, and never two bridges on one link
      if (global._qrMode) { global._qrMode = false; console.log('\n✅ Linked by QR. Wait: the bridge starts by itself in a few seconds. Nothing more to press.\n   (If the prompt comes back and no table appears, type:   pm2 start all )\n');
        setTimeout(async () => { try { await flush(); } catch (e) {} try { sock.end(undefined); } catch (e) {} setTimeout(() => process.exit(0), 1500); }, 8000); }
      // the gentle start is for a new link only (30 Nov 2026: it began again at every reconnect, so with the line dropping every few
      // minutes the backlog waited ten minutes each time); a reconnect reads what is waiting at once
      if (wasOut || global._qrMode) global._linkedAt = Date.now(); else { global._linkedAt = 0; setTimeout(() => { releaseHistory(sock).catch(() => {}); }, 3000); }
      global._openedOnce = true;
      // a safety: if the library is still holding messages back a minute and a half after connecting, let them through
      setTimeout(() => { try { if (global._sock === sock && global._conn && !global._conn.upserts) { sock.ev.flush(); log('🚿 nothing handed over 25 s after connecting — released what the library was holding'); } } catch (e) {} }, 25 * 1000);
      setTimeout(async () => { await refreshLids(sock); await backfillContacts(); }, GENTLE_MS + 8000);   // gentle start: after the window
      setTimeout(() => { releaseHistory(sock).catch(() => {}); }, GENTLE_MS + 30000);
      if (!global._lidTimer) global._lidTimer = setInterval(async () => { try { await refreshLids(global._sock); await backfillContacts(); } catch (e) {} }, 60 * 60 * 1000);
    }
    if (u.connection === 'close') {
      const code = u.lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut && global._qrMode) { console.log('\n❌ WhatsApp refused the link. Try again later, or use the pairing code on the admin\'s bridge tile.\n'); process.exit(1); }
      if (code === DisconnectReason.loggedOut) {
        // 26 Oct 2026 (twice in a day): the bridge no longer dies and restarts every five seconds. The old pairing is put
        // aside; one email says it is out, and the admin's bridge tile hands out the code when Miriam is ready for it.
        global._loggedOut = global._loggedOut || Date.now(); global._sock = null; global._pairCode = null;
        // WhatsApp turned a link down while a code was out: no second code by itself (26 Nov 2026) — the leftover is cleared and
        // the bridge goes back to waiting for a new request from the tile
        if (!paired(state.creds) && (global._pairUntil || 0) > Date.now()) {
          log('🔗 WhatsApp did not accept that link. Not asking again by itself — press the button on the bridge tile when you want another try.');
          try { const a = path.join(__dirname, 'baileys_auth'); if (fs.existsSync(a)) fs.rmSync(a, { recursive: true, force: true }); } catch (e) {}
          global._pairUntil = 0; global._pairCount = 0; try { sendStatus(); } catch (e) {} pairIdle(); return;
        }
        log('❌ Logged out by WhatsApp. Waiting for a pairing request from the admin\'s bridge tile.');
        try { const a = path.join(__dirname, 'baileys_auth'); if (fs.existsSync(a)) fs.renameSync(a, a + '.old-' + Date.now()); } catch (e) { log('could not put the old pairing aside: ' + (e && e.message)); }
        emailLoggedOutOnce().catch(() => {});
        try { sendStatus(); } catch (e) {}
        pairIdle();
        return;
      }
      if (!paired(state.creds) && global._qrMode) {
        global._sock = null; global._qrRounds = (global._qrRounds || 0) + 1;
        if (global._qrRounds < 4) { console.log('\n📱 That QR ran out — a fresh one is coming…'); setTimeout(start, 2000); }
        else { console.log('\n📱 No scan in about ten minutes — stopped. Paste the same line again when you are ready.\n'); process.exit(0); }
        return;
      }
      if (!paired(state.creds) && !process.env.PAIR_PHONE) {
        global._loggedOut = global._loggedOut || Date.now();
        // the pairing socket timed out: another code while the request is fresh, otherwise back to waiting
        global._sock = null; global._pairCode = null;
        if ((global._pairUntil || 0) > Date.now()) { log('🔗 the code was not used in time — a fresh one'); setTimeout(start, 2000); }
        else { log('🔗 no pairing request in the last ten minutes — waiting for the admin\'s bridge tile'); try { sendStatus(); } catch (e) {} pairIdle(); }
        return;
      }
      // WhatsApp refusing the account (403, 19 Nov 2026: refused every five seconds for hours, nothing coming in, the account
      // suspended a day later). Since 26 Nov 2026 a refusal is the end of it: the owners hear at once, by phone and email
      // (Miriam, 19 Nov 2026: "The first thing that should happen before doing anything is to inform me!") and the bridge stops.
      // 402, 405, 406, 409 and 411 are WhatsApp turning the device down in other words; they are treated the same.
      if ([402, 403, 405, 406, 409, 411].includes(Number(code))) { stopRefused(code, 'WhatsApp refused the connection'); return; }
      // the same link opened somewhere else (two bridges running): fighting over it looks like an attack — stop, say so
      if (Number(code) === 440) { stopRefused(code, 'Another device took over this link (is a second bridge running?)'); return; }
      // an ordinary drop (the network, WhatsApp restarting the line): try again, a little later each time it keeps dropping
      global._dropN = (global._dropN || 0) + 1; clearTimeout(global._dropReset);
      const waitS = Number(code) === 515 ? 2 : [5, 15, 30, 60, 120, 300][Math.min(5, global._dropN - 1)];   // 515 is WhatsApp's own "restart now" straight after linking
      try { const D = global._dec || {}; const top = Object.entries(D).sort((a, b) => b[1].ms - a[1].ms).slice(0, 6); const tot = Object.values(D).reduce((a, x) => a + x.ms, 0), n = Object.values(D).reduce((a, x) => a + x.n, 0);
        log('   opening messages: ' + n + ' from ' + Object.keys(D).length + ' sender(s), ' + Math.round(tot / 100) / 10 + ' s in all' + (top.length ? ' · slowest: ' + top.map(([k, v]) => k.split('@')[0].slice(-6) + ' ' + v.n + '× ' + Math.round(v.ms / 100) / 10 + 's').join(', ') : '')); global._dec = {}; } catch (e) {}
      try { const c = global._conn || {}; log('   that connection: ' + Math.round((Date.now() - (c.at || Date.now())) / 1000) + ' s, ' + (c.frames || 0) + ' frames from WhatsApp, ' + (c.upserts || 0) + ' message batches (' + (c.msgs || 0) + ' messages), ' + (c.hist || 0) + ' history batches (' + (c.histMsgs || 0) + '), longest stall ' + Math.round((global._lagMax || 0) / 100) / 10 + ' s'); } catch (e) {}
      log('🔌 Connection dropped (' + code + ') — reconnecting in ' + waitS + 's' + (global._dropN > 3 ? ' (drop ' + global._dropN + ' in a row)' : '') + '…');
      setTimeout(start, waitS * 1000);
    }
  });
  try { sock.ws.on('frame', () => { if (global._conn) global._conn.frames++; }); } catch (e) {}
  // ── The waiting pile is read to its end (7 Dec 2026: every WhatsApp post reached the site about six hours late). When a
  //    device connects, WhatsApp says how much it is holding for it and the library asks for the first 100 items — once. With
  //    more than 100 waiting, WhatsApp hands those over and then sends nothing more on that connection (151 frames in ten
  //    minutes, one lot of 44 group messages, not one live message): the rest waits for the next connection, new messages go
  //    to the back of the pile, and the pile never empties. So when a lot has been handed over and read all the way to the
  //    site, and WhatsApp has not said the pile is done, the same request the library makes is made again, for the next
  //    100. One request for each lot received, never one after a request that brought nothing; none on Shabbos, none in the
  //    gentle start after a new link. It reads only: nothing is sent to anyone and nothing shows on the phone.
  try {
    const O = global._off = { at: Date.now(), done: false, seen: 0, total: 0, lastAt: 0, asked: 0, askedAt: Date.now(), preview: null };
    sock.ws.on('frame', (f) => { try {
      if (!f || global._off !== O) return;
      if (f.attrs && f.attrs.offline) { O.seen++; O.total++; O.lastAt = Date.now(); }
      if (f.tag === 'ib' && Array.isArray(f.content)) for (const k of f.content) {
        if (k && k.tag === 'offline_preview') { O.preview = k.attrs || {}; O.askedAt = Date.now(); log('📥 WhatsApp is holding ' + ((k.attrs && k.attrs.count) || '?') + ' item(s) for this device (' + ((k.attrs && k.attrs.message) || '?') + ' message(s))'); }   // the library asks for the first 100 itself
        if (k && k.tag === 'offline') { O.done = true; log('✅ the waiting pile is empty (' + O.total + ' item(s) handed over on this connection' + (O.asked ? ', asked again ' + O.asked + ' time(s)' : '') + ') — messages come as they are sent from here'); }
      }
    } catch (e) {} });
    const iv = setInterval(() => { try {
      if (global._sock !== sock || global._off !== O) { clearInterval(iv); return; }
      if (O.done || !O.seen || !sock.user || typeof sock.sendNode !== 'function' || gentle() || SH.isShabbos()) return;
      const now = Date.now(); if (now - O.at < 45000 || now - O.lastAt < 20000 || now - O.askedAt < 30000) return;
      // only once the last lot has gone all the way to the site: the bridge never holds more than one lot in memory
      if (_flushing || (global._hm || 0) > 0 || (global._histBuf || []).length || [...buffers.values()].some((a) => a.length)) return;
      const got = O.seen; O.asked++; O.askedAt = now; O.seen = 0;
      Promise.resolve(sock.sendNode({ tag: 'ib', attrs: {}, content: [{ tag: 'offline_batch', attrs: { count: '100' } }] })).catch(() => {});
      if (O.asked <= 3 || O.asked % 10 === 0) log('📥 the last ' + got + ' waiting item(s) are read — asked WhatsApp for the next 100 (request ' + O.asked + ' on this connection, ' + O.total + ' handed over so far)');
    } catch (e) {} }, 5000);
  } catch (e) {}
  sock.ev.on('messaging-history.set', ({ messages, syncType, isLatest }) => {
    if (global._conn) { global._conn.hist++; global._conn.histMsgs += (messages || []).length; }
    try { const ms = (messages || []); const ts = ms.map((m) => Number(m.messageTimestamp || 0)).filter(Boolean); if (global._backfillSince) log('⏪ history arrived: ' + ms.length + ' message(s)' + (ts.length ? ', oldest ' + new Date(Math.min(...ts) * 1000).toISOString().slice(5, 16) : '') + (syncType ? ' (sync ' + syncType + ')' : '')); } catch (e) {}
    if (gentle()) { holdHistory(sock, messages || []); return; }
    handleMessages(sock, messages || [], 'history');
  });
  sock.ev.on('messages.upsert', ({ messages, type }) => { if (global._conn) { global._conn.upserts++; global._conn.msgs += (messages || []).length; } waNote(messages, type); if (type !== 'notify' && gentle()) { holdHistory(sock, messages || []); return; } global._hm = (global._hm || 0) + 1; Promise.resolve(handleMessages(sock, messages || [], type === 'notify' ? 'live' : 'history')).catch(() => {}).then(() => { global._hm = Math.max(0, (global._hm || 0) - 1); }); });
}
process.on('SIGINT', async () => { log('flushing before exit…'); await flush(); try { await flushHeld('closing'); } catch (e) {} try { if (SL) await SL.memoryFlush(); } catch (e) {} process.exit(0); });
// A stray error must never take the whole feed down (the bridge went quiet for a day, 15 Sep 2026):
// log it, upload the status so it shows on the site, and carry on
process.on('uncaughtException', (e) => { try { log('💥 uncaught: ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); } catch (x) {} });
process.on('unhandledRejection', (e) => { try { log('💥 unhandled: ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e)); } catch (x) {} });
// a restart while logged out (pair-state.json from before): straight to the quiet wait, no fresh socket
(function boot() {
  try {
    let registered = false; try { registered = paired(JSON.parse(fs.readFileSync(path.join(__dirname, 'baileys_auth', 'creds.json'), 'utf8'))); } catch (e) {}
    // PAIR_QR=1 node bridge.js (Miriam, 16 Nov 2026): the QR in the console even after a logout. An unlinked leftover
    // (a code that was never used) is cleared first; the old pairings put aside (baileys_auth.old-*) are not touched.
    if (process.env.PAIR_QR && !process.env.PAIR_PHONE) {
      if (registered) { console.log('\nThis bridge already holds a link — starting it as usual. If WhatsApp shows no linked device, tell Claude.\n'); return start(); }
      try { const a = path.join(__dirname, 'baileys_auth'); if (fs.existsSync(a)) fs.rmSync(a, { recursive: true, force: true }); } catch (e) {}
      global._qrMode = true; global._qrRounds = 0; global._loggedOut = 0;
      console.log('\n📱 QR mode: the code appears below in a few seconds. A fresh one follows by itself for about ten minutes.\n');
      return start();
    }
    // stopped after a refusal (refused-state.json): a restart or an update does not try again either
    { const rs = refusedState(); if (registered && rs.stoppedAt && !process.env.PAIR_PHONE) { global._f403 = 1; global._f403At = rs.stoppedAt; global._stopWhy = rs.why || 'WhatsApp refused the connection'; global._stopCode = rs.code || 403;
        log('⛔ stopped since ' + new Date(rs.stoppedAt).toISOString() + ' (' + global._stopWhy + ') — waiting for "Try to connect once" on the admin\'s bridge tile; no attempt until then');
        try { sendStatus(); } catch (e) {} retryIdle(); return; } }
    if (registered || process.env.PAIR_PHONE) return start();
    // not paired: a logout put the old pairing aside (baileys_auth.old-<time>) — wait for the admin's request, never a socket every two minutes
    const olds = fs.readdirSync(__dirname).map((n) => (n.match(/^baileys_auth\.old-?(\d+)$/) || [])[1]).filter(Boolean).map(Number);
    let st = {}; try { st = JSON.parse(fs.readFileSync(path.join(__dirname, 'pair-state.json'), 'utf8')) || {}; } catch (e) {}
    const outAt = st.loggedOutAt || (olds.length ? Math.max(...olds) : 0);
    if (!outAt) return start();   // never paired on this droplet: the QR in the console
    global._loggedOut = outAt;
    if (!st.loggedOutAt) { try { fs.writeFileSync(path.join(__dirname, 'pair-state.json'), JSON.stringify({ loggedOutAt: outAt, emailedAt: Date.now(), note: 'announced before the quiet wait existed' })); } catch (e) {} }
    log('❌ logged out since ' + new Date(outAt).toISOString() + ' — waiting for a pairing request from the admin\'s bridge tile (no sockets until then)');
    try { sendStatus(); } catch (e) {}
    pairIdle();
  } catch (e) { start(); }
})();
