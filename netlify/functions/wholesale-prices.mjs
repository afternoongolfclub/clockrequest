/**
 * The published wholesale price list, for the /wholesale page.
 *
 * Reads config/wholesale_prices.json from the private pipeline repo (written by the shop admin's
 * "Refresh wholesale prices" button) and returns prices only, never costs. The edge gate keeps this
 * path behind the wholesale access code, and it is checked again here.
 */
export const config = { path: ['/api/wholesale-prices'] };

const REPO = process.env.CLOCK_PIPELINE_REPO || 'afternoongolfclub/clock-pipeline';
const SALT = '::clockrequest';   // same as netlify/edge-functions/gate.ts

async function sha256(v) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v));
  return Array.from(new Uint8Array(b)).map((x) => x.toString(16).padStart(2, '0')).join('');
}

export default async (req) => {
  const code = process.env.ACCESS_CODE;
  if (code) {
    const want = `clockgate=${await sha256(code + SALT)}`;
    if (!(req.headers.get('cookie') || '').split(/;\s*/).includes(want)) return Response.json({ error: 'Enter the access code' }, { status: 401 });
  }
  const token = process.env.CLOCK_PIPELINE_TOKEN;
  if (!token) return Response.json({ error: 'not configured' }, { status: 503 });
  const r = await fetch(`https://api.github.com/repos/${REPO}/contents/config/wholesale_prices.json?ref=main`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.raw', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'clubclocks-wholesale' },
  });
  if (!r.ok) return Response.json({ error: 'no published prices' }, { status: 404 });
  const d = await r.json();
  const prices = {};
  for (const k of ['516', '440', '363', 'wall']) {
    const p = d.prices && d.prices[k];
    if (p && +p.ws > 0) prices[k] = { ws: Math.round(+p.ws), rt: Math.round(+p.rt || +p.ws * 2) };
  }
  return Response.json({ prices, setupFee: Math.round(+d.setupFee || 75), updatedAt: d.updatedAt || null },
    { headers: { 'cache-control': 'private, max-age=60', 'x-robots-tag': 'noindex' } });
};
