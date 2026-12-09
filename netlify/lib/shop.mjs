/**
 * Shared by the admin API and the public quote/invoice and status functions:
 * GitHub access to the private pipeline repo, shop settings, and quote/invoice arithmetic.
 */
import { createHash, randomBytes } from 'node:crypto';

export const REPO = process.env.CLOCK_PIPELINE_REPO || 'afternoongolfclub/clock-pipeline';
export const BRANCH = 'main';
export const SETTINGS_PATH = 'config/settings.json';

export function gh(path, init = {}) {
  return fetch(`https://api.github.com/repos/${REPO}/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.CLOCK_PIPELINE_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'clubclocks-shop',
      ...(init.headers || {}),
    },
  });
}

export async function readJSON(path) {
  const r = await gh(`contents/${path}?ref=${BRANCH}`);
  if (r.status === 404) return { data: null, sha: null };
  if (!r.ok) throw new Error(`GitHub ${r.status} reading ${path}`);
  const j = await r.json();
  return { data: JSON.parse(Buffer.from(j.content, 'base64').toString('utf8')), sha: j.sha };
}

// read, change and write back; retried if the file changed underneath
export async function updateJSON(path, change, message) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, sha } = await readJSON(path);
    const next = change(data);
    const r = await gh(`contents/${path}`, {
      method: 'PUT',
      body: JSON.stringify({ message, branch: BRANCH, ...(sha ? { sha } : {}),
        content: Buffer.from(JSON.stringify(next, null, 1) + '\n').toString('base64') }),
    });
    if (r.ok) return next;
    if (r.status !== 409 && r.status !== 422) throw new Error(`GitHub ${r.status} saving ${path}`);
  }
  throw new Error(`Could not save ${path}: it changed while saving. Try again.`);
}

export const num = (v) => { const n = Math.round((+v || 0) * 100) / 100; return Number.isFinite(n) ? n : 0; };
export const str = (v, n = 2000) => String(v ?? '').slice(0, n);

export const DEFAULT_SETTINGS = {
  business: { name: 'Club Clocks by Afternoon Golf Club', owner: 'Rudy', email: 'afternoongolfclub@gmail.com', phone: '', address: '',
    site: 'clocks.afternoongolfclub.com' },
  docs: {
    quoteDays: 30, invoiceDays: 14,
    quoteTerms: 'Prices are in US dollars. Accepting this quote puts your order in the build queue; we confirm the timing when we start.',
    payment: 'Pay by cash, check, Venmo or Zelle. Ask us for the details.',
    invoiceTerms: 'Thank you for your order.',
  },
  ooo: { on: false, from: '', until: '', message: '' },
  offer: { desk: true },          // what the order site offers: desk clocks (the desk stand) on or off
};

export function cleanSettings(b) {
  const d = DEFAULT_SETTINGS, x = b || {}, bz = x.business || {}, dc = x.docs || {}, o = x.ooo || {};
  const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : '');
  return {
    business: { name: str(bz.name ?? d.business.name, 100), owner: str(bz.owner ?? d.business.owner, 60), email: str(bz.email ?? d.business.email, 120),
      phone: str(bz.phone ?? d.business.phone, 40), address: str(bz.address ?? d.business.address, 200), site: str(bz.site ?? d.business.site, 100) },
    docs: { quoteDays: Math.max(1, Math.min(365, parseInt(dc.quoteDays ?? d.docs.quoteDays, 10) || 30)),
      invoiceDays: Math.max(0, Math.min(365, parseInt(dc.invoiceDays ?? d.docs.invoiceDays, 10) || 0)),
      quoteTerms: str(dc.quoteTerms ?? d.docs.quoteTerms, 1500), payment: str(dc.payment ?? d.docs.payment, 1500),
      invoiceTerms: str(dc.invoiceTerms ?? d.docs.invoiceTerms, 1500) },
    ooo: { on: !!o.on, from: date(o.from), until: date(o.until), message: str(o.message, 600) },
    offer: { desk: (x.offer || {}).desk !== false },
  };
}
export async function getSettings() {
  const { data } = await readJSON(SETTINGS_PATH);
  return cleanSettings(data || DEFAULT_SETTINGS);
}
// out of office is shown only while it's switched on and the "back on" date hasn't passed (Central time)
export function activeOoo(s) {
  const o = s.ooo || {};
  if (!o.on) return null;
  const today = new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);
  if (o.until && today > o.until) return null;
  return { from: o.from, until: o.until, message: o.message };
}

// quote / invoice lines: [{desc, qty, unit}] -> amounts and totals, all in dollars
export function cleanLines(lines) {
  return (Array.isArray(lines) ? lines : []).slice(0, 20).map((l) => {
    const qty = Math.max(0, Math.min(10000, num(l.qty))), unit = num(l.unit);
    return { desc: str(l.desc, 200).trim(), qty, unit, amount: num(qty * unit) };
  }).filter((l) => l.desc && (l.qty || l.unit));
}
export function totals(lines, ship) {
  const subtotal = num(lines.reduce((s, l) => s + l.amount, 0));
  return { subtotal, ship: num(ship), total: num(subtotal + num(ship)) };
}

// --- making a quote or invoice: the admin and the sales team both come here ----------------------
// Each lives in requests/<id>/admin.json with an unguessable link, links/<token>.json, that /q/<token> and
// /i/<token> open. `by` records who made it: {rep, name} for a sales rep, nothing for the shop.
const docToken = () => randomBytes(18).toString('base64url');   // 24 characters, unguessable
const addDays = (d) => new Date(Date.now() - 6 * 3600e3 + d * 864e5).toISOString().slice(0, 10);   // Central time
export async function makeDoc(id, kind, b, by) {
  const { data: order } = await readJSON(`requests/${id}/order.json`);
  if (!order) throw Object.assign(new Error('No such order'), { status: 404 });
  const lines = cleanLines(b.lines);
  if (!lines.length) throw Object.assign(new Error('Add at least one line'), { status: 400 });
  const settings = await getSettings();
  const t = totals(lines, b.ship);
  const token = docToken();
  const now = new Date().toISOString();
  let doc;
  const admin = await updateJSON(`requests/${id}/admin.json`, (a) => {
    a = a || { status: 'new', price: 0, ship: 0, promised: '', payments: [], notes: '', history: [] };
    const digits = String(a.number || '').replace(/\D/g, '') || id.slice(-4);
    const list = kind === 'quote' ? (a.quotes || []) : (a.invoices || []);
    const n = list.length + 1;
    const no = kind === 'quote' ? `Q-${digits}-${n}` : (n === 1 ? `INV-${digits}` : `INV-${digits}-${n}`);
    const days = parseInt(b.days, 10);
    // an automatic invoice starts as a draft: nobody sees it until it's sent from the admin
    doc = { no, token, status: kind === 'invoice' && b.auto === true ? 'draft' : 'sent', createdAt: now, lines, ...t, notes: str(b.notes, 1500).trim(),
      ...(by && by.rep ? { by: { rep: by.rep, name: str(by.name, 80) } } : {}),
      ...(b.auto === true ? { auto: true } : {}),          // made automatically for an approved order (Invoices tab)
      ...(kind === 'quote' ? { validUntil: addDays(Number.isFinite(days) ? days : settings.docs.quoteDays) }
                           : { dueDate: addDays(Number.isFinite(days) ? days : settings.docs.invoiceDays) }) };
    const older = list.map((q) => (kind === 'quote' && q.status === 'sent' ? { ...q, status: 'superseded' } : q));
    const next = { ...a, [kind === 'quote' ? 'quotes' : 'invoices']: [...older, doc], updatedAt: now };
    if (kind === 'quote' && (a.status || 'new') === 'new') {
      next.status = 'quoted';
      next.history = [...(a.history || []), { at: now, status: 'quoted', note: `Quote ${no} sent${by && by.name ? ` by ${by.name}` : ''}` }];
    }
    return next;
  }, `${kind === 'quote' ? 'Quote' : 'Invoice'} for ${id}${by && by.name ? ` (${by.name})` : ''}`);
  const r = await gh(`contents/links/${token}.json`, { method: 'PUT', body: JSON.stringify({ message: `Link for ${doc.no}`, branch: BRANCH,
    content: Buffer.from(JSON.stringify({ id, kind, no: doc.no, createdAt: now }, null, 1) + '\n').toString('base64') }) });
  if (!r.ok) throw new Error(`GitHub ${r.status} saving the link for ${doc.no}`);
  return { doc, admin };
}

// --- club portals --------------------------------------------------------------------------------
// clubs/<slug>.json: a club's own order page at /club/<slug>, opened with the club's code.
// The code is stored only as a hash; the browser keeps the same hash in an HttpOnly cookie.
export const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const CLUB_SALT = '::clubclocks-club';
export const clubHash = (slug, code) => createHash('sha256').update(`${slug}:${String(code).trim()}${CLUB_SALT}`).digest('hex');
export const clubCookie = (slug) => `ccclub_${slug.replace(/-/g, '_')}`;
// proves a portal order really came from a signed-in club page (checked when the request is filed)
export const clubFormKey = (club) => createHash('sha256').update(`${club.codeHash}:form${CLUB_SALT}`).digest('hex').slice(0, 32);
export async function readClub(slug) {
  if (!SLUG.test(slug || '')) return null;
  return (await readJSON(`clubs/${slug}.json`)).data;
}
export function hasClubCookie(req, club) {
  const want = `${clubCookie(club.slug)}=${club.codeHash}`;
  return !!club.codeHash && (req.headers.get('cookie') || '').split(/;\s*/).includes(want);
}
// the club's prices: its own where set, otherwise the published wholesale list
export async function clubPrices(club) {
  const { data: w } = await readJSON('config/wholesale_prices.json');
  const out = {};
  for (const k of ['516', '440', '363', 'wall']) {
    const own = club.prices && club.prices[k];
    const pub = w && w.prices && w.prices[k];
    const ws = own && +own.ws > 0 ? Math.round(+own.ws) : pub ? pub.ws : 0;
    if (ws > 0 && !(club.sizes && club.sizes[k] === false)) out[k] = { ws, rt: own && +own.rt > 0 ? Math.round(+own.rt) : (pub && pub.rt && !(own && +own.ws > 0) ? pub.rt : ws * 2) };
  }
  return { prices: out, setupFee: Math.round(+(w && w.setupFee) || 75), customFee: 15 };
}

// --- sales team ----------------------------------------------------------------------------------
// config/team.json: the shop's sales reps. Each signs in at /sales with a code the shop sets; only its
// hash is kept. The browser holds `ccrep=<id>.<hash>` (HttpOnly). Turning a rep off, or changing the
// code, signs them out everywhere.
export const TEAM_PATH = 'config/team.json';
export const LOCATIONS_PATH = 'config/locations.json';
export const REP_ID = /^r[a-z0-9]{4,20}$/;
const REP_SALT = '::clubclocks-rep';
export const repHash = (id, code) => createHash('sha256').update(`${id}:${String(code).trim()}${REP_SALT}`).digest('hex');
export async function getTeam() { return ((await readJSON(TEAM_PATH)).data || { reps: [] }).reps || []; }
export async function repFromCookie(req) {
  const m = /(?:^|;\s*)ccrep=(r[a-z0-9]{4,20})\.([0-9a-f]{64})(?:;|$)/.exec(req.headers.get('cookie') || '');
  if (!m) return null;
  const rep = (await getTeam()).find((r) => r.id === m[1]);
  return rep && rep.active !== false && rep.codeHash && rep.codeHash === m[2] ? rep : null;
}
export async function getLocations() { return ((await readJSON(LOCATIONS_PATH)).data || { locations: [] }).locations || []; }

// --- wholesale sheets (books/wholesale_sheets.json), saved one at a time so the shop and reps never overwrite each other
export const SHEETS_PATH = 'books/wholesale_sheets.json';
// rep: null for the shop (any sheet), or the rep saving (only their own sheets)
export async function saveSheet(sheet, rep) {
  const raw = JSON.stringify(sheet);
  if (raw.length > 30000) throw Object.assign(new Error('This sheet is too big to save'), { status: 413 });
  let out;
  await updateJSON(SHEETS_PATH, (d) => {
    const list = (d && Array.isArray(d.sheets)) ? d.sheets : [];
    const was = list.find((x) => x.id === sheet.id);
    if (rep && was && was.rep !== rep.id) throw Object.assign(new Error('That sheet belongs to someone else'), { status: 403 });
    out = { ...JSON.parse(raw), id: sheet.id, updatedAt: new Date().toISOString(),
      rep: rep ? rep.id : (was ? was.rep || '' : (REP_ID.test(sheet.rep || '') ? sheet.rep : '')), repName: rep ? rep.name : (was ? was.repName || '' : '') };
    if (!rep && sheet.rep !== undefined && sheet.rep !== out.rep) out.rep = REP_ID.test(sheet.rep || '') ? sheet.rep : '';
    if (list.length >= 400 && !was) throw Object.assign(new Error('Too many saved sheets'), { status: 409 });
    return { sheets: [...list.filter((x) => x.id !== sheet.id), out] };
  }, `Wholesale sheet ${sheet.id}${rep ? ' (' + rep.name + ')' : ''}`);
  return out;
}
export async function deleteSheet(id, rep) {
  await updateJSON(SHEETS_PATH, (d) => {
    const list = (d && Array.isArray(d.sheets)) ? d.sheets : [];
    const was = list.find((x) => x.id === id);
    if (rep && was && was.rep !== rep.id) throw Object.assign(new Error('That sheet belongs to someone else'), { status: 403 });
    return { sheets: list.filter((x) => x.id !== id) };
  }, `Wholesale sheet ${id} deleted`);
}

// a saved design, copied from an order's lettering, colors and crest
export async function designFromOrder(id) {
  const { data: o } = await readJSON(`requests/${id}/order.json`);
  if (!o || !o.size) return null;
  const crest = o.crest === 'crest.png' ? `requests/${id}/crest.png` : '';
  const crestOriginal = o.crest && o.crest !== 'crest.png' ? `requests/${id}/${o.crest}` : '';
  return { id, name: `${o.club_name || 'Design'} · ${o.size === 'wall' ? 'wall clock' : o.size + ' mm' + (o.mount === 'desk' ? ' desk' : '')}`, size: o.size, mount: o.mount === 'desk' ? 'desk' : 'post',
    club_name: o.club_name || '', dial_text: o.dial_text || '', lower_line: o.lower_line || '', filaments: o.filaments || {}, ams: o.ams || [],
    crest, crestOriginal, fromOrder: id, createdAt: new Date().toISOString() };
}


// --- the build brief for an order: pasted into a Claude chat in the 3D Prints project --------------
export const SIZE_LABEL = { 516: 'Post clock · 516 mm (20.3 in)', 440: 'Post clock · 440 mm (17.3 in)', 363: 'Post clock · 363 mm (14.3 in)',
  wall: 'Wall clock · 229 mm (9.0 in)' };
export function shopBrief(order, id, why) {
  const c = order.customer || {}, f = order.filaments || {};
  const json = { size: order.size, ...(order.mount === 'desk' ? { mount: 'desk' } : {}), club_name: order.club_name, dial_text: order.dial_text || '', lower_line: order.lower_line || '',
    crest: order.crest || '', ams: order.ams || [], printer: order.printer || 'p1s' };
  return [
    'Build the print files for this custom post clock order.', '',
    `REQUEST ${id}${order.order_number ? ` · ORDER ${order.order_number}` : ''}`,
    `- ${why}`,
    `- Filed in the private repo afternoongolfclub/clock-pipeline at requests/${id}/ (order.json${order.crest ? ', crest' : ''}, this brief).`,
    `- Run: python3 order_build.py requests/${id}/order.json`, '',
    'ORDER',
    `- ${order.spec ? 'Spec order (no customer yet)' : 'Club'}: ${c.club || '–'}`,
    ...(c.contact ? [`- Contact: ${c.contact}`] : []), ...(c.email ? [`- Email: ${c.email}`] : []),
    `- Quantity: ${c.quantity || 1}`, ...(c.needed_by ? [`- Needed by: ${c.needed_by}`] : []), ...(c.notes ? [`- Notes: ${c.notes}`] : []), '',
    'CLOCK', `- ${SIZE_LABEL[order.size] || order.size}`, '',
    'LETTERING (raised gold relief in the accent filament)',
    `- Arched over the dial: ${order.club_name || '(none)'}`,
    `- On the dial, under the XII: ${order.dial_text || '(none)'}`,
    `- Under the dial: ${order.lower_line || '(none)'}`, '',
    'CREST', order.crest ? `- requests/${id}/${order.crest}` : '- None', '',
    'FILAMENT (one per AMS slot)',
    `- Dial: ${f.dial || '–'}`, `- Housing: ${f.housing || '–'}`, `- Accents: ${f.accents || '–'}`, `- Numerals: ${f.numerals || '–'}`, '',
    `ORDER JSON (same as requests/${id}/order.json)`, JSON.stringify(json), '',
    'DELIVER',
    '- Use the post clock pipeline (order_build.py): it writes Bambu Studio 3MF plates for the P1S with AMS, colors in slots 1-4.',
    "- If it stops on a lettering warning, tell me the cap heights rather than shortening the wording yourself.",
    '- Flag anything that will not print cleanly at a 0.4 mm (0.016 in) nozzle before I slice it.',
  ].join('\n');
}
