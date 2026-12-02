/**
 * A club's own order page (/club/<slug>, drawn by club.html), opened with the club's code.
 *
 *   POST /api/club/<slug>/login            {code}  -> sets the club's cookie (HttpOnly, 180 days)
 *   POST /api/club/<slug>/logout
 *   GET  /api/club/<slug>/me               the club, its saved designs, its wholesale prices, its orders
 *   GET  /api/club/<slug>/crest/<design>   a saved design's crest (the one-color print version)
 *
 * Everything but login needs the cookie. Clubs are set up in the shop admin (Clubs tab).
 */
import { readJSON, gh, BRANCH, readClub, hasClubCookie, clubHash, clubCookie, clubFormKey, clubPrices, getSettings, activeOoo, str } from '../lib/shop.mjs';

export const config = { path: ['/api/club/*'] };
const H = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };
const json = (d, s = 200, extra = {}) => Response.json(d, { status: s, headers: { ...H, ...extra } });
const DESIGN = /^[A-Za-z0-9-]{4,40}$/;
const CREST_PATH = /^requests\/\d{8}-\d{4}-[a-z0-9]{4}\/crest(_original)?\.(png|jpe?g|svg|webp)$/;
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml', webp: 'image/webp' };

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
    if (!hasClubCookie(req, club)) return json({ error: 'Enter your club code', needCode: true, name: club.name }, 401);

    if (parts[1] === 'me' && req.method === 'GET') {
      const pricing = await clubPrices(club);
      const orders = [];
      for (const id of (club.orders || []).slice(-30).reverse()) {
        const [{ data: o }, { data: a }] = await Promise.all([readJSON(`requests/${id}/order.json`), readJSON(`requests/${id}/admin.json`)]);
        if (!o) continue;
        const q = ((a && a.quotes) || []).filter((d) => d.status === 'sent' || d.status === 'accepted').pop();
        const inv = ((a && a.invoices) || []).filter((d) => d.status === 'sent').pop();
        orders.push({ number: (a && a.number) || '', received: String(o.received || '').slice(0, 10), size: o.size, mount: o.mount === 'desk' ? 'desk' : 'post', qty: (o.customer || {}).quantity || '1',
          lettering: o.club_name || '', status: (a && a.status) || 'new',
          quote: q ? { no: q.no, url: `/q/${q.token}`, status: q.status } : null, invoice: inv ? { no: inv.no, url: `/i/${inv.token}` } : null });
      }
      const s = await getSettings();
      return json({
        club: { name: club.name, slug, contact: club.contact || '', email: club.email || '', phone: club.phone || '', welcome: club.welcome || '' },
        designs: (club.designs || []).map(({ crest, crestOriginal, ams, ...d }) => ({ ...d, hasCrest: !!(crest || crestOriginal), oneColor: !!crest })),
        ...pricing, desk: s.offer.desk, setupWaived: !!club.setupWaived, formKey: clubFormKey(club), orders, ooo: activeOoo(s),
        business: { name: s.business.name, email: s.business.email, phone: s.business.phone },
      });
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
