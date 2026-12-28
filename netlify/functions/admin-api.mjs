/**
 * Shop admin API for Club Clocks. Everything lives in the private repo
 * afternoongolfclub/clock-pipeline, next to the requests the order form files:
 *
 *   requests/<id>/order.json     what the club asked for (written by submission-created)
 *   requests/<id>/admin.json     the shop's side: status, quote, payments, notes, promised date
 *   config/costing.json          filament, parts and margin settings
 *   config/counter.json          the next order number (orders are CC-1001, CC-1002, …; the number lives in admin.json)
 *   books/purchases.json         what the shop has bought: filament, parts, packaging, tools
 *   books/receipts/<file>        receipt photos and PDFs, named after their purchase
 *   requests/<id>/photos/<file>  photos of the finished clock
 *
 * Routes (all behind the admin password, checked again here as well as at the edge):
 *   GET  /api/admin/orders              every order with its admin record
 *   GET  /api/admin/orders/<id>         one order, plus its build brief
 *   PUT  /api/admin/orders/<id>         save the admin record
 *   POST /api/admin/orders              add an order made in the shop: a duplicate of an order ({from}),
 *                                       a spec order with no customer ({spec:true}), or both
 *   GET  /api/admin/file/<id>/<name>    a crest file
 *   GET  /api/admin/costing             costing settings
 *   PUT  /api/admin/costing             save costing settings
 *   GET  /api/admin/settings            shop settings: business details, document wording, out of office
 *   PUT  /api/admin/settings            save them
 *   POST /api/admin/orders/<id>/quotes          make a quote: {lines:[{desc,qty,unit}], ship, notes, days}
 *   POST /api/admin/orders/<id>/invoices        make an invoice: same shape
 *   POST /api/admin/orders/<id>/docs/<no>/withdraw   withdraw a quote or invoice (its link then says so)
 *   GET  /api/admin/invoices/mail       is email set up: {configured, from}
 *   POST /api/admin/invoices/send       email invoices through the shop's Gmail: {items:[{id,no}], subject, text}
 *                                       ({placeholders} filled per invoice; up to 6 a call, the page sends in batches)
 *   POST /api/admin/invoices/mark-sent  record invoices as sent by hand: {items:[{id,no}]}
 *   POST /api/admin/invoices/payments   record payments against invoices: {items:[{id,no,amount}], date, method, note}
 *   Quotes and invoices live in admin.json; each has an unguessable link, links/<token>.json, that the
 *   public /api/doc function (netlify/functions/doc.mjs) serves at /q/<token> and /i/<token>.
 *   GET  /api/admin/wholesale           the published wholesale price list (config/wholesale_prices.json)
 *   PUT  /api/admin/wholesale           publish a new one (the /wholesale page reads it through /api/wholesale-prices)
 *   GET  /api/admin/sheets              saved wholesale sheets (customized price sheets for a customer)
 *   PUT  /api/admin/sheets              save them
 *   GET  /api/admin/purchases           every purchase
 *   POST /api/admin/purchases           add a purchase
 *   PUT  /api/admin/purchases/<pid>     change a purchase
 *   DELETE /api/admin/purchases/<pid>   remove a purchase (and its receipts)
 *   POST /api/admin/purchases/<pid>/receipt          attach a receipt (raw image/jpeg, image/png or application/pdf body)
 *   DELETE /api/admin/purchases/<pid>/receipt/<name> remove a receipt
 *   GET  /api/admin/receipt/<name>                   a receipt file
 *   POST /api/admin/orders/<id>/photos               add a photo of the finished clock (raw image body)
 *   DELETE /api/admin/orders/<id>/photos/<name>      remove a photo
 *   GET  /api/admin/file/<id>/photos/<name>          a photo
 */
import { randomBytes } from 'node:crypto';
import { openMail, mailConfigured, mailFrom, EMAIL } from '../lib/mail.mjs';
import { getSettings, cleanSettings, cleanLines, totals, makeDoc, SETTINGS_PATH, SLUG, clubHash, designFromOrder, saveSheet, deleteSheet, SHEETS_PATH,
  TEAM_PATH, LOCATIONS_PATH, REP_ID, repHash, getTeam, getLocations } from '../lib/shop.mjs';


const REPO = process.env.CLOCK_PIPELINE_REPO || 'afternoongolfclub/clock-pipeline';
const BRANCH = 'main';
const STATUSES = ['new', 'quoted', 'approved', 'printing', 'ready', 'delivered', 'cancelled'];
const ID = /^[A-Za-z0-9-]{1,40}$/;
const FILE = /^crest(_original)?\.(png|jpe?g|svg|webp)$/;
const PRINT = /^all_plates\.3mf$/;          // print files the PC build copies into requests/<id>/ (not copied to reorders)
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', webp: 'image/webp', pdf: 'application/pdf', '3mf': 'model/3mf' };
const PHOTO = /^\d{8}-\d{6}-[a-z0-9]{4}\.(jpg|png)$/;
const RECEIPT = /^p[a-z0-9]{6,24}-[a-z0-9]{4}\.(jpg|png|pdf)$/;
const UPLOAD_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'application/pdf': 'pdf' };
const MAX_UPLOAD = 4.5 * 1024 * 1024;
const rand4 = () => Math.random().toString(36).slice(2, 6).padEnd(4, '0');

const SIZES = ['516', '440', '363', 'wall'];
const SIZE_LABEL = { 516: 'Post clock · 516 mm (20.3 in)', 440: 'Post clock · 440 mm (17.3 in)', 363: 'Post clock · 363 mm (14.3 in)',
  wall: 'Wall clock · 229 mm (9.0 in)' };
const PRICING = ['wholesale', 'retail', 'custom', 'none'];

const COUNTER = 'config/counter.json';
const FIRST_NUMBER = 1001;
const fmtNumber = (n) => `CC-${n}`;

const PURCHASES = 'books/purchases.json';
const CATS = ['filament', 'parts', 'packaging', 'tools', 'maintenance', 'shipping', 'other'];
const PID = /^p[a-z0-9]{6,24}$/;

const NOSTORE = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };
const json = (data, status = 200) => Response.json(data, { status, headers: NOSTORE });

async function sha256(v) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v));
  return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function signedIn(req) {
  const code = process.env.ADMIN_CODE;
  if (!code) return false;
  const want = `ccadmin=${await sha256(code + '::clubclocks-admin')}`;
  return (req.headers.get('cookie') || '').split(/;\s*/).includes(want);
}

