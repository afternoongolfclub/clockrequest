/**
 * A club's own order page (/club/<slug>, drawn by club.html), opened with the club's code.
 *
 *   POST /api/club/<slug>/login            {code}  -> sets the club's cookie (HttpOnly, 180 days)
 *   POST /api/club/<slug>/logout
 *   GET  /api/club/<slug>/me               the club, its saved designs, its wholesale prices, its orders
 *   GET  /api/club/<slug>/crest/<design>   a saved design's crest (the one-color print version)
 *   PUT  /api/club/<slug>/retail           the club's retail info sheet: its own prices, title, dates, notes
 *
 * Members (no code; only while the club has its online ordering on), at /club/<slug>/shop:
 *   GET  /api/club/<slug>/shop             the club's retail prices and the design members order
 *   GET  /api/club/<slug>/shop/crest       that design's crest
 *   POST /api/club/<slug>/shop/order       a member's order: filed as an order for the club, with the member's details
 *
 * Everything but login needs the cookie. Clubs are set up in the shop admin (Clubs tab).
 */
import { shopBrief, updateJSON, num, readJSON, gh, BRANCH, readClub, hasClubCookie, clubHash, clubCookie, clubFormKey, clubPrices, getSettings, activeOoo, str } from '../lib/shop.mjs';
import { notifyShop } from '../lib/mail.mjs';

export const config = { path: ['/api/club/*'] };
async function putFile(path, buf, message) {
  const r = await gh(`contents/${path}`, { method: 'PUT', body: JSON.stringify({ message, branch: BRANCH, content: Buffer.from(buf).toString('base64') }) });
  if (!r.ok) throw new Error(`GitHub ${r.status} saving ${path}`);
}
// request ids are local (Central) time, like the order site's: yyyymmdd-hhmm-xxxx
function memberOrderId() {
  const t = new Date(Date.now() - 6 * 3600e3).toISOString().replace(/\D/g, '');
  return `${t.slice(0, 8)}-${t.slice(8, 12)}-${Math.random().toString(36).slice(2, 6).padEnd(4, '0')}`;
}
const H = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };
const json = (d, s = 200, extra = {}) => Response.json(d, { status: s, headers: { ...H, ...extra } });
const DESIGN = /^[A-Za-z0-9-]{4,40}$/;
const CREST_PATH = /^requests\/\d{8}-\d{4}-[a-z0-9]{4}\/crest(_original)?\.(png|jpe?g|svg|webp)$/;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', webp: 'image/webp' };

