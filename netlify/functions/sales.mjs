/**
 * The sales team's side of the shop, used by /sales (sales/index.html) and the sheet editor (/sheet.html?team=1).
 * A rep signs in with the code the shop set for them in Admin → Settings → Sales team.
 *
 *   POST /api/sales/login {code}        POST /api/sales/logout
 *   GET  /api/sales/me                  the rep, the shop's contact details, locations
 *   GET  /api/sales/orders              orders credited to the rep (or from their clubs' pages), with status
 *   GET  /api/sales/clubs               the rep's club pages     POST  make one
 *   PUT  /api/sales/clubs/<slug>        edit contact, welcome, designs, code (not prices or the setup waiver)
 *   POST /api/sales/clubs/<slug>/designs {fromOrder}
 *   GET  /api/sales/sheets              the rep's wholesale sheets; PUT/DELETE /api/sales/sheets/<id>
 *   GET  /api/sales/prices              the published wholesale list (never the shop's costs)
 *   POST /api/sales/orders/<id>/quotes    make a quote on one of the rep's orders: {lines:[{desc,qty,unit}], ship, notes, days}
 *   POST /api/sales/orders/<id>/invoices  make an invoice: same shape
 *   POST /api/sales/orders/<id>/docs/<no>/withdraw   withdraw a quote or invoice the rep made
 *   Quotes and invoices are written into the order's admin.json by the same makeDoc the admin uses, marked
 *   with the rep, so the shop sees them in the order and on Admin → Invoices; payments stay with the shop.
 */
import { gh, BRANCH, readJSON, updateJSON, str, SLUG, clubHash, clubPrices, getSettings, activeOoo, getTeam, repHash, repFromCookie,
  getLocations, designFromOrder, saveSheet, deleteSheet, SHEETS_PATH, makeDoc } from '../lib/shop.mjs';

export const config = { path: ['/api/sales/*'] };
const H = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };
const json = (d, s = 200, extra = {}) => Response.json(d, { status: s, headers: { ...H, ...extra } });
const ORDER_ID = /^\d{8}-\d{4,6}-[a-z0-9]{4}$/;
const SHEET_ID = /^s[a-z0-9]{4,20}$/;

async function blob(sha) {
  const r = await gh(`git/blobs/${sha}`);
  if (!r.ok) throw new Error(`GitHub ${r.status} reading a file`);
  return JSON.parse(Buffer.from((await r.json()).content, 'base64').toString('utf8'));
}
async function allClubs() {
  const r = await gh(`git/trees/${BRANCH}?recursive=1`);
  if (!r.ok) throw new Error(`GitHub ${r.status} listing the repo`);
  const t = (await r.json()).tree || [];
  return { t, clubs: (await Promise.all(t.filter((e) => /^clubs\/[a-z0-9-]+\.json$/.test(e.path)).map((e) => blob(e.sha).catch(() => null)))).filter(Boolean) };
}
// the rep's orders: credited to them on the order, or (if no one is credited) placed through one of their clubs' pages
async function myOrders(rep) {
  const { t, clubs } = await allClubs();
  const myClubs = clubs.filter((c) => c.rep === rep.id);
  const mine = new Set(myClubs.map((c) => c.slug));
  const listed = new Set(myClubs.flatMap((c) => c.orders || []));   // orders saved to their clubs' pages
  const files = {};
  for (const e of t) { const m = /^requests\/([^/]+)\/(order|admin)\.json$/.exec(e.path); if (m) (files[m[1]] ||= {})[m[2]] = e.sha; }
  const rows = await Promise.all(Object.entries(files).map(async ([id, f]) => {
    if (!f.order) return null;
    const a = f.admin ? await blob(f.admin).catch(() => null) : null;
    if (a && a.rep && a.rep !== rep.id) return null;
    if (!(a && a.rep === rep.id)) {           // only read the order when it might be from one of their clubs
      if (!mine.size) return null;
      if (listed.has(id)) return { id, o: await blob(f.order).catch(() => null), a };
      const o = await blob(f.order).catch(() => null);
      return o && mine.has(o.club_portal) ? { id, o, a } : null;
    }
    return { id, o: await blob(f.order).catch(() => null), a };
  }));
  return rows.filter((r) => r && r.o);
}
const clubOut = ({ codeHash, notes, ...c }) => ({ ...c, hasCode: !!codeHash });