function gh(path, init = {}) {
  const token = process.env.CLOCK_PIPELINE_TOKEN;
  return fetch(`https://api.github.com/repos/${REPO}/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'clubclocks-admin',
      ...(init.headers || {}),
    },
  });
}

async function blob(sha) {
  const r = await gh(`git/blobs/${sha}`);
  if (!r.ok) throw new Error(`GitHub ${r.status} reading a file`);
  return Buffer.from((await r.json()).content, 'base64');
}

async function tree() {
  const r = await gh(`git/trees/${BRANCH}?recursive=1`);
  if (!r.ok) throw new Error(`GitHub ${r.status} listing the repo`);
  return (await r.json()).tree || [];
}

async function readJSON(path) {
  const r = await gh(`contents/${path}?ref=${BRANCH}`);
  if (r.status === 404) return { data: null, sha: null };
  if (!r.ok) throw new Error(`GitHub ${r.status} reading ${path}`);
  const j = await r.json();
  return { data: JSON.parse(Buffer.from(j.content, 'base64').toString('utf8')), sha: j.sha };
}

async function writeJSON(path, data, message) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { sha } = await readJSON(path);
    const r = await gh(`contents/${path}`, {
      method: 'PUT',
      body: JSON.stringify({
        message, branch: BRANCH, ...(sha ? { sha } : {}),
        content: Buffer.from(JSON.stringify(data, null, 1) + '\n').toString('base64'),
      }),
    });
    if (r.ok) return;
    if (r.status !== 409 && r.status !== 422) throw new Error(`GitHub ${r.status} saving ${path}`);
  }
  throw new Error(`Could not save ${path}: it changed while saving. Try again.`);
}

// read, change and write back; retried if the file changed underneath (phone and laptop at once)
async function updateJSON(path, change, message) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, sha } = await readJSON(path);
    const next = change(data);
    const r = await gh(`contents/${path}`, {
      method: 'PUT',
      body: JSON.stringify({
        message, branch: BRANCH, ...(sha ? { sha } : {}),
        content: Buffer.from(JSON.stringify(next, null, 1) + '\n').toString('base64'),
      }),
    });
    if (r.ok) return next;
    if (r.status !== 409 && r.status !== 422) throw new Error(`GitHub ${r.status} saving ${path}`);
  }
  throw new Error(`Could not save ${path}: it changed while saving. Try again.`);
}

async function putFile(path, buf, message) {
  const r = await gh(`contents/${path}`, {
    method: 'PUT', body: JSON.stringify({ message, branch: BRANCH, content: Buffer.from(buf).toString('base64') }),
  });
  if (!r.ok) throw new Error(`GitHub ${r.status} saving ${path}`);
}

async function deleteFile(path, message) {
  const g = await gh(`contents/${path}?ref=${BRANCH}`);
  if (g.status === 404) return;
  if (!g.ok) throw new Error(`GitHub ${g.status} reading ${path}`);
  const { sha } = await g.json();
  const r = await gh(`contents/${path}`, { method: 'DELETE', body: JSON.stringify({ message, branch: BRANCH, sha }) });
  if (!r.ok && r.status !== 404) throw new Error(`GitHub ${r.status} removing ${path}`);
}

// an uploaded file from the request body: checked by type and size, and by its first bytes
async function upload(req, allowPdf) {
  const type = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const ext = UPLOAD_TYPES[type];
  if (!ext || (ext === 'pdf' && !allowPdf)) throw Object.assign(new Error('Send a JPEG or PNG photo' + (allowPdf ? ', or a PDF' : '')), { status: 415 });
  const buf = Buffer.from(await req.arrayBuffer());
  if (!buf.length) throw Object.assign(new Error('The file was empty'), { status: 400 });
  if (buf.length > MAX_UPLOAD) throw Object.assign(new Error('That file is over 4.5 MB'), { status: 413 });
  const magic = { jpg: [0xff, 0xd8, 0xff], png: [0x89, 0x50, 0x4e, 0x47], pdf: [0x25, 0x50, 0x44, 0x46] }[ext];
  if (!magic.every((b, i) => buf[i] === b)) throw Object.assign(new Error('That file is not the type it claims to be'), { status: 415 });
  return { buf, ext };
}

function serveFile(buf, name) {
  const ext = name.split('.').pop().toLowerCase();
  const headers = { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'private, max-age=3600',
    'x-content-type-options': 'nosniff', 'content-disposition': `inline; filename="${name}"` };
  if (ext !== 'pdf') headers['content-security-policy'] = "default-src 'none'; style-src 'unsafe-inline'";
  return new Response(buf, { headers });
}

const num = (v) => (Number.isFinite(+v) ? Math.round(+v * 100) / 100 : 0);
const str = (v, n = 2000) => String(v ?? '').slice(0, n);

function cleanAdmin(b, prev) {
  const status = STATUSES.includes(b.status) ? b.status : (prev?.status || 'new');
  const history = Array.isArray(prev?.history) ? prev.history.slice(-50) : [];
  if (!prev || prev.status !== status) history.push({ at: new Date().toISOString(), status });
  return {
    ...(prev?.number ? { number: prev.number } : {}),   // order number: set once by the shop, never by the page
    status,
    price: num(b.price),
    pricing: PRICING.includes(b.pricing) ? b.pricing : (prev?.pricing || 'custom'),   // which price list the quote came from
    setup: !!b.setup,                 // first-run setup fee included in the price
    ship: num(b.ship),
    ...(b.consign ? { consign: true, sold: Math.max(0, Math.min(9999, parseInt(b.sold, 10) || 0)) } : {}),   // on consignment: owed only as clocks sell               // shipping and handling charged on top, set per order by quantity and destination
    promised: str(b.promised, 10),
    rep: REP_ID.test(b.rep || '') ? b.rep : '',          // the sales rep this order counts for
    location: /^l[a-z0-9]{4,20}$/.test(b.location || '') ? b.location : '',   // where it gets printed
    payments: (Array.isArray(b.payments) ? b.payments : []).slice(0, 50).map((p) => ({
      date: str(p.date, 10), amount: num(p.amount), method: str(p.method, 20), note: str(p.note, 200),
    })).filter((p) => p.amount),
    notes: str(b.notes, 5000),
    history,
    quotes: Array.isArray(prev?.quotes) ? prev.quotes : [],        // made by their own routes, never by this save
    invoices: Array.isArray(prev?.invoices) ? prev.invoices : [],
    updatedAt: new Date().toISOString(),
  };
}

// --- quotes and invoices: made by makeDoc in ../lib/shop.mjs (the sales team's API uses the same one) -------
// --- invoices in bulk ----------------------------------------------------------------------------
const INV_NO = /^INV-[A-Za-z0-9-]{1,30}$/;
const MAX_SEND = 6;                 // emails per call: each one is a send plus a save, so the page sends in batches
const fmtMoney = (v) => '$' + (Math.round((+v || 0) * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const paidOf = (a) => Math.round(((a && a.payments) || []).reduce((t, p) => t + (+p.amount || 0), 0) * 100) / 100;
const fillIn = (tpl, v) => String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => (v[k] !== undefined ? v[k] : m));
function invItems(b, max) {
  const items = (Array.isArray(b.items) ? b.items : []).filter((x) => x && ID.test(x.id || '') && INV_NO.test(x.no || ''));
  if (!items.length) throw Object.assign(new Error('Pick at least one invoice'), { status: 400 });
  if (items.length > max) throw Object.assign(new Error(`At most ${max} invoices at a time`), { status: 400 });
  return items;
}
// the words for one invoice's email; {placeholders} in the subject and message are filled from the order
function invoiceVars(order, admin, doc, settings, origin) {
  const cu = order.customer || {};
  const first = String(cu.contact || '').trim().split(/\s+/)[0] || '';
  const paid = paidOf(admin);
  return {
    hi: first ? `Hi ${first},` : 'Hi,', name: first, club: cu.club || order.club_name || 'your club',
    invoice: doc.no, order: (admin && admin.number) || '', link: `${origin}/i/${doc.token}`,
    total: fmtMoney(doc.total), paid: fmtMoney(paid), balance: fmtMoney(Math.max(0, doc.total - paid)),
    due: doc.dueDate || '', business: settings.business?.name || 'Club Clocks', owner: settings.business?.owner || '',
  };
}
const markInvoice = (a, no, change) => ({ ...a, invoices: (a.invoices || []).map((d) => (d.no === no ? change(d) : d)), updatedAt: new Date().toISOString() });

async function sendInvoices(b, origin) {
  const items = invItems(b, MAX_SEND);
  const settings = await getSettings();
  const mail = await openMail();
  const results = [];
  try {
    for (const it of items) {
      try {
        const [{ data: order }, { data: admin }] = await Promise.all([readJSON(`requests/${it.id}/order.json`), readJSON(`requests/${it.id}/admin.json`)]);
        const doc = order && admin && (admin.invoices || []).find((d) => d.no === it.no);
        if (!doc) throw new Error('Invoice not found');
        if (doc.status === 'withdrawn') throw new Error('Withdrawn');
        const to = String((b.to && b.to[`${it.id}/${it.no}`]) || order.customer?.email || '').trim();
        if (!EMAIL.test(to)) throw new Error('No email address on this order');
        const v = invoiceVars(order, admin, doc, settings, origin);
        await mail.send({ to, subject: fillIn(b.subject, v), text: fillIn(b.text, v), fromName: v.business, replyTo: settings.business?.email });
        const at = new Date().toISOString();
        const next = await updateJSON(`requests/${it.id}/admin.json`,
          (a) => markInvoice(a, it.no, (d) => ({ ...d, emailed: [...(d.emailed || []).slice(-9), { at, to }] })), `Emailed ${it.no} to ${to}`);
        results.push({ ...it, ok: true, to, admin: next });
      } catch (e) {
        results.push({ ...it, ok: false, error: e.message });
      }
    }
  } finally {
    await mail.close();
  }
  return results;
}

function cleanPurchase(b, id) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : new Date().toISOString().slice(0, 10);
  return {
    id, date,
    vendor: str(b.vendor, 100).trim(),
    item: str(b.item, 200).trim(),
    category: CATS.includes(b.category) ? b.category : 'other',
    amount: num(b.amount),
    qty: Math.max(0, num(b.qty)),
    kg: Math.max(0, Math.round((+b.kg || 0) * 1000) / 1000),
    order: ID.test(b.order || '') ? b.order : '',
    note: str(b.note, 500).trim(),
    updatedAt: new Date().toISOString(),
  };
}
const purchaseList = (d) => (d && Array.isArray(d.purchases) ? d.purchases : []);

// --- order numbers ---------------------------------------------------------------------------
// One counter file, advanced with GitHub's sha check so two saves can't hand out the same number.
async function takeNumbers(count, floor = 0) {
  let first = 0;
  await updateJSON(COUNTER, (d) => {
    first = Math.max(FIRST_NUMBER, +(d && d.next) || 0, floor + 1);
    return { next: first + count, note: 'Next Club Clocks order number. Order numbers live in requests/<id>/admin.json.' };
  }, `Order numbers ${fmtNumber(first)}${count > 1 ? '…' : ''}`);
  return Array.from({ length: count }, (_, i) => fmtNumber(first + i));
}
const numberOf = (a) => +(String((a && a.number) || '').replace(/\D/g, '')) || 0;

// orders filed before numbers existed (or by the order form) get theirs the first time the list loads, oldest first
async function numberUnnumbered(rows) {
  const todo = rows.filter((r) => !numberOf(r.admin)).sort((a, b) => String(a.order.received || a.id).localeCompare(String(b.order.received || b.id)));
  if (!todo.length) return;
  const floor = Math.max(0, ...rows.map((r) => numberOf(r.admin)));
  const nums = await takeNumbers(todo.length, floor);
  for (const [i, r] of todo.entries()) {
    const next = await updateJSON(`requests/${r.id}/admin.json`, (d) => (numberOf(d) ? d : {
      ...(d || { status: 'new', price: 0, ship: 0, promised: '', payments: [], notes: '', history: [{ at: new Date().toISOString(), status: 'new' }] }),
      number: nums[i],
    }), `Order ${nums[i]}: ${r.id}`);
    r.admin = next;
  }
}

// --- orders made in the shop: duplicates (reorders) and spec orders --------------------------
const hex = (t) => (/#[0-9A-Fa-f]{6}/.exec(t || '') || [''])[0].toUpperCase();

function newId(req) {
  const lt = req.headers.get('x-local-time') || '';
  const t = new Date().toISOString().replace(/\D/g, '');
  const stamp = /^\d{8}-\d{6}$/.test(lt) ? lt.slice(0, 13) : `${t.slice(0, 8)}-${t.slice(8, 12)}`;
  return `${stamp}-${rand4()}`;
}

function shopBrief(order, id, why) {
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

// a spec order's crest: uploaded in the admin (the one-color print version plus the original), or copied from an order
async function crestFrom(b) {
  const DATA = /^data:image\/(png|jpeg|svg\+xml|webp);base64,([A-Za-z0-9+/=]+)$/;
  const up = b.crest || {};
  const pm = DATA.exec(String(up.print || '')), om = DATA.exec(String(up.original || ''));
  if (pm && pm[1] === 'png') {
    const pb = Buffer.from(pm[2], 'base64');
    if (pb.length > 4e6) throw Object.assign(new Error('That crest is too big'), { status: 413 });
    const files = [['crest.png', pb]];
    if (om) { const ob = Buffer.from(om[2], 'base64'); const ext = { png: 'png', jpeg: 'jpg', 'svg+xml': 'svg', webp: 'webp' }[om[1]];
      if (ob.length <= 8e6) files.push([`crest_original.${ext}`, ob]); }
    return { files, crest: 'crest.png' };
  }
  if (b.crestFrom && ID.test(b.crestFrom)) {
    const files = [];
    const listing = await gh(`contents/requests/${b.crestFrom}?ref=${BRANCH}`);
    if (listing.ok) for (const f of await listing.json()) {
      if (f.type !== 'file' || !FILE.test(f.name)) continue;
      const r = await gh(`contents/requests/${b.crestFrom}/${f.name}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw' } });
      if (r.ok) files.push([f.name, Buffer.from(await r.arrayBuffer())]);
    }
    if (files.length) return { files, crest: files.some(([n]) => n === 'crest.png') ? 'crest.png' : files[0][0] };
  }
  return null;
}

