/**
 * Public shop status for the order site, the wholesale page and quotes: today, only the
 * out-of-office notice the shop switches on in the admin's Settings.
 */
import { getSettings, activeOoo } from '../lib/shop.mjs';

export const config = { path: ['/api/status'] };

export default async () => {
  let ooo = null;
  try { if (process.env.CLOCK_PIPELINE_TOKEN) ooo = activeOoo(await getSettings()); } catch (e) { console.error(e); }
  return Response.json({ ooo }, { headers: { 'cache-control': 'public, max-age=60', 'x-robots-tag': 'noindex' } });
};
