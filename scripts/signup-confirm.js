// Newsletter sign-up confirmations (Miriam, 30 Nov 2026: "u have access to miriampessyswork@gmail.com"): the sites she signed up to
// (scripts/signup-domains.json) often send "confirm your subscription" first. Every 15 minutes this reads the last three days of
// that inbox, and for an email FROM one of those sites that asks to confirm, opens its confirm link once. Nothing else is opened,
// an unsubscribe link never, nothing is sent, and nothing runs on Shabbos.
const fs = require('fs'), path = require('path');
const STATE = path.join(__dirname, '..', 'signup-confirm-state.json');
const ASK = /yes,? subscribe|subscribe me|confirm|verify|verification|activate|opt-?in|double opt|validate|אישור|לאשר|אשר\/י|אשרו|אמת|לאימות|הפעל/i;
const NOT = /unsubscribe|remove|הסר|הסרה|ביטול|privacy|terms|facebook|instagram|twitter|whatsapp|linkedin|youtube|mailto:|tel:/i;
let busy = false, log = (s) => console.log(s);
const domains = () => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'signup-domains.json'), 'utf8')); } catch (e) { return []; } };
const state = () => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch (e) { return { done: {} }; } };
const ofList = (host, list) => { const h = String(host || '').toLowerCase().replace(/^www\./, ''); return list.find((d) => h === d || h.endsWith('.' + d)) || ''; };
function confirmLink(html, text) {
  const links = []; const re = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi; let m;
  while ((m = re.exec(String(html || '')))) links.push({ url: m[1].replace(/&amp;/g, '&'), text: m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() });
  if (!links.length) for (const u of String(text || '').match(/https?:\/\/[^\s<>")]+/g) || []) links.push({ url: u, text: '' });
  const ok = links.filter((l) => /^https?:\/\//i.test(l.url) && !NOT.test(l.url + ' ' + l.text));
  return (ok.find((l) => ASK.test(l.text)) || ok.find((l) => ASK.test(l.url)) || {}).url || '';
}
async function round() {
  if (busy) return; busy = true;
  const rep = { at: new Date().toISOString(), looked: 0, confirmed: [], failed: [] };
  try {
    try { if (require('./shabbos.js').isShabbos()) { rep.skipped = 'shabbos'; return; } } catch (e) {}
    const user = process.env.GMAIL_USER, pass = String(process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
    if (!user || !pass) { rep.skipped = 'no gmail login'; return; }
    const { ImapFlow } = require('imapflow'); const { simpleParser } = require('mailparser');
    const list = domains(); const st = state(); st.done = st.done || {};
    const client = new ImapFlow({ host: 'imap.gmail.com', port: 993, secure: true, auth: { user, pass }, logger: false, connectionTimeout: 30000, socketTimeout: 90000 });
    const kill = setTimeout(() => { try { client.close(); } catch (e) {} }, 3 * 60 * 1000);
    try {
      await client.connect(); await client.mailboxOpen('INBOX');
      const uids = await client.search({ since: new Date(Date.now() - 3 * 86400e3) }, { uid: true }) || [];
      const cand = [];
      for await (const msg of client.fetch(uids, { envelope: true, uid: true }, { uid: true })) {
        const from = ((msg.envelope && msg.envelope.from) || [])[0] || {}; const host = String(from.address || '').split('@')[1] || '';
        const subj = String((msg.envelope && msg.envelope.subject) || ''); const site = ofList(host, list);
        if (site && ASK.test(subj) && !st.done[String(msg.envelope.messageId || msg.uid)]) cand.push({ uid: msg.uid, id: String(msg.envelope.messageId || msg.uid), site, subj });
      }
      rep.looked = uids.length;
      for (const c of cand.slice(0, 20)) {
        const one = await client.fetchOne(String(c.uid), { source: true }, { uid: true }); const p = await simpleParser(one.source);
        const url = confirmLink(p.html || p.textAsHtml || '', p.text || '');
        st.done[c.id] = { at: new Date().toISOString(), site: c.site, subj: c.subj.slice(0, 120), url: url ? url.slice(0, 200) : '' };
        if (!url) { rep.failed.push(c.site + ': no confirm link'); continue; }
        try { const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30000) }); st.done[c.id].status = r.status; (r.ok ? rep.confirmed : rep.failed).push(c.site + ' (' + r.status + ')'); log('✉️ newsletter confirmed: ' + c.site + ' — ' + r.status); }
        catch (e) { st.done[c.id].status = 'error'; rep.failed.push(c.site + ': ' + String(e.message).slice(0, 60)); }
      }
    } finally { clearTimeout(kill); try { await client.logout(); } catch (e) {} }
    fs.writeFileSync(STATE, JSON.stringify(st, null, 1));
    rep.total = Object.values(st.done).filter((x) => /^2|^3/.test(String(x.status || ''))).length; rep.recent = Object.values(st.done).slice(-15);
  } catch (e) { rep.error = String(e && e.message).slice(0, 160); }
  finally { global._signupReport = rep; busy = false; }
}
function start(l) { if (l) log = l; setTimeout(round, 60 * 1000); const t = setInterval(round, 15 * 60 * 1000); if (t.unref) t.unref(); }
module.exports = { start, round, confirmLink };
