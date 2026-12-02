/**
 * Files every clock request into the private pipeline repo the moment it arrives.
 *
 * Netlify runs this automatically for each verified form submission (the
 * "submission-created" event). It copies the customer's crest out of Netlify's
 * temporary upload link before that link expires, and writes
 *
 *   requests/<order_id>/order.json   settings order_build.py reads (crest path filled in)
 *   requests/<order_id>/crest.png    the one-color crest the customer approved in the preview
 *   requests/<order_id>/crest_original.<ext>  their upload, byte for byte
 *   requests/<order_id>/brief.txt    the build brief from the email
 *
 * to afternoongolfclub/clock-pipeline. A Claude chat then needs only the
 * request ID from the email: clone the repo, run order_build.py on that folder.
 *
 * Needs CLOCK_PIPELINE_TOKEN in the Netlify environment: a fine-grained GitHub
 * token with Contents read/write on afternoongolfclub/clock-pipeline only.
 * Without it the function logs and does nothing, so the form and the email
 * keep working regardless.
 */
import { readClub, clubFormKey, updateJSON } from '../lib/shop.mjs';


const REPO = process.env.CLOCK_PIPELINE_REPO || 'afternoongolfclub/clock-pipeline';
const MAX_CREST = 8 * 1024 * 1024;
const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/svg+xml': 'svg', 'image/webp': 'webp' };

function safeId(s) {
  return String(s || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40);
}

function orderFromBrief(brief) {
  const lines = String(brief || '').split('\n');
  const i = lines.findIndex((l) => l.startsWith('ORDER JSON'));
  if (i < 0) return null;
  try { return JSON.parse(lines[i + 1]); } catch { return null; }
}

function crestInfo(field) {
  if (!field) return null;
  if (typeof field === 'string') return field.startsWith('http') ? { url: field } : null;
  if (field.url) return field;
  return null;
}

async function put(token, path, bytes, message) {
  const res = await fetch(`https://api.github.com/repos/${REPO}/contents/${path}`, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'clockrequest-netlify',
    },
    body: JSON.stringify({ message, content: Buffer.from(bytes).toString('base64') }),
  });
  if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}: ${(await res.text()).slice(0, 200)}`);
}

// Order numbers (CC-1001, …): one counter file in the repo, advanced with GitHub's sha check so two
// requests arriving together can't get the same number. The number is kept in requests/<id>/admin.json.
async function takeNumber(token, fetchImpl) {
  const url = `https://api.github.com/repos/${REPO}/contents/config/counter.json`;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'clockrequest-netlify' };
  for (let attempt = 0; attempt < 4; attempt++) {
    const r = await fetchImpl(url, { headers });
    let next = 1001, sha;
    if (r.ok) { const j = await r.json(); sha = j.sha; try { next = Math.max(1001, +JSON.parse(Buffer.from(j.content, 'base64').toString('utf8')).next || 0); } catch {} }
    else if (r.status !== 404) throw new Error(`counter ${r.status}`);
    const body = { next: next + 1, note: 'Next Club Clocks order number. Order numbers live in requests/<id>/admin.json.' };
    const w = await fetchImpl(url, { method: 'PUT', headers, body: JSON.stringify({ message: `Order number CC-${next}`, ...(sha ? { sha } : {}),
      content: Buffer.from(JSON.stringify(body, null, 1) + '\n').toString('base64') }) });
    if (w.ok) return `CC-${next}`;
    if (w.status !== 409 && w.status !== 422) throw new Error(`counter ${w.status}`);
  }
  throw new Error('counter busy');
}