// change a spec order's design after it's made: what it's for, size, stand, quantity, lettering, colors, crest
async function editSpec(req, id, b) {
  const dir = `requests/${id}`;
  const { data: o } = await readJSON(`${dir}/order.json`);
  if (!o) throw Object.assign(new Error('No such order'), { status: 404 });
  if (!o.spec) throw Object.assign(new Error('Only spec orders can be changed here'), { status: 400 });
  const f = b.filaments || {};
  const fil = { housing: str(f.housing, 80), accents: str(f.accents, 80), dial: str(f.dial, 80), numerals: str(f.numerals, 80) };
  const size = SIZES.includes(String(b.size)) ? String(b.size) : o.size;
  const next = { ...o, size, club_name: str(b.club_name, 40).toUpperCase(), dial_text: str(b.dial_text, 24), lower_line: str(b.lower_line, 30), filaments: fil,
    customer: { ...(o.customer || {}), club: str(b.label, 120).trim() || (o.customer || {}).club || 'Spec stock',
      quantity: String(Math.max(1, Math.min(500, parseInt(b.quantity, 10) || 1))), needed_by: /^\d{4}-\d{2}-\d{2}$/.test(b.needed_by || '') ? b.needed_by : '', notes: str(b.notes, 1000) } };
  delete next.mount; if (b.mount === 'desk' && size !== 'wall') next.mount = 'desk';
  const ams = [hex(fil.housing), hex(fil.accents), hex(fil.dial), hex(fil.numerals)];
  if (ams.every(Boolean)) next.ams = ams; else delete next.ams;
  if (b.crestKeep === false) next.crest = '';                 // "No crest"
  const got = await crestFrom(b);
  if (got) { for (const [name, buf] of got.files) await putFile(`${dir}/${name}`, buf, `${id}: crest ${b.crestFrom ? 'from ' + b.crestFrom : 'uploaded'}`); next.crest = got.crest; }
  await putFile(`${dir}/order.json`, Buffer.from(JSON.stringify(next, null, 1) + '\n'), `Spec order ${id}: design changed`);
  await putFile(`${dir}/brief.txt`, Buffer.from(shopBrief(next, id, 'Spec order made in the shop admin (no customer yet); design changed in the admin.')), `${id}: brief`);
  return next;
}

