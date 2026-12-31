# Meditrak

A self-hosted, server-rendered medication tracker you can install on your phone as a PWA.

- **Medications** — tablets, capsules or vials, with a strength and a default dose.
- **Stock** — every box/packet/vial you receive is recorded with batch, expiry and quantity
  (tablet/capsule count, or strength in mg/ml + total volume for vials). Doses are deducted
  automatically: opened items first, then the soonest expiry; expired items are never used;
  a dose that runs past one vial carries on into the next.
- **Schedules** — daily at set times, every N days, specific weekdays, or as needed. Each
  schedule has its own dose (defaults to one tablet, or the vial's default dose) shown with
  a live conversion ("= 2 tablets", "≈ 0.4 ml at 50 mg/ml").
- **Supplies** — syringes, needles, swabs etc. Link them to a medication with a per-dose
  quantity to use them automatically; you can also use, restock or recount them manually.
- **Blood tests** — define each test you track (name, unit, optional minimum/maximum range),
  record all the results from one blood draw in a single form, and see each test charted over
  time with dashed marker lines at the range limits and out-of-range results flagged.
- **Claude** — link Meditrak to your own Claude account and ask Claude about your blood results.
- **Today view** — take / adjust / skip each dose, undo mistakes (stock is restored), plus
  alerts for low stock, days of supply left, expiring and expired items.
- **Reminders** — Web Push notifications at each dose time with a *Mark taken* button, and an
  optional follow-up if a dose hasn't been logged.
- **Accounts** — sign in with **myHearth** (authentik), or any OpenID Connect provider; each
  user creates their own profile (name, time zone, reminder preferences) and only sees their
  own data. JSON export and full account deletion are on the Profile page.
- **Label printing** — link the label printing service to your account through myHearth, then
  *Medicines → Print label* prints your doses on a Brother label printer.

## Quick start (local)

```bash
npm install
DEV_LOGIN=true npm run dev     # http://localhost:3000, name-only dev sign-in
```

Push and PWA install work on `localhost` without HTTPS, so you can try everything on your
computer first.

## Production

1. Copy `.env.example` to `.env` and fill in `BASE_URL` and the `OIDC_*` values.
2. In myHearth (authentik) create an **OAuth2/OpenID Provider** and an application for it
   (see *Signing in with myHearth* below), or a confidential OIDC client in another provider,
   with redirect URI `https://<your host>/auth/callback` (and post-logout URI
   `https://<your host>/login`).
3. Run it:
   ```bash
   docker compose up -d --build
   ```
   If port 3000 is taken on the host, set `HOST_PORT` (e.g. `HOST_PORT=3080`) in `.env`.
   Use `HOST_BIND=127.0.0.1` when the reverse proxy runs on the same machine.
   The container fixes ownership of `./data` on start and runs the app as `PUID:PGID`
   (default `1000:1000`), never as root.
4. Put it behind a reverse proxy with HTTPS (Caddy, Traefik, nginx…). **HTTPS is required**
   for installing the PWA and for notifications on phones.

Data (SQLite DB, generated session secret and VAPID keys) lives in `./data` — back that folder
up. Keep `VAPID_*` keys stable or devices will need to re-enable notifications.

## Installing on your phone

- **Android (Chrome):** open the site → menu → *Install app* (or use the button on Profile).
  Then Profile → *Enable notifications*.
- **iPhone/iPad (iOS 16.4+):** open in Safari → Share → *Add to Home Screen*, open Meditrak
  from the Home Screen, then Profile → *Enable notifications*. iOS doesn't show notification
  action buttons, so tap the notification to open the app and log the dose.

## Signing in with myHearth

In authentik (`auth.myhearth.uk`):

1. **Applications → Providers → Create → OAuth2/OpenID Provider**, named `Meditrak`.
   * Client type **Confidential**; copy the client ID and secret into `OIDC_CLIENT_ID` /
     `OIDC_CLIENT_SECRET`.
   * Redirect URIs: `https://<your host>/auth/callback` (strict).
   * Scopes: `openid`, `email`, `profile` (the defaults).
   * **Subject mode: Based on the User's hashed ID** (the default). Keep it the same on the
     label printing service's provider: linking checks that both see the same subject.
2. **Applications → Create**: name `Meditrak`, slug `meditrak`, provider `Meditrak`, launch URL
   `https://<your host>/`. Bind the groups that may use it.
3. `OIDC_ISSUER=https://auth.myhearth.uk/application/o/meditrak/` and `OIDC_PROVIDER_NAME=myHearth`.

To show Meditrak on the HendoNET portal's Home page, add it under **Home Links**.

### Moving to myHearth

Accounts belong to a sign-in (provider + subject), so switching `OIDC_ISSUER` would otherwise
give everyone a new, empty account. Three ways to bring accounts over, use any of them:

* **Signed in already:** anyone still signed in with the old provider sees a banner and a
  *Move my account to myHearth* button on Profile. They sign in to myHearth once and the
  account moves. Sessions last 30 days, so most regular users take this route.
* **Prove it with the old sign-in:** set `LEGACY_OIDC_*` to the old provider and add
  `https://<your host>/auth/migrate/callback` to its redirect URIs. Someone who lands on a
  new, empty myHearth account gets *Bring my account over* on the profile page; they sign in
  with the old provider once and their account (medicines, stock, history, reminders) moves.
* **Match by e-mail:** `OIDC_MIGRATE_BY_EMAIL=true` moves an account automatically on first
  myHearth sign-in when exactly one old account has the same e-mail address. Only turn this on
  if the old provider verified every address.

A move never overwrites data: the myHearth account it moves onto must be empty. Linked apps
are unlinked by a move, so link them again afterwards. Remove the `LEGACY_OIDC_*` settings
once everyone has moved.

## Label printing (linked through myHearth)

People link the [label printing service](https://github.com/whizbangpop/label-printing) to
their own account; nobody copies keys around.

1. Generate a secret (`openssl rand -hex 32`) and set it as `LABELS_LINK_SECRET` here and
   `MEDITRAK_LINK_SECRET` on the label server, with `LABELS_URL` here and `MEDITRAK_URL` there.
   The label server needs myHearth sign-in turned on (its own OAuth2/OpenID provider).
2. A person clicks **Connect Meditrak** on the label site (or *Medicines → Print label* here).
   Meditrak checks they're the same myHearth user on both, asks them to approve, and gives
   the label server a key for their account only (`medications:read` and `labels:print`).
3. **Medicines → Print label** lists their doses, shows a preview and prints on their label
   printer. The label site's *Load from Meditrak* also loads their own list.
4. Unlink on **Profile → Linked apps** or on the label site; either side revokes the key.

**Behind Cloudflare Access:** the server-to-server calls go to `/api/v1` on each side. Give each
host a **Service Auth** Access application on path `api/v1` (Meditrak already needs one for the
API below) and set `LABELS_CF_ACCESS_CLIENT_ID` / `_SECRET` here and
`MEDITRAK_CF_ACCESS_CLIENT_ID` / `_SECRET` on the label server.

## Barcode scanner app (Zebra Android)

`scanner-app/` is an Android app for Zebra scanners: book medicines in by barcode, fill a
medication tray, and correct doses that weren't taken. See [scanner-app/README.md](scanner-app/README.md)
to install it. To connect it, open **Profile → API keys**, create a key with **Scanner app** access and
scan the QR code (it uses `BASE_URL` as the address).

**The tray.** Each medicine sits in an AM or PM compartment for a day. At the tray times (10:00 and
22:00 unless changed in the app's settings) Meditrak records what is in the compartment as **taken**,
whether or not the scanner is on; mark it *Not taken* in the app and it becomes a not-taken entry with
the reason, and the stock is put back. A tray dose is logged against the scheduled dose in the same
half of the day, so it shows on the chart and is never counted twice; if that dose is scheduled later
than the tray time, Meditrak waits for it. A medicine with no schedule shows in History only.
Tablets in the tray still count as stock until they are recorded.

**Behind Cloudflare Access:** the app uses `/api/v1`, like the API below. Set
`SCANNER_CF_ACCESS_CLIENT_ID` / `_SECRET` to a service token and the QR code will include it.

## Analysing blood results with Claude

People can link Meditrak to their own Claude account. The analysis happens in Claude, on their
Claude plan, so there's no API key to set up and nothing for the server to pay.

Anthropic [doesn't allow](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use)
other apps to offer Claude sign-in or use someone's subscription for them, so Meditrak doesn't call
Claude. Instead it's a [custom connector](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)
(remote MCP server) that Claude reads from:

1. **Blood tests → Analyse with Claude** shows the address to add in Claude (`https://<your host>/mcp`).
2. Claude sends the person to Meditrak to sign in and approve. Blood results are always included;
   current medicines only if they tick the box.
3. They ask Claude about their results in any chat. Access is read-only. Unlink on the same page or
   on Profile; that cuts Claude off immediately.

What Claude reads is sent to Anthropic. Meditrak never sees any Claude credentials. Claude Code
isn't supported, only the Claude apps (web, desktop, mobile).

**Network:** Claude connects from Anthropic's servers, so Meditrak must be reachable from the
internet over HTTPS on port 443, and `BASE_URL` must be exactly the public address. A server that's
only on your home network or VPN won't work.

**Behind Cloudflare Access:** Claude can't send a service token. Add a **Bypass** application for the
paths `mcp`, `oauth/token`, `oauth/register`, `.well-known/oauth-protected-resource*` and
`.well-known/oauth-authorization-server`. These hold no data without a token Meditrak issued. Leave
`oauth/authorize` behind Access, since people open that one in their browser.

## Read-only API (label printer)

Other apps can read your current medicines and schedules with an API key: one issued by
linking (above), or a personal key for apps that can't link.

1. **Profile → API keys → Create key.** Copy the key (it starts `mtk_`); it's shown once. Only a
   hash is stored. Each key belongs to one person and only ever sees that person's data.
2. Call `GET /api/v1/medications` with `Authorization: Bearer mtk_...`. It returns the profile name
   and every non-archived medicine with its active schedules: times, days, dose and a short dose
   ("2 tablets", "125 mg (0.5 ml)"). A read-only key can't change anything.
3. Revoke the key on the Profile page to cut off access immediately. Deleting your account deletes
   your keys.

**Behind Cloudflare Access:** Access would send API calls to its login page. Create a service token
(Zero Trust → Access → Service credentials) and a second self-hosted application for your Meditrak
host with **path `api/v1`** and a **Service Auth** policy that includes that token. The calling app
sends the token's `CF-Access-Client-Id` / `CF-Access-Client-Secret` headers as well as the API key.

## How it fits together

```
src/
  server.js        Express app, sessions (signed cookie), CSRF, routing
  auth.js          OIDC (authorization code + PKCE) with myHearth, moving accounts, dev login, logout
  accounts.js      Moving an account onto a new sign-in
  links.js         Linked apps: the link (authorization code) flow, calling the label service
  claude.js        The link to a person's Claude account (tokens)
  bloodlist.js     Blood results as data, for Claude
  medlist.js       Current medicines as data, and as label rows
  db.js            SQLite schema (better-sqlite3)
  schedule.js      Dose time engine (time-zone and DST aware)
  stock.js         Stock maths, dose recording/undo, disposable usage
  push.js          VAPID/web-push, reminder scheduler (every 30s), signed action tokens
  tray.js          Medication tray: filling, recording AM/PM automatically (every minute), corrections
  barcode.js       Reads EAN/UPC and GS1 DataMatrix codes (expiry and LOT)
  medforms.js      Validation shared by the web forms and the scanner API
  apitokens.js     API keys (hashed): personal keys and linked-app keys with scopes
  routes/          doses (Today, history), medications (+stock, schedules), disposables, bloods, profile, push API,
                   api (/api/v1: read-only data with API keys, link token/revoke), links (approve
                   a link, unlink, dispense label), claude (approve/unlink Claude), mcp (what Claude
                   calls: OAuth endpoints and the read-only MCP server)
views/             EJS templates
public/            CSS, client JS, service worker, manifest, icons
scanner-app/       Android app for Zebra barcode scanners (talks to /api/v1/scanner)
test/              Server tests: npm test
```

Doses are logged against a schedule *occurrence* (schedule + time), so each reminder slot can
only be logged once; unscheduled doses can be logged any time.

Run one instance only — the reminder scheduler runs in-process.