export default async (req) => {
  if (!process.env.CLOCK_PIPELINE_TOKEN) return json({ error: 'not configured' }, 503);
  const parts = new URL(req.url).pathname.replace(/^\/api\/sales\/?/, '').split('/').filter(Boolean);
  try {
    if (parts[0] === 'login' && req.method === 'POST') {
      const code = str((await req.json().catch(() => ({}))).code, 80).trim();
      const rep = code && (await getTeam()).find((r) => r.active !== false && r.codeHash && r.codeHash === repHash(r.id, code));
      if (!rep) { await new Promise((r) => setTimeout(r, 900)); return json({ error: "That code didn't match. Check it with the shop." }, 401); }
      return json({ ok: true, name: rep.name }, 200, { 'set-cookie': `ccrep=${rep.id}.${rep.codeHash}; Path=/; Max-Age=15552000; HttpOnly; Secure; SameSite=Lax` });
    }
    if (parts[0] === 'logout' && req.method === 'POST') return json({ ok: true }, 200, { 'set-cookie': 'ccrep=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax' });

    const rep = await repFromCookie(req);
    if (!rep) return json({ error: 'Sign in with your sales code', needCode: true }, 401);

    if (parts[0] === 'me' && req.method === 'GET') {
      const s = await getSettings();
      return json({ rep: { id: rep.id, name: rep.name, email: rep.email, phone: rep.phone }, business: s.business, ooo: activeOoo(s) });
    }
    if (parts[0] === 'prices' && req.method === 'GET') {
      const { data: w } = await readJSON('config/wholesale_prices.json');
      return json({ wholesale: w ? { prices: w.prices, setupFee: w.setupFee, updatedAt: w.updatedAt } : null });
    }
    if (parts[0] === 'orders' && req.method === 'GET') {
      const [rows, locs] = await Promise.all([myOrders(rep), getLocations()]);
      const orders = rows.map(({ id, o, a }) => {
        a = a || {}; const c = o.customer || {};
        const q = (a.quotes || []).filter((d) => d.status === 'sent' || d.status === 'accepted').pop();
        const inv = (a.invoices || []).filter((d) => d.status === 'sent' || d.status === 'paid').pop();
        const paid = (a.payments || []).reduce((s, p) => s + (+p.amount || 0), 0);
        const loc = locs.find((l) => l.id === a.location);
        return { id, number: a.number || '', received: String(o.received || '').slice(0, 10), club: c.club || '', contact: c.contact || '',
          size: o.size || '', mount: o.mount === 'desk' ? 'desk' : 'post', qty: +c.quantity || 1, lettering: o.club_name || '', status: a.status || 'new', promised: a.promised || '',
          price: +a.price || 0, ship: +a.ship || 0, paid, spec: !!o.spec, clubPage: o.club_portal || '', location: loc ? loc.name : '',
          updated: String(a.updatedAt || o.received || '').slice(0, 10),
          quote: q ? { no: q.no, url: `/q/${q.token}`, status: q.status } : null, invoice: inv ? { no: inv.no, url: `/i/${inv.token}` } : null,
          // every quote and invoice on the order (the shop's and the reps'), for the rep's own list
          docs: [...(a.quotes || []).map((d) => ({ kind: 'quote', ...d })), ...(a.invoices || []).map((d) => ({ kind: 'invoice', ...d }))]
            .map((d) => ({ kind: d.kind, no: d.no, status: d.status, total: d.total, createdAt: String(d.createdAt || '').slice(0, 10),
              due: d.dueDate || d.validUntil || '', url: `/${d.kind === 'quote' ? 'q' : 'i'}/${d.token}`, by: d.by ? d.by.name : 'Shop', mine: !!(d.by && d.by.rep === rep.id),
              ...(d.kind === 'quote' && d.status === 'accepted' ? { lines: d.lines, ship: d.ship } : {}) }))
            .sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt))),
          customColors: Array.isArray(o.custom_colors) ? o.custom_colors : [], reorder: !!o.reorder_of, sizeKey: String(o.size || '516').toLowerCase().includes('wall') ? 'wall' : (String(o.size || '516').replace(/\D/g, '') || '516'),
          email: c.email || '', phone: c.phone || '' };
      }).sort((x, y) => String(y.id).localeCompare(String(x.id)));
      return json({ orders });
    }

    if (parts[0] === 'orders' && ORDER_ID.test(parts[1] || '') && req.method === 'POST') {
      const id = parts[1];
      if (!(await myOrders(rep)).some((r) => r.id === id)) return json({ error: 'That order is not one of yours' }, 404);
      if (parts.length === 3 && (parts[2] === 'quotes' || parts[2] === 'invoices')) {
        const out = await makeDoc(id, parts[2] === 'quotes' ? 'quote' : 'invoice', await req.json(), { rep: rep.id, name: rep.name });
        return json({ ok: true, doc: { no: out.doc.no, url: `/${parts[2] === 'quotes' ? 'q' : 'i'}/${out.doc.token}`, total: out.doc.total } }, 201);
      }
      if (parts.length === 5 && parts[2] === 'docs' && parts[4] === 'withdraw') {
        const no = parts[3];
        await updateJSON(`requests/${id}/admin.json`, (a) => {
          const mine = (d) => d.no === no && d.by && d.by.rep === rep.id;
          if (!a || ![...(a.quotes || []), ...(a.invoices || [])].some(mine)) throw Object.assign(new Error('You can only withdraw quotes and invoices you made'), { status: 403 });
          const fix = (l) => (l || []).map((d) => (mine(d) && d.status === 'sent' ? { ...d, status: 'withdrawn' } : d));
          return { ...a, quotes: fix(a.quotes), invoices: fix(a.invoices), updatedAt: new Date().toISOString() };
        }, `Withdrew ${no} (${rep.name})`);
        return json({ ok: true });
      }
    }

    if (parts[0] === 'clubs') {
      if (parts.length === 1 && req.method === 'GET') {
        const { clubs } = await allClubs();
        const mine = clubs.filter((c) => c.rep === rep.id).sort((a, b) => a.name.localeCompare(b.name));
        return json({ clubs: await Promise.all(mine.map(async (c) => ({ ...clubOut(c), pricing: await clubPrices(c) }))) });
      }
      if (parts.length === 1 && req.method === 'POST') {
        const b = await req.json();
        const name = str(b.name, 80).trim();
        const slug = name.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
        if (!name || !SLUG.test(slug)) return json({ error: 'Give the club a name' }, 400);
        if ((await readJSON(`clubs/${slug}.json`)).data) return json({ error: `There is already a club page for ${name}. Ask the shop to add you to it.` }, 409);
        const ok = new Set((await myOrders(rep)).map((r) => r.id));
        const club = { slug, name, active: true, rep: rep.id, contact: str(b.contact, 80), email: str(b.email, 120), phone: str(b.phone, 40), welcome: '',
          codeHash: '', codeSetAt: '', prices: {}, setupWaived: false, designs: [], orders: [], notes: '',
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), createdBy: rep.name };
        for (const id of (Array.isArray(b.fromOrders) ? b.fromOrders : []).filter((x) => ok.has(x)).slice(0, 20)) {
          const d = await designFromOrder(id); if (d) { club.designs.push(d); club.orders.push(id); }
        }
        const code = str(b.code, 40).trim();
        if (code) { if (code.length < 4) return json({ error: 'Make the club code at least 4 characters' }, 400); club.codeHash = clubHash(slug, code); club.codeSetAt = new Date().toISOString(); }
        await updateJSON(`clubs/${slug}.json`, (d) => { if (d) throw Object.assign(new Error('That club page already exists'), { status: 409 }); return club; }, `Club page ${slug} (${rep.name})`);
        return json({ ok: true, club: { ...clubOut(club), pricing: await clubPrices(club) } });
      }
      if (SLUG.test(parts[1] || '')) {
        const path = `clubs/${parts[1]}.json`;
        const { data: cur } = await readJSON(path);
        if (!cur || cur.rep !== rep.id) return json({ error: 'That club page is not one of yours' }, 404);
        if (parts.length === 2 && req.method === 'PUT') {
          const b = await req.json();
          const code = b.code ? String(b.code).trim() : '';
          if (code && (code.length < 4 || code.length > 40)) return json({ error: 'Make the code 4 to 40 characters' }, 400);
          const next = await updateJSON(path, (c) => {
            if (!c || c.rep !== rep.id) throw Object.assign(new Error('That club page is not one of yours'), { status: 404 });
            const designs = (Array.isArray(b.designs) ? b.designs : c.designs || []).map((d) => {
              const was = (c.designs || []).find((x) => x.id === d.id); return was ? { ...was, name: str(d.name, 80) || was.name } : null; }).filter(Boolean);
            return { ...c, name: str(b.name, 80).trim() || c.name, contact: str(b.contact, 80), email: str(b.email, 120), phone: str(b.phone, 40),
              welcome: str(b.welcome, 400), active: b.active !== false, designs, updatedAt: new Date().toISOString(),
              ...(code ? { codeHash: clubHash(c.slug, code), codeSetAt: new Date().toISOString() } : {}) };
          }, `Club page ${parts[1]} (${rep.name})`);
          return json({ ok: true, club: { ...clubOut(next), pricing: await clubPrices(next) } });
        }
        if (parts.length === 3 && parts[2] === 'designs' && req.method === 'POST') {
          const { fromOrder } = await req.json();
          if (!ORDER_ID.test(fromOrder || '') || !(await myOrders(rep)).some((r) => r.id === fromOrder)) return json({ error: 'Pick one of your orders' }, 400);
          const d = await designFromOrder(fromOrder);
          if (!d) return json({ error: 'That order has no design to save' }, 404);
          const next = await updateJSON(path, (c) => ((c.designs || []).some((x) => x.fromOrder === fromOrder) ? c :
            { ...c, designs: [...(c.designs || []), d], orders: [...new Set([...(c.orders || []), fromOrder])], updatedAt: new Date().toISOString() }), `Club page ${parts[1]}: design (${rep.name})`);
          return json({ ok: true, club: { ...clubOut(next), pricing: await clubPrices(next) } });
        }
      }
    }

    if (parts[0] === 'sheets') {
      if (parts.length === 1 && req.method === 'GET') {
        const { data } = await readJSON(SHEETS_PATH);
        return json({ sheets: ((data && data.sheets) || []).filter((s) => s.rep === rep.id) });
      }
      if (parts.length === 2 && SHEET_ID.test(parts[1])) {
        if (req.method === 'PUT') return json({ ok: true, sheet: await saveSheet({ ...(await req.json()), id: parts[1] }, rep) });
        if (req.method === 'DELETE') { await deleteSheet(parts[1], rep); return json({ ok: true }); }
      }
    }
    return json({ error: 'Not found' }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: e.status ? e.message : 'Something went wrong. Try again in a minute.' }, e.status || 502);
  }
};