// one member's clock, filed as an order for the club (online from /club/<slug>/shop, or a paper form entered by the club)
async function memberOrder({ req, club, slug, r, d, deskOn, sizes, b, via, photo }) {
        const name = str(b.name, 80).trim(), email = str(b.email, 120).trim(), phone = str(b.phone, 40).trim();
  const size = String(b.size || ''), desk = b.mount === 'desk' && deskOn && size !== 'wall';
  const qty = Math.max(1, Math.min(20, parseInt(b.qty, 10) || 1));
  const dial = r.personalize !== false ? str(b.dial, 24).trim() : '';
  if (!name) return { error: 'Add your name.' };
  if (via === 'online' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) && phone.replace(/\D/g, '').length < 7) return { error: 'Add an email or phone number so the club can reach you.' };
  if (!sizes.includes(size)) return { error: 'Pick a clock.' };
  const custom = !!(b.custom && r.custom && r.custom.on);
  // custom: the member's own lettering and colors, in the same blanks as the order site
  const cs = custom ? (b.customSpec || {}) : {};
  const FIL = /^PLA [A-Za-z+]+(?: [A-Za-z0-9+&'-]+)* #[0-9A-Fa-f]{6}$/;
  const cfil = {};
  for (const k of ['housing', 'accents', 'dial', 'numerals']) { const v = str((cs.filaments || {})[k], 80).trim(); if (FIL.test(v)) cfil[k] = v; }
  const cl = { club_name: str(cs.club_name, 28).trim().toUpperCase(), dial_text: str(cs.dial_text, 24).trim(), lower_line: str(cs.lower_line, 18).trim().toUpperCase() };
  if (custom && !cl.club_name) return { error: 'Fill in the lettering over the dial for your custom clock.' };
  const nice = (v) => v.replace(/\s*#[0-9A-Fa-f]{6}$/, '').replace(/^PLA (Basic|Matte|Metal|Silk\+?) /, '');
  const customReq = custom ? [`over the dial "${cl.club_name}"`, cl.dial_text && `on the dial "${cl.dial_text}"`, cl.lower_line && `under the dial "${cl.lower_line}"`,
    Object.keys(cfil).length && 'colors ' + Object.entries(cfil).map(([k, v]) => `${k} ${nice(v)}`).join(', '), str(cs.note, 300).trim()].filter(Boolean).join('; ') : '';
  const each = (desk ? (r.desk && r.desk[size]) || r.prices[size] : r.prices[size]) + (custom ? r.custom.price || 0 : 0);
  const id = memberOrderId(req);
  const now = new Date().toISOString();
  const member = { name, email, phone, number: str(b.member, 40).trim(), note: str(b.note, 500).trim(), ...(custom ? { custom: customReq } : {}) };
  const fil = { ...(d.filaments || {}), ...cfil };
  const hexOf = (v) => (/#[0-9A-Fa-f]{6}/.exec(v || '') || [''])[0].toUpperCase();
  const order = { size, ...(desk ? { mount: 'desk' } : {}),
    club_name: custom ? cl.club_name : d.club_name || '', dial_text: custom ? cl.dial_text : dial, lower_line: custom ? cl.lower_line : d.lower_line || '',
    crest: '', ams: custom && Object.keys(cfil).length ? ['housing', 'accents', 'dial', 'numerals'].map((k) => hexOf(fil[k])) : d.ams || [], printer: 'p1s', filaments: fil,
    ...(custom ? { custom: true } : {}),
    customer: { club: club.name, contact: club.contact || '', email: club.email || '', phone: club.phone || '', quantity: String(qty) },
    member, retail: { each, total: Math.round(each * qty * 100) / 100 }, source: 'member', via, club_portal: slug, design_id: d.id,
    ...(d.fromOrder && !custom ? { reorder_of: d.fromOrder } : {}), received: now };
  // the club's crest files come along from the design's order
  if (d.fromOrder) {
    const lst = await gh(`contents/requests/${d.fromOrder}?ref=${BRANCH}`);
    if (lst.ok) for (const f of await lst.json()) {
      if (f.type !== 'file' || !/^crest(_original)?\.(png|jpe?g|svg|webp)$/i.test(f.name)) continue;
      const g = await gh(`contents/requests/${d.fromOrder}/${f.name}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw' } });
      if (g.ok) { await putFile(`requests/${id}/${f.name}`, Buffer.from(await g.arrayBuffer()), `Member order ${id}: crest`); if (f.name === 'crest.png') order.crest = 'crest.png'; }
    }
  }
  if (photo) { await putFile(`requests/${id}/paper_form.jpg`, photo, `Member order ${id}: paper form photo`); order.paper_form = 'paper_form.jpg'; }
  await putFile(`requests/${id}/order.json`, Buffer.from(JSON.stringify(order, null, 1) + '\n'), `Member order ${id}: ${club.name}`);
  let number = '';
  await updateJSON('config/counter.json', (c) => { const n = Math.max(1001, +(c && c.next) || 0); number = `CC-${n}`;
    return { next: n + 1, note: 'Next Club Clocks order number. Order numbers live in requests/<id>/admin.json.' }; }, `Order number for ${id}`);
  const who = [name, member.number && `member ${member.number}`, email, phone].filter(Boolean).join(' · ');
  await updateJSON(`requests/${id}/admin.json`, () => ({ number, status: 'new', price: 0, ship: 0, promised: '', payments: [],
    notes: `Member order ${via === 'paper' ? "on a paper form, entered by " + club.name + (photo ? ' (photo of the form attached)' : '') : "through " + club.name + "'s page"}: ${who}. Pays the club ${'$'}${order.retail.total} retail.${custom ? ' CUSTOM REQUEST: ' + customReq + ' (confirm with the club before building).' : ''}${member.note ? ' Note: ' + member.note : ''}`,
    history: [{ at: now, status: 'new' }], updatedAt: now, ...(club.rep ? { rep: club.rep } : {}) }), `Order ${number}: ${id}`);
  await updateJSON(`clubs/${slug}.json`, (c) => ({ ...c, orders: [...(c.orders || []), id].slice(-500) }), `Club ${slug}: member order ${id}`);
  // the build brief (Copy build brief on the order) and an email to the shop; neither may fail the order
  const brief = shopBrief({ ...order, order_number: number }, id, `Member order ${via === 'paper' ? 'on a paper form entered by' : 'through'} ${club.name}${via === 'paper' ? '' : "'s page"}: ${who}.${custom ? ' CUSTOM REQUEST: ' + customReq + ' (confirm with the club before building).' : ''}`);
  await putFile(`requests/${id}/brief.txt`, Buffer.from(brief), `${id}: brief`).catch((e) => console.error(`brief for ${id}: ${e.message}`));
  await notifyShop(`New order ${number}: ${club.name} member${custom ? ' (CUSTOM)' : ''}`, [
    `${number} came in ${via === 'paper' ? `on a paper form entered by ${club.name}` : `through ${club.name}'s page`}.`,
    `Member: ${who}`, `Clock: ${size}${desk ? ' on the desk stand' : ''} × ${qty} · pays the club $${order.retail.total} retail`,
    ...(member.note ? [`Note: ${member.note}`] : []), `Open it in the admin: https://clocks.afternoongolfclub.com/admin/`, '', '----- BUILD BRIEF -----', brief,
  ].join('\n')).catch((e) => console.error(`new-order email for ${id}: ${e.message}`));
  return { number, id };
}

// Read a photo of the paper order form with Claude (Netlify AI Gateway or an ANTHROPIC_API_KEY on the site).
// Returns the fields for staff to check; nothing is filed until they press Enter.
async function readPaperForm(photo, kind, { sizes, deskOn, personalize }) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) return { error: "Reading forms from a photo isn't switched on yet, so fill in the order from the photo by hand.", status: 501, off: true };
  const base = (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, '');
  const ask = `This is a photo of a handwritten Club Clocks order form. Read it and reply with JSON only, no other text:
{"name":"","member":"","phone":"","email":"","items":[{"size":"","stand":"","dial":"","qty":1}],"note":"","unsure":[]}
- size: one of ${sizes.map((k) => JSON.stringify(k)).join(', ')} (${sizes.map((k) => (k === 'wall' ? 'wall clock' : k + ' mm post clock')).join(', ')}); the order table's Clock column.
- stand: ${deskOn ? '"post" or "desk" from the ticked Stand box' : 'always "post"'}.
- dial: ${personalize ? 'the "Line on the dial" text exactly as written, in capitals, at most 24 characters, "" if blank' : 'always ""'}.
- qty: a whole number, 1 if unclear. One item per filled-in table row; skip empty rows.
- Copy names, numbers, phone and email exactly. Leave a field "" if you can't read it, and list those field names in "unsure".`;
  const models = [process.env.CLUB_FORM_MODEL, 'claude-sonnet-4-5', 'claude-haiku-4-5'].filter(Boolean);
  let last = '';
  for (const model of models) {
    const r = await fetch(`${base}/v1/messages`, { method: 'POST', headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: 800, messages: [{ role: 'user', content: [
        { type: 'image', source: { type: 'base64', media_type: `image/${kind}`, data: photo.toString('base64') } }, { type: 'text', text: ask }] }] }) });
    if (!r.ok) { last = `${r.status}`; if (r.status === 404 || r.status === 400) continue; break; }
    const j = await r.json();
    const txt = (j.content || []).map((c) => c.text || '').join('');
    try {
      const f = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1));
      const items = (Array.isArray(f.items) ? f.items : []).map((it) => ({ size: sizes.includes(String(it.size)) ? String(it.size) : '',
        mount: deskOn && /desk/i.test(it.stand || '') ? 'desk' : 'post', dial: personalize ? str(it.dial, 24).toUpperCase() : '', qty: Math.max(1, Math.min(20, parseInt(it.qty, 10) || 1)) })).slice(0, 10);
      return { name: str(f.name, 80), member: str(f.member, 40), phone: str(f.phone, 40), email: str(f.email, 120), note: str(f.note, 300), items,
        unsure: (Array.isArray(f.unsure) ? f.unsure : []).map((x) => str(x, 30)).slice(0, 10) };
    } catch { last = 'unreadable reply'; }
  }
  console.error(`read-form: ${last}`);
  return { error: "Couldn't read that photo. Fill in the order from it by hand, or retake it flat and in good light.", status: 502 };
}

