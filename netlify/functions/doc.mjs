/**
 * A customer's quote or invoice, by its unguessable link (/q/<token> or /i/<token>, rendered by doc.html).
 *
 *   GET  /api/doc/<token>          the document, the shop's details, and any out-of-office notice
 *   POST /api/doc/<token>/accept   accept a quote: {name}. The order moves to Approved (the build queue)
 *                                  at the quoted price, and the shop sees who accepted and when.
 *
 * Only what the customer needs is returned: no costs, notes or other orders.
 */
import { readJSON, updateJSON, getSettings, activeOoo, str } from '../lib/shop.mjs';

export const config = { path: ['/api/doc/*'] };
const TOKEN = /^[A-Za-z0-9_-]{20,40}$/;
const H = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' };
const json = (d, s = 200) => Response.json(d, { status: s, headers: H });
const today = () => new Date(Date.now() - 6 * 3600e3).toISOString().slice(0, 10);   // Central time

async function load(token) {
  const { data: link } = await readJSON(`links/${token}.json`);
  if (!link) return null;
  const [{ data: order }, { data: admin }] = await Promise.all([readJSON(`requests/${link.id}/order.json`), readJSON(`requests/${link.id}/admin.json`)]);
  if (!order || !admin) return null;
  const doc = ((link.kind === 'quote' ? admin.quotes : admin.invoices) || []).find((d) => d.no === link.no && d.token === token);
  return doc ? { link, order, admin, doc } : null;
}

export default async (req) => {
  if (!process.env.CLOCK_PIPELINE_TOKEN) return json({ error: 'not configured' }, 503);
  const parts = new URL(req.url).pathname.replace(/^\/api\/doc\/?/, '').split('/').filter(Boolean);
  const token = parts[0] || '';
  if (!TOKEN.test(token)) return json({ error: 'Not found' }, 404);
  try {
    if (parts.length === 1 && req.method === 'GET') {
      const x = await load(token);
      if (!x) return json({ error: 'This link is not valid.' }, 404);
      const { link, order, admin, doc } = x;
      if (doc.status === 'draft') return json({ error: 'This link is not valid.' }, 404);   // not sent yet
      const s = await getSettings();
      const cu = order.customer || {};
      const paid = Math.round((admin.payments || []).reduce((t, p) => t + (+p.amount || 0), 0) * 100) / 100;
      const expired = link.kind === 'quote' && doc.status === 'sent' && doc.validUntil && today() > doc.validUntil;
      return json({
        kind: link.kind, no: doc.no, status: expired ? 'expired' : doc.status, createdAt: doc.createdAt,
        validUntil: doc.validUntil || '', dueDate: doc.dueDate || '', acceptedAt: doc.acceptedAt || '', acceptedBy: doc.acceptedBy || '',
        lines: doc.lines, subtotal: doc.subtotal, ship: doc.ship, total: doc.total, notes: doc.notes || '',
        ...(link.kind === 'invoice' ? { paid, balance: Math.max(0, Math.round((doc.total - paid) * 100) / 100) } : {}),
        orderNumber: admin.number || '', customer: { club: cu.club || order.club_name || '', contact: cu.contact || '' },
        business: s.business, terms: link.kind === 'quote' ? s.docs.quoteTerms : s.docs.invoiceTerms, payment: s.docs.payment,
        ooo: activeOoo(s),
      });
    }
    if (parts.length === 2 && parts[1] === 'accept' && req.method === 'POST') {
      const b = await req.json().catch(() => ({}));
      const name = str(b.name, 80).trim();
      if (name.length < 2) return json({ error: 'Type your name to accept.' }, 400);
      const x = await load(token);
      if (!x || x.link.kind !== 'quote') return json({ error: 'This link is not valid.' }, 404);
      if (x.doc.status === 'accepted') return json({ ok: true, already: true });
      if (x.doc.status !== 'sent') return json({ error: x.doc.status === 'superseded' ? 'This quote was replaced by a newer one. Use the latest link we sent.' : 'This quote is no longer open. Get in touch and we will send a new one.' }, 409);
      if (x.doc.validUntil && today() > x.doc.validUntil) return json({ error: 'This quote has expired. Get in touch and we will send a fresh one.' }, 409);
      const now = new Date().toISOString();
      await updateJSON(`requests/${x.link.id}/admin.json`, (a) => {
        const quotes = (a.quotes || []).map((q) => (q.no === x.doc.no ? { ...q, status: 'accepted', acceptedAt: now, acceptedBy: name } : q));
        const q = quotes.find((d) => d.no === x.doc.no);
        const fee = (q.lines || []).filter((l) => /setup/i.test(l.desc)).reduce((t, l) => t + l.amount, 0);
        const moving = ['new', 'quoted'].includes(a.status || 'new');
        return {
          ...a, quotes,
          price: q.subtotal, ship: q.ship, pricing: 'custom', setup: fee > 0,
          ...(moving ? { status: 'approved' } : {}),
          history: [...(a.history || []), { at: now, status: moving ? 'approved' : (a.status || 'new'), note: `Quote ${q.no} accepted by ${name}` }],
          updatedAt: now,
        };
      }, `Quote ${x.doc.no} accepted by ${name}`);
      return json({ ok: true, orderNumber: x.admin.number || '' });
    }
    return json({ error: 'Not found' }, 404);
  } catch (e) {
    console.error(e);
    return json({ error: 'Something went wrong. Please try again in a minute.' }, 502);
  }
};
