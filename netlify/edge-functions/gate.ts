/**
 * Access code gate.
 *
 * Netlify's own password protection is a paid feature, so this does the same
 * job at the edge: every request needs a cookie carrying the hash of the code
 * in the ACCESS_CODE environment variable, or it gets a code-entry page.
 *
 * The raw code is never stored in the cookie or in this repository. Change it
 * by editing ACCESS_CODE in the project's environment variables and redeploying.
 * With no ACCESS_CODE set the site stays open, so a misconfiguration cannot
 * lock everyone out.
 *
 * The shop's admin area (/admin and /api/admin) has its own password in
 * ADMIN_CODE and its own cookie. It fails closed: with no ADMIN_CODE set it
 * stays locked, and the customers' access code never opens it.
 */

const COOKIE = 'clockgate';
const SALT = '::clockrequest';
const THIRTY_DAYS = 60 * 60 * 24 * 30;

async function sha256(value: string): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const ADMIN_COOKIE = 'ccadmin';
const ADMIN_SALT = '::clubclocks-admin';

type GateText = { action: string; title: string; heading: string; intro: string; label: string; error: string; button: string };
const CUSTOMER: GateText = {
  action: '/__gate', title: 'Club Clocks by Afternoon Golf Club', heading: 'Enter your access code',
  intro: 'This page is for clubs working with the shop. Use the code you were sent.',
  label: 'Access code', error: 'That code was not recognised. Check it and try again.', button: 'Continue',
};
const ADMIN: GateText = {
  action: '/__admin', title: 'Club Clocks · Shop admin', heading: 'Shop admin',
  intro: 'Orders, quotes, payments and costing. Sign in with the admin password.',
  label: 'Admin password', error: 'That password was not recognised.', button: 'Sign in',
};

function gatePage(failed: boolean, t: GateText = CUSTOMER): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="robots" content="noindex">
<title>${t.title}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/site.webmanifest">
<meta name="theme-color" content="#1E4A3A">
<meta name="apple-mobile-web-app-title" content="Club Clocks">