export default async (req) => {
  if (!process.env.CLOCK_PIPELINE_TOKEN) return json({ error: 'not configured' }, 503);
  const parts = new URL(req.url).pathname.replace(/^\/api\/club\/?/, '').split('/').filter(Boolean);
  const slug = parts[0] || '';
  try {
    const club = await readClub(slug);
    if (!club || club.active === false) return json({ error: 'No club page here. Check the link we sent you.' }, 404);

    if (parts[1] === 'login' && req.method === 'POST') {
      const b = await req.json().catch(() => ({}));
      if (!club.codeHash || clubHash(slug, str(b.code, 80)) !== club.codeHash) {
        await new Promise((r) => setTimeout(r, 900));
        return json({ error: "That code didn't match. Check the code we sent you." }, 401);
      }
      return json({ ok: true }, 200, { 'set-cookie': `${clubCookie(slug)}=${club.codeHash}; Path=/; Max-Age=15552000; HttpOnly; Secure; SameSite=Lax` });
    }
    if (parts[1] === 'logout' && req.method === 'POST') {
      return json({ ok: true }, 200, { 'set-cookie': `${clubCookie(slug)}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax` });
    }

    // ---- the members' shop: public, but only what the club chose to show, and only while it's switched on ----
    if (parts[1] === 'shop') {
      const r = club.retail || {};
      const s = await getSettings();
      const d = (club.designs || []).find((x) => x.id === r.design) || (club.designs || []).slice(-1)[0];
      const sizes = (r.sizes || []).filter((k) => r.prices && r.prices[k] > 0);
      if (!club.retail || r.online === false || !d || !sizes.length) return json({ error: `${club.name} isn't taking clock orders online right now. Ask at the pro shop.`, closed: true, name: club.name }, 404);
      const deskOn = s.offer.desk && r.showDesk !== false;
      if (parts.length === 2 && req.method === 'GET') {
        return json({ club: { name: club.name }, ooo: activeOoo(s),
          shop: { title: r.title || '', intro: r.intro || '', deadline: r.deadline || '', returnTo: r.returnTo || '', payment: r.payment || '', note: r.note || '',
            taxNote: r.taxNote || '', personalize: r.personalize !== false, sizes, prices: r.prices, desk: deskOn ? r.desk || {} : {}, showDesk: deskOn,
            custom: r.custom && r.custom.on ? { price: r.custom.price || 0, desc: r.custom.desc || '' } : null },
          design: { club_name: d.club_name || '', lower_line: d.lower_line || '', filaments: d.filaments || {}, hasCrest: !!(d.crest || d.crestOriginal), oneColor: !!d.crest } });
      }
      if (parts[2] === 'crest' && parts.length === 3 && req.method === 'GET') {
        const path = d.crest || d.crestOriginal;
        if (!path || !CREST_PATH.test(path)) return json({ error: 'No crest' }, 404);
        const g = await gh(`contents/${path}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw' } });
        if (!g.ok) return json({ error: 'No crest' }, 404);
        const ext = path.split('.').pop().toLowerCase();
        return new Response(await g.arrayBuffer(), { headers: { 'content-type': MIME[ext], 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff',
          ...(ext === 'svg' ? { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } : {}) } });
      }
      if (parts[2] === 'order' && parts.length === 3 && req.method === 'POST') {
        const b = await req.json().catch(() => ({}));
        if (b.website) return json({ ok: true, number: '' });                       // a bot filled the hidden field
        const out = await memberOrder({ req, club, slug, r, d, deskOn, sizes, b, via: 'online' });
        return out.error ? json({ error: out.error }, 400) : json({ ok: true, number: out.number });
      }
      return json({ error: 'Not found' }, 404);
    }
    if (!hasClubCookie(req, club)) return json({ error: 'Enter your club code', needCode: true, name: club.name }, 401);

    // ---- paper order forms, entered by the club: a photo of the form, read (if reading is set up) and checked by staff ----
    if ((parts[1] === 'paper' || parts[1] === 'read-form') && parts.length === 2 && req.method === 'POST') {
      const r = club.retail || {};
      const s = await getSettings();
      const d = (club.designs || []).find((x) => x.id === r.design) || (club.designs || []).slice(-1)[0];
      const sizes = (r.sizes || []).filter((k) => r.prices && r.prices[k] > 0);
      if (!d || !sizes.length) return json({ error: 'Set up your retail prices first (Retail info sheet).' }, 400);
      const deskOn = s.offer.desk && r.showDesk !== false;
      const b = await req.json().catch(() => ({}));
      const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.photo || ''));
      const photo = m ? Buffer.from(m[2], 'base64') : null;
      if (photo && photo.length > 4.5e6) return json({ error: 'That photo is too big. Try again from the camera.' }, 413);
      if (parts[1] === 'read-form') {
        if (!photo) return json({ error: 'Take a photo of the form first.' }, 400);
        const got = await readPaperForm(photo, m[1], { sizes, deskOn, personalize: r.personalize !== false });
        return got.error ? json(got, got.status || 502) : json({ ok: true, form: got });
      }
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, 10).filter((it) => it && sizes.includes(String(it.size)));
      if (!items.length) return json({ error: 'Add at least one clock.' }, 400);
      const who = b.member || {};
      const numbers = [];
      for (const it of items) {
        const out = await memberOrder({ req, club, slug, r, d, deskOn, sizes, via: 'paper', photo,
          b: { name: who.name, email: who.email, phone: who.phone, member: who.member, note: who.note, size: String(it.size), mount: it.mount, dial: it.dial, qty: it.qty } });
        if (out.error) return json({ error: out.error, entered: numbers }, 400);
        numbers.push(out.number);
      }
      return json({ ok: true, numbers });
    }

    if (parts[1] === 'me' && req.method === 'GET') {
      const pricing = await clubPrices(club);
      const orders = [];
      for (const id of (club.orders || []).slice(-30).reverse()) {
        const [{ data: o }, { data: a }] = await Promise.all([readJSON(`requests/${id}/order.json`), readJSON(`requests/${id}/admin.json`)]);
        if (!o) continue;
        const q = ((a && a.quotes) || []).filter((d) => d.status === 'sent' || d.status === 'accepted').pop();
        const inv = ((a && a.invoices) || []).filter((d) => d.status === 'sent').pop();
        orders.push({ number: (a && a.number) || '', received: String(o.received || '').slice(0, 10), size: o.size, mount: o.mount === 'desk' ? 'desk' : 'post', qty: (o.customer || {}).quantity || '1',
          lettering: o.club_name || '', member: (o.member && o.member.name) || '', custom: (o.member && o.member.custom) || '', dial: o.dial_text || '', status: (a && a.status) || 'new',
          quote: q ? { no: q.no, url: `/q/${q.token}`, status: q.status } : null, invoice: inv ? { no: inv.no, url: `/i/${inv.token}` } : null });
      }
      const s = await getSettings();
      return json({
        club: { name: club.name, slug, contact: club.contact || '', email: club.email || '', phone: club.phone || '', welcome: club.welcome || '' },
        designs: (club.designs || []).map(({ crest, crestOriginal, ams, ...d }) => ({ ...d, hasCrest: !!(crest || crestOriginal), oneColor: !!crest })),
        ...pricing, desk: s.offer.desk, retail: club.retail || null, setupWaived: !!club.setupWaived, formKey: clubFormKey(club), orders, ooo: activeOoo(s),
        business: { name: s.business.name, email: s.business.email, phone: s.business.phone },
      });
    }
    // the club's own retail order form (club.html at /club/<slug>/retail): prices the club sets for its members
    if (parts[1] === 'retail' && parts.length === 2 && req.method === 'PUT') {
      const b = await req.json().catch(() => ({}));
      const prices = {}, desk = {};
      for (const k of ['516', '440', '363', 'wall']) {
        const v = num((b.prices || {})[k]); if (v > 0 && v < 100000) prices[k] = Math.round(v * 100) / 100;
        const d = num((b.desk || {})[k]); if (d > 0 && d < 100000 && k !== 'wall') desk[k] = Math.round(d * 100) / 100;
      }
      const designs = new Set((club.designs || []).map((d) => d.id));
      const retail = {
        prices, desk, sizes: (Array.isArray(b.sizes) ? b.sizes : []).filter((k) => ['516', '440', '363', 'wall'].includes(k)),
        showDesk: b.showDesk !== false, design: designs.has(b.design) ? b.design : '',
        title: str(b.title, 80).trim(), intro: str(b.intro, 500).trim(), deadline: /^\d{4}-\d{2}-\d{2}$/.test(b.deadline || '') ? b.deadline : '',
        returnTo: str(b.returnTo, 200).trim(), payment: str(b.payment, 300).trim(), note: str(b.note, 500).trim(),
        personalize: b.personalize !== false, taxNote: str(b.taxNote, 120).trim(), online: b.online !== false,
        custom: { on: !!(b.custom && b.custom.on), price: Math.max(0, Math.min(10000, Math.round(num(b.custom && b.custom.price) * 100) / 100)),
          desc: str(b.custom && b.custom.desc, 200).trim() },
        updatedAt: new Date().toISOString(),
      };
      await updateJSON(`clubs/${slug}.json`, (c) => ({ ...c, retail }), `Club ${slug}: retail order form`);
      return json({ ok: true, retail });
    }
    if (parts[1] === 'crest' && DESIGN.test(parts[2] || '') && req.method === 'GET') {
      const d = (club.designs || []).find((x) => x.id === parts[2]);
      const path = d && (d.crest || d.crestOriginal);
      if (!path || !CREST_PATH.test(path)) return json({ error: 'No crest' }, 404);
      const r = await gh(`contents/${path}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw' } });
      if (!r.ok) return json({ error: 'No crest' }, 404);
      const ext = path.split('.').pop().toLowerCase();
      return new Response(await r.arrayBuffer(), { headers: { 'content-type': MIME[ext], 'cache-control': 'private, max-age=3600',
        'x-content-type-options': 'nosniff', ...(ext === 'svg' ? { 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" } : {}) } });
    }
    return json({ error: 'Not found' }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: 'Something went wrong. Try again in a minute.' }, 502);
  }
};