async function createOrder(req, b) {
  const id = newId(req);
  const dir = `requests/${id}`;
  const qty = String(Math.max(1, Math.min(500, parseInt(b.quantity, 10) || 1)));
  const spec = !!b.spec;
  let order, crestFiles = [], why;
  if (b.from) {
    if (!ID.test(b.from)) throw Object.assign(new Error('Bad order to copy'), { status: 400 });
    const { data: src } = await readJSON(`requests/${b.from}/order.json`);
    if (!src) throw Object.assign(new Error('No such order to copy'), { status: 404 });
    order = JSON.parse(JSON.stringify(src));
    delete order.spec;
    const sc = src.customer || {};
    order.customer = spec ? { club: str(b.label, 120).trim() || `${sc.club || src.club_name || ''} (spec)`, contact: '', email: '', phone: '' }
                          : { club: sc.club || '', contact: sc.contact || '', email: sc.email || '', phone: sc.phone || '' };
    order.reorder_of = b.from;
    const listing = await gh(`contents/requests/${b.from}?ref=${BRANCH}`);
    if (listing.ok) {
      for (const f of await listing.json()) {
        if (f.type !== 'file' || !FILE.test(f.name)) continue;
        const r = await gh(`contents/requests/${b.from}/${f.name}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw' } });
        if (r.ok) crestFiles.push([f.name, Buffer.from(await r.arrayBuffer())]);
      }
    }
    why = `${spec ? 'Spec order copied' : 'Reorder'} from request ${b.from}: same design, crest and colors.`;
  } else {
    if (!spec) throw Object.assign(new Error('Say which order to copy, or make it a spec order'), { status: 400 });
    const f = b.filaments || {};
    const fil = { housing: str(f.housing, 80), accents: str(f.accents, 80), dial: str(f.dial, 80), numerals: str(f.numerals, 80) };
    order = {
      size: SIZES.includes(String(b.size)) ? String(b.size) : '516',
      ...(b.mount === 'desk' && String(b.size) !== 'wall' ? { mount: 'desk' } : {}),
      club_name: str(b.club_name, 40).toUpperCase(), dial_text: str(b.dial_text, 24), lower_line: str(b.lower_line, 30),
      crest: '', printer: 'p1s',
      filaments: fil,
      customer: { club: str(b.label, 120).trim() || 'Spec stock', contact: '', email: '', phone: '' },
    };
    const ams = [hex(fil.housing), hex(fil.accents), hex(fil.dial), hex(fil.numerals)];
    if (ams.every(Boolean)) order.ams = ams;          // otherwise the pipeline's default colors
    const got = await crestFrom(b);
    if (got) { crestFiles = got.files; order.crest = got.crest; }
    why = 'Spec order made in the shop admin (no customer yet).';
  }
  if (spec) order.spec = true;
  Object.assign(order.customer, { quantity: qty, needed_by: /^\d{4}-\d{2}-\d{2}$/.test(b.needed_by || '') ? b.needed_by : '', notes: str(b.notes, 1000) });
  order.request_id = id;
  order.received = new Date().toISOString();
  if (order.crest && !crestFiles.some(([n]) => n === order.crest)) order.crest = crestFiles[0] ? crestFiles[0][0] : '';
  const [number] = await takeNumbers(1);
  order.order_number = number;
  const admin = {
    number,
    status: 'new', price: 0, ship: 0, pricing: spec ? 'none' : 'wholesale', setup: false,
    promised: '', payments: [], notes: '', history: [{ at: new Date().toISOString(), status: 'new' }], updatedAt: new Date().toISOString(),
  };
  for (const [name, buf] of crestFiles) await putFile(`${dir}/${name}`, buf, `${id}: crest${b.from || b.crestFrom ? ' from ' + (b.from || b.crestFrom) : ' uploaded'}`);
  await putFile(`${dir}/order.json`, Buffer.from(JSON.stringify(order, null, 1) + '\n'), `${spec ? 'Spec order' : 'Reorder'} ${id}: ${order.customer.club}`);
  await putFile(`${dir}/brief.txt`, Buffer.from(shopBrief(order, id, why)), `${id}: brief`);
  await putFile(`${dir}/admin.json`, Buffer.from(JSON.stringify(admin, null, 1) + '\n'), `Admin ${id}: new`);
  return id;
}

async function listOrders() {
  const t = await tree();
  const byId = {};
  for (const e of t) {
    const ph = /^requests\/([^/]+)\/photos\/([^/]+)$/.exec(e.path);
    if (ph && e.type === 'blob' && PHOTO.test(ph[2])) { (byId[ph[1]] ||= { id: ph[1], files: [], sha: {} }).photos = [...(byId[ph[1]].photos || []), ph[2]]; continue; }
    const m = /^requests\/([^/]+)\/([^/]+)$/.exec(e.path);
    if (!m || e.type !== 'blob') continue;
    (byId[m[1]] ||= { id: m[1], files: [], sha: {} }).files.push(m[2]);
    byId[m[1]].sha[m[2]] = e.sha;
  }
  const rows = await Promise.all(Object.values(byId).map(async (o) => {
    if (!o.sha['order.json']) return null;
    const [order, admin] = await Promise.all([
      blob(o.sha['order.json']).then((b) => JSON.parse(b.toString('utf8'))).catch(() => null),
      o.sha['admin.json'] ? blob(o.sha['admin.json']).then((b) => JSON.parse(b.toString('utf8'))).catch(() => null) : null,
    ]);
    if (order && !order.customer && o.sha['brief.txt']) {
      // filed before order.json carried contact details: read them from the brief's ORDER section
      const text = (await blob(o.sha['brief.txt']).catch(() => Buffer.from(''))).toString('utf8').replace(/\r\n/g, '\n');
      const sec = (text.split('ORDER\n')[1] || '').split('\n\n')[0];
      const keys = { Club: 'club', Contact: 'contact', Email: 'email', Phone: 'phone', Quantity: 'quantity', 'Needed by': 'needed_by', Notes: 'notes' };
      const cu = {};
      for (const line of sec.split('\n')) {
        const m = /^- ([A-Za-z ]+): (.*)$/.exec(line);
        if (m && keys[m[1]]) cu[keys[m[1]]] = m[2].trim();
      }
      if (Object.keys(cu).length) order.customer = cu;
    }
    return order && { id: o.id, files: o.files.filter((f) => FILE.test(f) || PRINT.test(f)), photos: (o.photos || []).sort(), order, admin };
  }));
  const out = rows.filter(Boolean);
  await numberUnnumbered(out);
  return out.sort((a, b) => String(b.order.received || b.id).localeCompare(String(a.order.received || a.id)));
}

// a club record for the admin: never the code hash, just whether a code is set
function clubOut(c) {
  const { codeHash, ...rest } = c;
  return { ...rest, hasCode: !!codeHash };
}
export default async (req) => {
  if (!(await signedIn(req))) return json({ error: 'Not signed in' }, 401);
  if (!process.env.CLOCK_PIPELINE_TOKEN) return json({ error: 'CLOCK_PIPELINE_TOKEN is not set' }, 503);
  const parts = new URL(req.url).pathname.replace(/^\/api\/admin\/?/, '').split('/').filter(Boolean);
  try {
    if (parts[0] === 'orders' && parts.length === 1 && req.method === 'GET') {
      return json({ orders: await listOrders() });
    }
    if (parts[0] === 'orders' && parts.length === 1 && req.method === 'POST') {
      const id = await createOrder(req, await req.json());
      return json({ ok: true, id }, 201);
    }
    if (parts[0] === 'orders' && parts.length === 2 && ID.test(parts[1])) {
      const id = parts[1];
      if (req.method === 'GET') {
        const [{ data: order }, { data: admin }] = await Promise.all([
          readJSON(`requests/${id}/order.json`), readJSON(`requests/${id}/admin.json`),
        ]);
        if (!order) return json({ error: 'No such order' }, 404);
        const br = await gh(`contents/requests/${id}/brief.txt?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw' } });
        return json({ id, order, admin, brief: br.ok ? await br.text() : '' });
      }
      if (req.method === 'PUT') {
        const { data: order } = await readJSON(`requests/${id}/order.json`);
        if (!order) return json({ error: 'No such order' }, 404);
        const { data: prev } = await readJSON(`requests/${id}/admin.json`);
        const body = await req.json();
        // someone else changed this order since the sheet was opened (a customer accepting a quote, say): don't overwrite it
        if (prev && prev.updatedAt && body._loadedAt && prev.updatedAt > body._loadedAt) {
          return json({ error: 'This order changed since you opened it (a quote may have been accepted). It has been reloaded: check it and save again.', admin: prev }, 409);
        }
        const admin = cleanAdmin(body, prev);
        await writeJSON(`requests/${id}/admin.json`, admin, `Admin ${id}: ${admin.status}`);
        return json({ ok: true, admin });
      }
    }
    if (parts[0] === 'file' && parts.length === 3 && ID.test(parts[1]) && (FILE.test(parts[2]) || PRINT.test(parts[2])) && req.method === 'GET') {
      const r = await gh(`contents/requests/${parts[1]}/${parts[2]}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw' } });
      if (!r.ok) return json({ error: 'No such file' }, 404);
      const ext = parts[2].split('.').pop().toLowerCase();
      return new Response(await r.arrayBuffer(), {
        headers: { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': ext === '3mf' ? 'private, no-cache' : 'private, max-age=3600',
                   ...(ext === '3mf' ? { 'content-disposition': `attachment; filename="${parts[1]}_${parts[2]}"` } : {}),
                   'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'x-content-type-options': 'nosniff' },
      });
    }
    // receipts on a purchase
    if (parts[0] === 'purchases' && parts[2] === 'receipt' && PID.test(parts[1] || '')) {
      const pid = parts[1];
      const has = async () => purchaseList((await readJSON(PURCHASES)).data).some((x) => x.id === pid);
      if (parts.length === 3 && req.method === 'POST') {
        if (!(await has())) return json({ error: 'No such purchase' }, 404);
        const { buf, ext } = await upload(req, true);
        const name = `${pid}-${rand4()}.${ext}`;
        await putFile(`books/receipts/${name}`, buf, `Receipt for ${pid}`);
        const out = await updateJSON(PURCHASES, (d) => ({
          purchases: purchaseList(d).map((x) => (x.id === pid ? { ...x, receipts: [...(x.receipts || []), name].slice(-10) } : x)),
        }), `Receipt attached: ${pid}`);
        return json({ ok: true, name, purchases: out.purchases }, 201);
      }
      if (parts.length === 4 && RECEIPT.test(parts[3]) && parts[3].startsWith(pid + '-') && req.method === 'DELETE') {
        const out = await updateJSON(PURCHASES, (d) => ({
          purchases: purchaseList(d).map((x) => (x.id === pid ? { ...x, receipts: (x.receipts || []).filter((f) => f !== parts[3]) } : x)),
        }), `Receipt removed: ${pid}`);
        await deleteFile(`books/receipts/${parts[3]}`, `Receipt removed: ${parts[3]}`);
        return json({ ok: true, purchases: out.purchases });
      }
    }
    if (parts[0] === 'receipt' && parts.length === 2 && RECEIPT.test(parts[1]) && req.method === 'GET') {
      const r = await gh(`contents/books/receipts/${parts[1]}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw' } });
      if (!r.ok) return json({ error: 'No such receipt' }, 404);
      return serveFile(await r.arrayBuffer(), parts[1]);
    }
    // photos of the finished clock
    if (parts[0] === 'orders' && ID.test(parts[1] || '') && parts[2] === 'design' && parts.length === 3 && req.method === 'PUT') {
      const order = await editSpec(req, parts[1], await req.json());
      return json({ ok: true, order });
    }
    if (parts[0] === 'orders' && parts[2] === 'photos' && ID.test(parts[1] || '')) {
      const id = parts[1];
      if (parts.length === 3 && req.method === 'POST') {
        const { data: order } = await readJSON(`requests/${id}/order.json`);
        if (!order) return json({ error: 'No such order' }, 404);
        const { buf, ext } = await upload(req, false);
        // named by the shop's local time when the page sends it, otherwise UTC
        const local = /^\d{8}-\d{6}$/.test(req.headers.get('x-local-time') || '') ? req.headers.get('x-local-time') : null;
        const t = new Date().toISOString().replace(/\D/g, '');
        const name = `${local || t.slice(0, 8) + '-' + t.slice(8, 14)}-${rand4()}.${ext}`;
        await putFile(`requests/${id}/photos/${name}`, buf, `Photo of the finished clock: ${id}`);
        return json({ ok: true, name }, 201);
      }
      if (parts.length === 4 && PHOTO.test(parts[3]) && req.method === 'DELETE') {
        await deleteFile(`requests/${id}/photos/${parts[3]}`, `Photo removed: ${id}`);
        return json({ ok: true });
      }
    }
    if (parts[0] === 'file' && parts.length === 4 && ID.test(parts[1]) && parts[2] === 'photos' && PHOTO.test(parts[3]) && req.method === 'GET') {
      const r = await gh(`contents/requests/${parts[1]}/photos/${parts[3]}?ref=${BRANCH}`, { headers: { Accept: 'application/vnd.github.raw' } });
      if (!r.ok) return json({ error: 'No such photo' }, 404);
      return serveFile(await r.arrayBuffer(), parts[3]);
    }
    if (parts[0] === 'costing' && parts.length === 1) {
      if (req.method === 'GET') return json({ costing: (await readJSON('config/costing.json')).data });
      if (req.method === 'PUT') {
        const body = await req.json();
        const raw = JSON.stringify(body.costing || {});
        if (raw.length > 20000) return json({ error: 'Costing settings too large' }, 413);
        const costing = JSON.parse(raw);
        await writeJSON('config/costing.json', costing, 'Costing settings');
        return json({ ok: true });
      }
    }
    if (parts[0] === 'settings' && parts.length === 1) {
      if (req.method === 'GET') return json({ settings: await getSettings() });
      if (req.method === 'PUT') {
        const settings = cleanSettings((await req.json()).settings);
        await writeJSON(SETTINGS_PATH, settings, settings.ooo.on ? 'Settings (out of office on)' : 'Settings');
        return json({ ok: true, settings });
      }
    }
    if (parts[0] === 'orders' && ID.test(parts[1] || '') && parts.length === 3 && (parts[2] === 'quotes' || parts[2] === 'invoices') && req.method === 'POST') {
      const out = await makeDoc(parts[1], parts[2] === 'quotes' ? 'quote' : 'invoice', await req.json());
      return json({ ok: true, ...out }, 201);
    }
    if (parts[0] === 'orders' && ID.test(parts[1] || '') && parts[2] === 'docs' && parts[4] === 'withdraw' && parts.length === 5 && req.method === 'POST') {
      const no = parts[3];
      const admin = await updateJSON(`requests/${parts[1]}/admin.json`, (a) => {
        if (!a) throw Object.assign(new Error('No such order'), { status: 404 });
        const fix = (l) => (l || []).map((d) => (d.no === no && d.status !== 'accepted' ? { ...d, status: 'withdrawn' } : d));
        return { ...a, quotes: fix(a.quotes), invoices: fix(a.invoices), updatedAt: new Date().toISOString() };
      }, `Withdrew ${no}`);
      return json({ ok: true, admin });
    }
    if (parts[0] === 'invoices' && parts[1] === 'mail' && parts.length === 2 && req.method === 'GET') {
      return json({ configured: mailConfigured(), from: mailFrom() });
    }
    if (parts[0] === 'invoices' && parts[1] === 'send' && parts.length === 2 && req.method === 'POST') {
      const b = await req.json();
      if (!mailConfigured()) return json({ error: 'Email is not set up yet', setup: true }, 501);
      if (!String(b.subject || '').trim() || !String(b.text || '').trim()) return json({ error: 'Write a subject and a message' }, 400);
      return json({ ok: true, results: await sendInvoices(b, new URL(req.url).origin) });
    }
    if (parts[0] === 'invoices' && parts[1] === 'mark-sent' && parts.length === 2 && req.method === 'POST') {
      const items = invItems(await req.json(), 100), at = new Date().toISOString(), results = [];
      for (const it of items) {
        try {
          const next = await updateJSON(`requests/${it.id}/admin.json`, (a) => {
            if (!a || !(a.invoices || []).some((d) => d.no === it.no)) throw new Error('Invoice not found');
            return markInvoice(a, it.no, (d) => ({ ...d, emailed: [...(d.emailed || []).slice(-9), { at, to: '', how: 'manual' }] }));
          }, `Marked ${it.no} as sent`);
          results.push({ ...it, ok: true, admin: next });
        } catch (e) { results.push({ ...it, ok: false, error: e.message }); }
      }
      return json({ ok: true, results });
    }
    if (parts[0] === 'invoices' && parts[1] === 'payments' && parts.length === 2 && req.method === 'POST') {
      const b = await req.json();
      const items = invItems(b, 100);
      const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date || '') ? b.date : new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);
      const method = str(b.method, 20) || 'Card';
      const byId = {};
      for (const it of items) if (num(it.amount) > 0) (byId[it.id] ||= []).push(it);
      if (!Object.keys(byId).length) return json({ error: 'Enter an amount for at least one invoice' }, 400);
      const results = [];
      for (const [id, its] of Object.entries(byId)) {
        try {
          const next = await updateJSON(`requests/${id}/admin.json`, (a) => {
            if (!a) throw new Error('No such order');
            const pays = [...(a.payments || []), ...its.map((it) => ({ date, amount: num(it.amount), method,
              note: str(b.note, 200).trim() || `Invoice ${it.no}` }))];
            if (pays.length > 50) throw new Error('This order already has 50 payments');
            return { ...a, payments: pays, updatedAt: new Date().toISOString() };
          }, `Payment on ${its.map((x) => x.no).join(', ')}`);
          results.push(...its.map((it) => ({ ...it, ok: true, admin: next })));
        } catch (e) { results.push(...its.map((it) => ({ ...it, ok: false, error: e.message }))); }
      }
      return json({ ok: true, results });
    }
    if (parts[0] === 'wholesale' && parts.length === 1) {
      const path = 'config/wholesale_prices.json';
      if (req.method === 'GET') return json({ wholesale: (await readJSON(path)).data });
      if (req.method === 'PUT') {
        const b = await req.json(), prices = {};
        for (const k of SIZES) {
          const p = b.prices && b.prices[k];
          if (p && num(p.ws) > 0) prices[k] = { ws: Math.round(num(p.ws)), rt: Math.round(num(p.rt) || num(p.ws) * 2), costing: num(p.costing) };
        }
        if (!Object.keys(prices).length) return json({ error: 'No prices to publish' }, 400);
        const prev = (await readJSON(path)).data;
        const history = ((prev && prev.history) || []).concat(prev && prev.prices ? [{ at: prev.updatedAt, prices: prev.prices }] : []).slice(-24);
        const out = { prices, setupFee: Math.round(num(b.setupFee)) || 75, updatedAt: new Date().toISOString(), history };
        await writeJSON(path, out, 'Wholesale prices refreshed');
        return json({ ok: true, wholesale: out });
      }
    }
    // ---- club pages (/club/<slug>): a club's saved designs, prices and code ----
    if (parts[0] === 'clubs' && parts.length === 1 && req.method === 'GET') {
      const files = (await tree()).filter((t) => /^clubs\/[a-z0-9-]+\.json$/.test(t.path));
      const clubs = [];
      for (const f of files) { const { data } = await readJSON(f.path); if (data) clubs.push(clubOut(data)); }
      clubs.sort((a, b) => a.name.localeCompare(b.name));
      return json({ clubs });
    }
    if (parts[0] === 'clubs' && parts.length === 1 && req.method === 'POST') {
      const b = await req.json();
      const name = str(b.name, 80);
      const slug = String(b.slug || name).toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
      if (!name || !SLUG.test(slug)) return json({ error: 'Give the club a name' }, 400);
      if ((await readJSON(`clubs/${slug}.json`)).data) return json({ error: `There is already a club page at /club/${slug}` }, 409);
      const club = { slug, name, active: true, contact: '', email: '', phone: '', welcome: '', codeHash: '', codeSetAt: '', prices: {}, setupWaived: false,
        designs: [], orders: [], notes: '', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      for (const id of (Array.isArray(b.fromOrders) ? b.fromOrders : []).slice(0, 20)) if (ID.test(id)) {
        const d = await designFromOrder(id); if (d) { club.designs.push(d); club.orders.push(id); }
        if (d && !club.contact) { const { data: o } = await readJSON(`requests/${id}/order.json`); const c = (o && o.customer) || {}; Object.assign(club, { contact: c.contact || '', email: c.email || '', phone: c.phone || '' }); }
      }
      await writeJSON(`clubs/${slug}.json`, club, `Club page ${slug}`);
      return json({ ok: true, club: clubOut(club) });
    }
    if (parts[0] === 'clubs' && SLUG.test(parts[1] || '')) {
      const path = `clubs/${parts[1]}.json`;
      if (parts.length === 2 && req.method === 'GET') {
        const { data } = await readJSON(path); if (!data) return json({ error: 'No such club' }, 404);
        return json({ club: clubOut(data) });
      }
      if (parts.length === 2 && req.method === 'PUT') {
        const b = await req.json();
        const next = await updateJSON(path, (c) => {
          if (!c) throw Object.assign(new Error('No such club'), { status: 404 });
          const prices = {};
          for (const k of SIZES) { const p = b.prices && b.prices[k]; if (p && num(p.ws) > 0) prices[k] = { ws: Math.round(num(p.ws)), rt: Math.round(num(p.rt)) || 0 }; }
          const designs = (Array.isArray(b.designs) ? b.designs : c.designs || []).map((d) => {
            const was = (c.designs || []).find((x) => x.id === d.id); if (!was) return null;
            return { ...was, name: str(d.name, 80) || was.name };
          }).filter(Boolean);
          const out = { ...c, name: str(b.name, 80) || c.name, active: b.active !== false, contact: str(b.contact, 80), email: str(b.email, 120), phone: str(b.phone, 40),
            welcome: str(b.welcome, 400), notes: str(b.notes, 2000), prices, setupWaived: !!b.setupWaived, designs, updatedAt: new Date().toISOString(),
            rep: b.rep === undefined ? (c.rep || '') : (REP_ID.test(b.rep || '') ? b.rep : '') };
          // a new code, typed by the shop; only its hash is kept. Changing it signs everyone out.
          if (b.code !== undefined && b.code !== null && String(b.code).trim()) {
            const code = String(b.code).trim();
            if (code.length < 4 || code.length > 40) throw Object.assign(new Error('Make the code 4 to 40 characters'), { status: 400 });
            out.codeHash = clubHash(c.slug, code); out.codeSetAt = new Date().toISOString();
          }
          return out;
        }, `Club page ${parts[1]}`).catch((e) => { if (e.status) return e; throw e; });
        if (next instanceof Error) return json({ error: next.message }, next.status);
        return json({ ok: true, club: clubOut(next) });
      }
      if (parts.length === 3 && parts[2] === 'designs' && req.method === 'POST') {
        const b = await req.json();
        if (!ID.test(b.fromOrder || '')) return json({ error: 'Pick an order' }, 400);
        const d = await designFromOrder(b.fromOrder);
        if (!d) return json({ error: 'That order has no design to save' }, 404);
        const next = await updateJSON(path, (c) => {
          if (!c) throw new Error('No such club');
          if ((c.designs || []).some((x) => x.fromOrder === b.fromOrder)) return c;
          return { ...c, designs: [...(c.designs || []), d], orders: [...new Set([...(c.orders || []), b.fromOrder])], updatedAt: new Date().toISOString() };
        }, `Club page ${parts[1]}: design from ${b.fromOrder}`);
        return json({ ok: true, club: clubOut(next) });
      }
    }
    // ---- sales team: reps sign in at /sales with a code you set here ----
    if (parts[0] === 'team' && parts.length === 1 && req.method === 'GET') {
      return json({ reps: (await getTeam()).map(({ codeHash, ...r }) => ({ ...r, hasCode: !!codeHash })) });
    }
    if (parts[0] === 'team' && parts.length === 1 && req.method === 'PUT') {
      const b = await req.json();
      const codes = b.codes && typeof b.codes === 'object' ? b.codes : {};
      let bad = '';
      const next = await updateJSON(TEAM_PATH, (d) => {
        const prev = (d && d.reps) || [];
        const reps = (Array.isArray(b.reps) ? b.reps : []).slice(0, 50).map((r) => {
          const id = REP_ID.test(r.id || '') ? r.id : 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
          const was = prev.find((x) => x.id === id) || {};
          const out = { id, name: str(r.name, 80).trim(), email: str(r.email, 120).trim(), phone: str(r.phone, 40).trim(), active: r.active !== false,
            codeHash: was.codeHash || '', codeSetAt: was.codeSetAt || '', createdAt: was.createdAt || new Date().toISOString() };
          const code = String(codes[r.id] || codes[r._tmp] || '').trim();
          if (code) {
            if (code.length < 6 || code.length > 40) bad = 'Make each code 6 to 40 characters';
            else { out.codeHash = repHash(id, code); out.codeSetAt = new Date().toISOString(); out._code = code; }
          }
          return out;
        }).filter((r) => r.name);
        // every code must be different: reps sign in with the code alone
        for (const r of reps) if (r._code && reps.some((o) => o !== r && o.codeHash && o.codeHash === repHash(o.id, r._code))) bad = 'That code is already used by another rep. Pick a different one.';
        for (const r of reps) delete r._code;
        if (bad) throw Object.assign(new Error(bad), { status: 400 });
        return { reps, updatedAt: new Date().toISOString() };
      }, 'Sales team').catch((e) => e);
      if (next instanceof Error) { if (next.status) return json({ error: next.message }, next.status); throw next; }
      return json({ ok: true, reps: next.reps.map(({ codeHash, ...r }) => ({ ...r, hasCode: !!codeHash })) });
    }
    if (parts[0] === 'locations' && parts.length === 1 && req.method === 'GET') return json({ locations: await getLocations() });
    if (parts[0] === 'locations' && parts.length === 1 && req.method === 'PUT') {
      const b = await req.json();
      const locations = (Array.isArray(b.locations) ? b.locations : []).slice(0, 30).map((l) => ({
        id: /^l[a-z0-9]{4,20}$/.test(l.id || '') ? l.id : 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        name: str(l.name, 60).trim(), address: str(l.address, 200).trim(), printers: str(l.printers, 120).trim(), notes: str(l.notes, 500), active: l.active !== false,
      })).filter((l) => l.name);
      await writeJSON(LOCATIONS_PATH, { locations, updatedAt: new Date().toISOString() }, 'Print locations');
      return json({ ok: true, locations });
    }
    if (parts[0] === 'sheets' && parts.length === 2 && /^s[a-z0-9]{4,20}$/.test(parts[1])) {
      if (req.method === 'PUT') { const sheet = await saveSheet({ ...(await req.json()), id: parts[1] }, null); return json({ ok: true, sheet }); }
      if (req.method === 'DELETE') { await deleteSheet(parts[1], null); return json({ ok: true }); }
    }
    if (parts[0] === 'sheets' && parts.length === 1) {
      const path = SHEETS_PATH;
      if (req.method === 'GET') { const { data } = await readJSON(path); return json({ sheets: (data && Array.isArray(data.sheets)) ? data.sheets : [] }); }
      if (req.method === 'PUT') {
        const body = await req.json();
        const sheets = (Array.isArray(body.sheets) ? body.sheets : []).slice(0, 200);
        const raw = JSON.stringify({ sheets });
        if (raw.length > 200000) return json({ error: 'Too many saved sheets' }, 413);
        await writeJSON(path, JSON.parse(raw), 'Wholesale sheets');
        return json({ ok: true, sheets });
      }
    }
    if (parts[0] === 'purchases') {
      if (parts.length === 1 && req.method === 'GET') {
        return json({ purchases: purchaseList((await readJSON(PURCHASES)).data) });
      }
      if (parts.length === 1 && req.method === 'POST') {
        const b = await req.json();
        const p = cleanPurchase(b, 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
        if (!p.item && !p.vendor) return json({ error: 'Say what was bought' }, 400);
        const out = await updateJSON(PURCHASES, (d) => {
          const list = purchaseList(d);
          if (list.length >= 5000) throw Object.assign(new Error('The purchase book is full'), { status: 409 });
          return { purchases: [...list, p] };
        }, `Purchase: ${p.item || p.vendor} ${p.amount}`);
        return json({ ok: true, purchase: p, purchases: out.purchases }, 201);
      }
      if (parts.length === 2 && PID.test(parts[1]) && (req.method === 'PUT' || req.method === 'DELETE')) {
        const pid = parts[1];
        const b = req.method === 'PUT' ? await req.json() : null;
        let gone = null;
        const out = await updateJSON(PURCHASES, (d) => {
          const list = purchaseList(d);
          if (!list.some((x) => x.id === pid)) throw Object.assign(new Error('No such purchase'), { status: 404 });
          gone = list.find((x) => x.id === pid);
          return { purchases: list.flatMap((x) => (x.id !== pid ? [x] : b ? [{ ...cleanPurchase(b, pid), receipts: x.receipts || [] }] : [])) };
        }, `${b ? 'Purchase changed' : 'Purchase removed'}: ${pid}`);
        if (!b) for (const f of (gone && gone.receipts) || []) await deleteFile(`books/receipts/${f}`, `Receipt removed with ${pid}`).catch(console.error);
        return json({ ok: true, purchases: out.purchases });
      }
    }
    return json({ error: 'Not found' }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: e.message || 'Something went wrong' }, e.status || 502);
  }
};

export const config = { path: ['/api/admin/*'] };