<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Source+Serif+4:opsz,wght@8..60,400;8..60,600&display=swap">
<style>
:root{--bg:#F1F2F4;--surface:#FFFFFF;--sunk:#F7F8F9;--ink:#191C20;--muted:#6B737C;
  --rule:#DBDFE4;--brass:#7A7040;--bad:#9A3029;color-scheme:light}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#141619;--surface:#1C1F24;
  --sunk:#181B1F;--ink:#E9EBEE;--muted:#8B939C;--rule:#2C3138;--brass:#BCAF6E;--bad:#E08B81;color-scheme:dark}}
:root[data-theme="dark"]{--bg:#141619;--surface:#1C1F24;--sunk:#181B1F;--ink:#E9EBEE;
  --muted:#8B939C;--rule:#2C3138;--brass:#BCAF6E;--bad:#E08B81;color-scheme:dark}
html,body{margin:0;height:100%}
body{background:var(--bg);color:var(--ink);font-family:'Inter',system-ui,sans-serif;
  display:grid;place-items:center;
  padding-left:max(16px,env(safe-area-inset-left,0px));padding-right:max(16px,env(safe-area-inset-right,0px))}
.card{background:var(--surface);border:1px solid var(--rule);border-radius:14px;padding:34px 30px;
  width:min(420px,100%);box-shadow:0 1px 2px rgba(17,20,24,.06),0 8px 24px rgba(17,20,24,.06)}
.eyebrow{display:flex;align-items:center;gap:9px;color:var(--brass);font-size:11px;font-weight:600;
  letter-spacing:.14em;text-transform:uppercase;margin:0 0 12px}
.pip{width:7px;height:7px;border-radius:50%;background:var(--brass)}
h1{font-family:'Source Serif 4',Georgia,serif;font-weight:600;font-size:26px;margin:0 0 10px;line-height:1.15}
p{color:var(--muted);font-size:14.5px;line-height:1.55;margin:0 0 20px}
label{display:block;font-size:12px;font-weight:600;color:var(--ink);margin:0 0 6px}
input{width:100%;box-sizing:border-box;font:inherit;font-size:15px;color:var(--ink);background:var(--sunk);
  border:1px solid var(--rule);border-radius:9px;padding:11px 12px;letter-spacing:.04em}
input:focus{outline:2px solid var(--brass);outline-offset:-1px;border-color:var(--brass)}
button{margin-top:14px;width:100%;appearance:none;border:1px solid var(--brass);background:var(--brass);
  color:#fff;font:inherit;font-size:15px;font-weight:600;padding:11px 18px;border-radius:9px;cursor:pointer}
button:hover{filter:brightness(1.06)}
button:focus-visible{outline:2px solid var(--brass);outline-offset:2px}
.err{color:var(--bad);font-size:13px;margin:12px 0 0}
</style>
</head>
<body>
  <form class="card" method="POST" action="${t.action}">
    <img src="/logo.svg" alt="Club Clocks by Afternoon Golf Club" style="display:block;width:100%;max-width:300px;height:auto;margin:0 0 18px">
    <h1>${t.heading}</h1>
    <p>${t.intro}</p>
    <label for="code">${t.label}</label>
    <input id="code" name="code" type="password" autocomplete="${t === ADMIN ? 'current-password' : 'one-time-code'}"
           autocapitalize="off" autocorrect="off" spellcheck="false" autofocus required>
    <button type="submit">${t.button}</button>
    ${failed ? `<p class="err">${t.error}</p>` : ''}
  </form>
</body>
</html>`;
}

/* brand files a phone fetches for its home-screen icon, before anyone has the code */
const PUBLIC = new Set(['/favicon.svg', '/favicon-32.png', '/apple-touch-icon.png', '/icon-192.png',
  '/icon-512.png', '/site.webmanifest', '/logo.svg', '/logo-light.svg', '/logo-mark.svg', '/logo.png', '/logo-light.png',
  // the assembly guide is open to anyone, so the QR card in the box works without the order code
  '/assembly', '/assembly.html', '/manifest_516.json', '/manifest_440.json', '/manifest_363.json',
  '/meshes_516.b64.txt', '/meshes_440.b64.txt', '/meshes_363.b64.txt',
  // the wholesale price sheet is shared with shops by link
  '/wholesale', '/wholesale.html', '/wholesale_516.png', '/wholesale_440.png', '/wholesale_363.png']);

const HTML = { 'content-type': 'text/html; charset=utf-8', 'x-robots-tag': 'noindex' };

const isAdminPath = (p: string) =>
  p === '/admin' || p.startsWith('/admin/') || p === '/api/admin' || p.startsWith('/api/admin/') || p === '/__admin';

async function adminGate(request: Request, url: URL): Promise<Response | undefined> {
  const code = Netlify.env.get('ADMIN_CODE');
  const api = url.pathname.startsWith('/api/admin');
  if (!code) {                                         // fails closed
    const msg = 'The admin area is not set up yet: add ADMIN_CODE in the Netlify environment variables, then redeploy.';
    return api
      ? Response.json({ error: msg }, { status: 503 })
      : new Response(`<!doctype html><meta charset="utf-8"><title>Admin locked</title><p style="font:16px system-ui;margin:40px">${msg}</p>`,
          { status: 503, headers: HTML });
  }
  const expected = await sha256(code + ADMIN_SALT);
  if (url.pathname === '/__admin') {
    if (request.method !== 'POST') return new Response(gatePage(false, ADMIN), { status: 401, headers: HTML });
    const given = String((await request.formData()).get('code') ?? '').trim();
    if (given && (await sha256(given + ADMIN_SALT)) === expected) {
      return new Response(null, {
        status: 303,
        headers: {
          Location: '/admin/',
          'Set-Cookie': `${ADMIN_COOKIE}=${expected}; Path=/; Max-Age=${THIRTY_DAYS}; HttpOnly; Secure; SameSite=Strict`,
        },
      });
    }
    await new Promise((r) => setTimeout(r, 900));      // slows guessing
    return new Response(gatePage(true, ADMIN), { status: 401, headers: HTML });
  }
  const cookies = (request.headers.get('cookie') ?? '').split(/;\s*/);
  if (cookies.includes(`${ADMIN_COOKIE}=${expected}`)) return;    // through to the admin site / API
  return api
    ? Response.json({ error: 'Not signed in' }, { status: 401 })
    : new Response(gatePage(false, ADMIN), { status: 401, headers: HTML });
}

export default async (request: Request): Promise<Response | undefined> => {
  const url0 = new URL(request.url);
  if (isAdminPath(url0.pathname)) return adminGate(request, url0);   // before the customer gate, which may be open

  const code = Netlify.env.get('ACCESS_CODE');
  if (!code) return;                                  // not configured: stay open

  const expected = await sha256(code + SALT);
  const url = new URL(request.url);
  if (PUBLIC.has(url.pathname)) return;

  if (url.pathname === '/__gate') {
    if (request.method !== 'POST') {
      return new Response(gatePage(false), { status: 401, headers: HTML });
    }
    const form = await request.formData();
    const given = String(form.get('code') ?? '').trim();
    if (given && (await sha256(given + SALT)) === expected) {
      return new Response(null, {
        status: 303,
        headers: {
          Location: '/',
          'Set-Cookie':
            `${COOKIE}=${expected}; Path=/; Max-Age=${THIRTY_DAYS}; HttpOnly; Secure; SameSite=Lax`,
        },
      });
    }
    return new Response(gatePage(true), { status: 401, headers: HTML });
  }

  const cookies = (request.headers.get('cookie') ?? '').split(/;\s*/);
  if (cookies.includes(`${COOKIE}=${expected}`)) return;   // through to the site

  return new Response(gatePage(false), { status: 401, headers: HTML });
};

export const config = { path: '/*' };