export async function fileRequest(payload, token, fetchImpl = fetch) {
  const data = payload.data || {};
  if ((payload.form_name || data['form-name']) !== 'clock-request') return { skipped: 'other form' };
  const id = safeId(data.order_id) || safeId(payload.id) || `req-${Date.now()}`;
  const dir = `requests/${id}`;
  const order = orderFromBrief(data.build_brief) || {};
  const club = order.club_name || data.club || 'unknown club';
  const files = [];

  // crest_print: the one-color image the customer saw in the preview (what prints).
  // crest: their original upload, kept beside it for reference.
  async function grab(field) {
    const info = crestInfo(field);
    if (!info) return null;
    const r = await fetchImpl(info.url);
    if (!r.ok) throw new Error(`crest download ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_CREST) throw new Error(`crest is ${buf.length} bytes`);
    const type = (info.type || r.headers.get('content-type') || '').split(';')[0].trim();
    const fromName = (info.filename || '').split('.').pop().toLowerCase();
    const ext = EXT[type] || (['png', 'jpg', 'jpeg', 'svg', 'webp'].includes(fromName) ? fromName : 'png');
    return { buf, ext };
  }
  const printed = await grab(data.crest_print);
  const original = await grab(data.crest);
  if (printed) {
    files.push([`${dir}/crest.png`, printed.buf]);
    order.crest = 'crest.png';
  }
  if (original) {
    files.push([`${dir}/crest_original.${original.ext}`, original.buf]);
    if (!printed) order.crest = `crest_original.${original.ext}`;   // older page or no canvas: trace the original
  }
  if (!printed && !original) order.crest = '';
  order.request_id = id;
  // who and what, for the shop's Requests inbox (this repo is private)
  order.customer = {
    club: data.club || '', contact: data.contact || '', email: data.email || '', phone: data.phone || '',
    quantity: data.quantity || '1', needed_by: data.needed_by || '', notes: data.notes || '',
  };
  order.filaments = {
    housing: data.filament_housing || '', accents: data.filament_accents || '',
    dial: data.filament_dial || '', numerals: data.filament_numerals || '',
  };
  // custom (non-standard) colors the customer picked: +$15 each per order, priced in the shop admin
  order.custom_colors = String(data.custom_colors || '').split(';').map((x) => x.trim()).filter(Boolean).slice(0, 4);
  order.received = payload.created_at || new Date().toISOString();
  // ordered from a club's own page: link it to the club (only if the page proved it was signed in)
  let portal = null;
  const slug = String(data.club_portal || '').trim();
  if (slug) {
    try {
      const c = await readClub(slug);
      if (c && c.codeHash && String(data.club_key || '') === clubFormKey(c)) {
        portal = c;
        order.club_portal = slug;
        const d = (c.designs || []).find((x) => x.id === String(data.design_id || ''));
        if (d) {
          order.design_id = d.id;
          // the same lettering and colors as a saved design: a reorder (no new setup)
          const sameDesign = d.size === order.size && (d.mount || 'post') === (order.mount || 'post') && d.club_name === (order.club_name || '') && (d.dial_text || '') === (order.dial_text || '') &&
            (d.lower_line || '') === (order.lower_line || '') && JSON.stringify(d.filaments || {}) === JSON.stringify(order.filaments || {});
          if (sameDesign && d.fromOrder) order.reorder_of = d.fromOrder;
        }
      }
    } catch (e) { console.error(`club portal: ${e.message}`); }
  }
  files.push([`${dir}/order.json`, Buffer.from(JSON.stringify(order, null, 1) + '\n')]);
  if (data.build_brief) files.push([`${dir}/brief.txt`, Buffer.from(String(data.build_brief))]);

  for (const [path, bytes] of files) await put(token, path, bytes, `Request ${id}: ${club}`);
  // keep the club's page up to date: this order in its list, and the design saved if it's new
  if (portal) {
    try {
      const same = (d) => d.size === order.size && (d.mount || 'post') === (order.mount || 'post') && d.club_name === (order.club_name || '') && (d.dial_text || '') === (order.dial_text || '') &&
        (d.lower_line || '') === (order.lower_line || '') && JSON.stringify(d.filaments || {}) === JSON.stringify(order.filaments || {});
      await updateJSON(`clubs/${portal.slug}.json`, (c) => {
        const designs = c.designs || [];
        const keep = designs.find((d) => d.id === order.design_id && same(d));
        const added = keep ? [] : [{
          id, name: `${order.club_name || c.name} · ${order.size === 'wall' ? 'wall clock' : order.size + ' mm' + (order.mount === 'desk' ? ' desk' : '')}`,
          size: order.size, mount: order.mount === 'desk' ? 'desk' : 'post', club_name: order.club_name || '', dial_text: order.dial_text || '', lower_line: order.lower_line || '',
          filaments: order.filaments || {}, ams: order.ams || [],
          crest: order.crest === 'crest.png' ? `${dir}/crest.png` : '', crestOriginal: order.crest && order.crest !== 'crest.png' ? `${dir}/${order.crest}` : (files.find(([p]) => /crest_original/.test(p)) || [''])[0],
          fromOrder: id, createdAt: order.received,
        }];
        return { ...c, orders: [...(c.orders || []), id].slice(-500), designs: [...designs, ...added].slice(-60) };
      }, `Club ${portal.slug}: order ${id}`);
    } catch (e) { console.error(`club portal update: ${e.message}`); }
  }
  // its order number; if this fails the shop admin numbers it the next time the order list loads
  let number = null;
  try {
    number = await takeNumber(token, fetchImpl);
    const now = new Date().toISOString();
    const admin = { number, status: 'new', price: 0, ship: 0, promised: '', payments: [], notes: '', history: [{ at: now, status: 'new' }], updatedAt: now,
      ...(portal && portal.rep ? { rep: portal.rep } : {}) };
    await put(token, `${dir}/admin.json`, Buffer.from(JSON.stringify(admin, null, 1) + '\n'), `Order ${number}: ${id}`);
  } catch (e) { console.error(`order number: ${e.message}`); }
  return { filed: files.map(([p]) => p), number };
}

export const handler = async (event) => {
  const token = process.env.CLOCK_PIPELINE_TOKEN;
  let payload;
  try { payload = JSON.parse(event.body).payload; } catch { return { statusCode: 400, body: 'bad payload' }; }
  if (!token) {
    console.log('CLOCK_PIPELINE_TOKEN not set; request not filed to the pipeline repo');
    return { statusCode: 200, body: 'not configured' };
  }
  try {
    const out = await fileRequest(payload, token);
    console.log(JSON.stringify(out));
    return { statusCode: 200, body: JSON.stringify(out) };
  } catch (e) {
    // Never fail the submission itself: the email still carries everything.
    console.error(`filing failed: ${e.message}`);
    return { statusCode: 200, body: 'filing failed' };
  }
};
