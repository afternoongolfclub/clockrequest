# Club Clocks by Afternoon Golf Club

The order site for Club Clocks (formerly the Clock Request Desk).

Static order page for custom branded golf-club clocks, printed on a Bambu Lab P1S.

Visitors choose a layout, set the lettering, upload a crest and pick Bambu Lab
filament colors. The preview is drawn from the real print geometry — the
silhouette, accents and dial numerals are traced from the production meshes,
and the arc text sits on the measured radii (61.14 mm at the crown, 57.97 mm
below), shrinking to fit the way the plate builder does. It stops at a 3.1 mm
cap height, the point where relief stops printing cleanly at a 0.4 nozzle.

The lettering face is Caladea Bold, subset and embedded, so the preview uses
the same type as the print.

## Deploying

Live at https://clubclocks.netlify.app

No build step. Netlify serves the repo root; `netlify.toml` sets that.
Pushes to `main` deploy automatically.

## Access code

The order site is public. Only the wholesale price sheet (`/wholesale` and its
images) asks for a code, through `netlify/edge-functions/gate.ts`. Netlify's
built-in password protection is a paid feature; this does the same job on the
free tier.

The code lives in the `ACCESS_CODE` environment variable, never in this repo.
Change it under Project configuration > Environment variables, then redeploy.
Visitors are remembered for 30 days by an HttpOnly cookie holding a hash of the
code, not the code. Clearing `ACCESS_CODE` leaves the site open rather than
locking everyone out.

## Submissions

The order form posts to Netlify Forms under the name `clock-request`, with the
crest sent as a file field. Submissions appear under **Forms** in the Netlify
dashboard. The hidden fields carry the configurator state, and `spec` is a
readable summary suitable for pasting into a quote.

## Files

- `index.html` — the whole app: markup, styles, geometry and script
- `thanks.html` — post-submit page
- `netlify.toml` — publish directory and headers


## Shop admin (/admin)

https://clubclocks.netlify.app/admin/ — dashboard, orders (status, quote, payments, notes,
build brief, photos of the finished clock), purchases (filament, parts, packaging, tools; receipt
photos or PDFs; CSV export), and costing. Photos are shrunk to 2000 px JPEG in the browser before upload
(4.5 MB cap per file). Sign-in is the `ADMIN_CODE` environment variable (separate from the
customers' `ACCESS_CODE`; the admin area stays locked while it is unset). Data lives in the private
`afternoongolfclub/clock-pipeline` repo: `requests/<id>/admin.json` per order,
`requests/<id>/photos/`, `books/purchases.json`, `books/receipts/` and `config/costing.json`, read and written by `netlify/functions/admin-api.mjs` with
`CLOCK_PIPELINE_TOKEN`.

### Invoices (Admin → Invoices)

Every live invoice on every order, the shop's and the sales reps', with what's paid, what's owed and
when it was last emailed. Tick invoices (or tick the header box for everything shown) to:

- **Email** them, one email per invoice, from a subject and message with `{placeholders}` filled in
  per invoice (`{hi} {club} {invoice} {link} {balance} {due}`…). Paid invoices and orders with no
  email address are left out. The wording is remembered in the browser.
- **Record payment**: one date and method for all, an amount per invoice (defaults to the full
  balance). Payments go on the order, exactly as if added on the order sheet.
- **Mark as sent** (sent some other way), or **Copy links**.

Email goes out through the shop's Gmail, so it comes from that address, replies land there and
copies are in its Sent folder (`netlify/lib/mail.mjs`, no extra packages). Set two environment
variables in Netlify (Project configuration > Environment variables), then redeploy:

- `GMAIL_USER`: `afternoongolfclub@gmail.com`
- `GMAIL_APP_PASSWORD`: a Google app password for that account: Google Account > Security >
  2-Step Verification (must be on) > App passwords > make one named "Club Clocks", paste the
  16 letters (spaces are fine).

Until they are set, the Email button offers "Open in mail app", which opens each email in turn
in your mail app and marks it sent.

Sales reps can make quotes and invoices on their own orders from /sales (`POST /api/sales/orders/<id>/quotes|invoices`,
the same `makeDoc` in `netlify/lib/shop.mjs` the admin uses). Each is marked with the rep (`by`) and shows on
the order sheet and in Invoices; reps can withdraw only their own, and payments are recorded by the shop.
