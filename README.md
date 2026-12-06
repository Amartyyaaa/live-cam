# Clock1t — say hi to the world 👋

Random 1-on-1 **video and text chat** with strangers from every corner of the planet — in the spirit of Omegle and
Monkey, rebuilt for a worldwide audience with safety, speed and 12 languages from day one.

> **Name.** The brand is set with one setting, `APP_NAME` (default `Clock1t`). See
> [docs/DESIGN.md](docs/DESIGN.md) for the naming notes and the full UI design system.

<p align="center">
  <img src="docs/screenshots/home-desktop.jpg" alt="Landing page: the name spelled out of hellos in many languages" width="45%">
  <img src="docs/screenshots/lobby-desktop.jpg" alt="Lobby: camera preview, video/text switch, interests and Start" width="45%">
</p>
<p align="center">
  <img src="docs/screenshots/chat-desktop.jpg" alt="Video chat on desktop" width="66%">
  <img src="docs/screenshots/chat-mobile.jpg" alt="Video chat on a phone" width="24%">
</p>
<p align="center">
  <img src="docs/screenshots/signin-desktop.jpg" alt="Sign in or create an account" width="45%">
  <img src="docs/screenshots/guidelines-dialog.jpg" alt="Community guidelines to accept once" width="45%">
</p>

**The journey:** landing page → **Start** → sign in (Google, Facebook or email) → accept the community guidelines (once) →
lobby with your camera preview → **Start** → meet someone. Nobody is matched until they press Start in the lobby.

## Features

**Landing & sign-in**
- ✨ Intro animation: hellos in 30+ languages float in and fly together to spell the brand name (respects reduced motion)
- 🃏 Rich landing page: photo cards band, desktop + phone showcase, how it works and safety shown with real UI, interests & flags, FAQ
- 🔐 **Continue with Google**, **Continue with Facebook** or **email & password** before chatting — throwaway trolls can't just reload, and bans stick to the account
- 🗑️ People can **delete their account** themselves from the account menu
- ✅ **Community guidelines** (18+, Terms, Privacy, Guidelines) accepted once per account, versioned so you can ask again after changes
- 🎛️ **Lobby** like a video call's pre-join screen: camera preview, Video/Text switch, interests, language filter, Start

**Chat**
- 🎥 Peer-to-peer **video** (WebRTC) and **text-only** mode, side-by-side text chat with typing indicator & quick replies
- ⚡ Instant matching; **interests** first (people who share the most tags), then random after a few seconds — like Omegle
- 🌐 **Cross-language interests**: “Music”, “Música” and “音楽” are the same tag, so people match across languages
- 🗣️ Optional **“only people who speak my language”** filter
- 🏳️ Stranger's **country flag** (renders on Windows too) — from Cloudflare/Vercel/CloudFront geo headers or the device time zone
- 👉 **Swipe to skip** on phones, **Esc** on desktop, auto-find-next, switch camera, device picker
- 🎙️ Camera & mic are requested once and stay on during video chat — like Monkey, no mute/camera-off buttons
- 📱 Mobile-first split-screen layout, desktop layout with picture-in-picture, installable PWA

**Worldwide**
- 🌍 **12 languages**, server-rendered (instant, SEO-indexed `/es`, `/hi`, `/ar`… with `hreflang`):
  English, Español, Português, Français, Deutsch, العربية (RTL), हिन्दी, Bahasa Indonesia, Türkçe, Русский, 日本語, 简体中文
- Auto-detects the browser language; remembers manual choice
- Low-bandwidth defaults (640×480, capped bitrate) for mobile networks; a tiny WebSocket protocol with automatic reconnect
- Runs on a Node.js server **or free on Cloudflare Workers** (no credit card) — same code, same pages
- STUN + **TURN** support (self-hosted coturn, any provider, or Cloudflare's global TURN) so strict NATs and mobile carriers connect

**Safety** (the reason Omegle shut down in 2023 — take it seriously)
- Accounts + 18+ guidelines acceptance before anyone is matched; Terms, Privacy Policy and Community Guidelines pages
- **Report** button (also works for the person you *just* skipped); reported people are never re-matched with the reporter
- **Automatic temporary bans** after reports from several different people — on the account *and* the browser; bans survive restarts
- Video **blurs while you're reporting**; optional “blur new people until I tap”
- Links blocked in chat (anti-spam/scam), message cleaning, rate limits on everything
- Admin API to review reports (with the last messages of the reported chat), accounts, and ban/unban
- Strangers never see names or emails — only a country flag; passwords never leave the browser; no ads/trackers;
  IPs stored only as keyed hashes; optional `FORCE_RELAY` hides IPs from strangers
- Strict security headers (CSP with no inline scripts, no framing, camera/mic limited to the site), HttpOnly session cookies

## Quick start

Requires **Node.js 20.11+** (check with `node -v`).

**1. Get the code.** Until it's merged into `main`, the app lives on the `claude/beautiful-volta-k7nkqw` branch:

```bash
git clone -b claude/beautiful-volta-k7nkqw https://github.com/Amartyyaaa/live-cam.git
```

```bash
cd live-cam
```

No Git? On GitHub switch to that branch, click **Code → Download ZIP**, unzip it, and open a terminal *inside*
the unzipped folder.

**2. Install and start — inside the project folder** (the one that contains `package.json`):

```bash
npm install
```

```bash
npm start
```

> **Windows:** running `npm install` anywhere else — e.g. directly in `C:\Users\<you>` — fails with
> `EPERM: operation not permitted`. Keep the project in a plain folder such as `C:\dev\live-cam`
> (OneDrive-synced folders and antivirus "controlled folder access" can also block npm).

Open http://localhost:3000 in two different browsers (or one normal + one private window). In each one: click
**Start video chat**, choose **Create account** (any made-up email works locally), tick both boxes and
**Agree all & continue**, then press **Start video chat** in the lobby.
Cameras need a secure context: `localhost` works; anything else needs **HTTPS**.

**Updating** an existing copy: stop the server (Ctrl+C), then inside the project folder:

```bash
git pull
```

```bash
npm install
```

```bash
npm start
```

For development with auto-restart:

```bash
npm run dev
```

## How it works

```mermaid
sequenceDiagram
    participant A as Browser A
    participant S as Server (Node.js, or Cloudflare Worker + Durable Object)
    participant B as Browser B
    A->>S: find {mode, interests, language}
    B->>S: find {mode, interests, language}
    S-->>A: matched (you create the offer)
    S-->>B: matched
    A->>S: SDP offer + ICE candidates
    S->>B: relayed (validated, same pair only)
    B->>S: SDP answer + ICE candidates
    S->>A: relayed
    A--)B: video & audio, peer-to-peer (or via TURN relay)
    A->>S: chat message
    S->>B: relayed (cleaned, rate-limited, links blocked)
```

Video and audio **never pass through the app server** — it only introduces people and relays small messages, so one
modest server can host thousands of simultaneous users. The only heavy traffic is TURN relaying for users who can't
connect directly.

## Configuration

Everything is set with environment variables — see [`.env.example`](.env.example) for the full, commented list.

| Variable | Default | What it does |
|---|---|---|
| `APP_NAME` | `Clock1t` | Brand name on every page, title and the PWA manifest |
| `PUBLIC_URL` | — | Your site URL (canonical / hreflang / social links, allowed origin) |
| `CONTACT_EMAIL` | `support@example.com` | Shown on legal pages — **set it** |
| `REQUIRE_SIGN_IN` | `true` | Sign in + accept the guidelines before chatting (`false` = anonymous, 18+ dialog only) |
| `GOOGLE_CLIENT_ID` | — | Turns on **Continue with Google** (see [Accounts & sign-in](#accounts--sign-in)) |
| `FACEBOOK_APP_ID` + `FACEBOOK_APP_SECRET` | — | Turn on **Continue with Facebook** (both are needed; keep the secret secret) |
| `ALLOW_EMAIL_SIGNUP` | `true` | Email + password accounts |
| `SESSION_DAYS` | `30` | How long people stay signed in |
| `AUTH_ATTEMPTS_PER_MINUTE` | `10` | Sign-in attempts per IP per minute |
| `SERVER_SECRET` | saved in `DATA_DIR/.secret` | Signs session cookies and keys the IP hashes — keep it stable and secret |
| `ADMIN_TOKEN` | — | Enables the admin API |
| `TURN_URLS` + `TURN_SECRET` | — | Your coturn server (time-limited credentials) |
| `CLOUDFLARE_TURN_KEY_ID` + `CLOUDFLARE_TURN_API_TOKEN` | — | Use Cloudflare's TURN instead |
| `CLIENT_IP_HEADER` | — | e.g. `cf-connecting-ip` when the site sits behind Cloudflare |
| `TRUST_PROXY` | private networks | Which proxies may set `X-Forwarded-For` |
| `REPORT_THRESHOLD` / `BAN_HOURS` / `IP_BAN_HOURS` | `3` / `24` / `1` | Auto-ban policy |
| `BLOCK_LINKS` | `true` | Refuse chat messages containing links |
| `FORCE_RELAY` | `false` | Send all media through TURN (hides IPs; costs bandwidth) |
| `DATA_DIR` | `./data` | Where `users.json`, `bans.json` and `reports.jsonl` live — back it up |

## Accounts & sign-in

Before anyone is matched they must be signed in and have accepted the community guidelines; the server enforces this
too, not just the page.

- **Email & password** (**Continue with email**) — the password never leaves the visitor's browser: it is stretched
  there into a key (PBKDF2-SHA256, 600,000 rounds, salted with the email address — `public/js/password.js`), and the
  server keeps only a salted hash of that key (`server/users.js`). Because the slow part runs in the browser, this
  also fits Cloudflare's free plan. Accounts live in `DATA_DIR/users.json` (Node) or the Lobby's database
  (Cloudflare). There is **no email verification or password reset yet** (both need an email provider). For a public
  launch either add them, or set `ALLOW_EMAIL_SIGNUP=false` and offer Google and Facebook only.
- **Continue with Google** — create a client ID (free, about 5 minutes):
  1. Open [Google Cloud Console](https://console.cloud.google.com/), sign in with your Google account and create a
     project (any name, e.g. Clock1t).
  2. Open **Google Auth Platform** (search for it at the top, or **APIs & Services → OAuth consent screen**) →
     **Get started**: app name, your support email, audience **External**, contact email → **Create**.
     Don't upload a logo — that would need Google's brand verification first.
  3. **Clients → Create client → Web application.** Under **Authorized JavaScript origins** add your site exactly,
     e.g. `https://clock1t.<your-subdomain>.workers.dev` (plus `http://localhost:3000` and `http://localhost` for
     testing) → **Create**, and copy the **Client ID** (`….apps.googleusercontent.com`). It isn't a secret.
  4. **Audience → Publish app**, so everyone can sign in, not only test users (only the basic profile is asked for,
     so no review is needed).
  5. Set `GOOGLE_CLIENT_ID=<the client ID>` and restart. The sign-in page then shows the Google button.

  The server checks Google's signature, audience and expiry on every sign-in itself — no client secret or SDK needed.
- **Continue with Facebook** — create a Facebook app (free, about 10 minutes):
  1. Go to [developers.facebook.com](https://developers.facebook.com/), log in with Facebook and register as a
     developer if asked.
  2. **My Apps → Create app**: name it (e.g. Clock1t), choose the use case **Authenticate and request data from users
     with Facebook Login**, and skip connecting a business portfolio.
  3. In the use case's **Facebook Login → Settings**, add
     `https://<your site>/api/auth/facebook/callback` to **Valid OAuth Redirect URIs** (e.g.
     `https://clock1t.<your-subdomain>.workers.dev/api/auth/facebook/callback`) and save.
     Only the default `public_profile` permission is used — no email, friends or photos.
  4. **App settings → Basic**: add your site to **App domains**, set the **Privacy Policy URL** to
     `https://<your site>/privacy` and **User data deletion → Data deletion instructions URL** to
     `https://<your site>/privacy#delete-account`, pick a category and add an app icon (1024×1024:
     [`docs/logo/app-icon-1024.png`](docs/logo/app-icon-1024.png)). At the bottom, **Add platform → Website** with
     `https://<your site>/` as the **Site URL** (this avoids Facebook's "domain isn't included in the app's domains"
     error). Save, then copy the **App ID** and the **App Secret**.
  5. Set `FACEBOOK_APP_ID` and `FACEBOOK_APP_SECRET` and restart. While the app is in *Development* mode only you
     (and other people with a role on the app) can log in — good for a test. Then switch it to **Live** (Publish)
     so everyone can. Meta may ask for extra checks before that; follow what the dashboard asks for.

  Facebook Login runs entirely on the server (the usual code flow with a random `state`, the App Secret and
  `appsecret_proof`); no Facebook script is loaded on the page. People who sign in with Facebook have no email on file.
- **Sessions** are an HttpOnly, SameSite cookie signed with `SERVER_SECRET`, valid for `SESSION_DAYS`.
- **Guidelines** acceptance is stored per account with a version number (`GUIDELINES_VERSION` in `server/users.js`):
  bump it after changing the rules and everyone is asked again.
- **Deleting an account**: the account menu (your initial, top corner) → **Delete account** erases it at once
  (`POST /api/me/delete`) — except while it is banned, so a ban can't be dodged that way. The Privacy page explains
  this under `#delete-account`, which is also the "data deletion instructions" link Facebook asks for.
- Strangers only ever see a country flag — never a name, email or photo.

## Deploying

Three ways to put Clock1t online:

1. **Free, always on: Cloudflare Workers** — no credit card, a fixed `https://clock1t.<you>.workers.dev` address.
   Sign-in there is Google and/or Facebook (see below).
2. **Free, from your own computer** — `share-windows.bat` gives your PC a temporary public link.
3. **A Node.js host** — a single Node.js process with no database. Anything that runs Node, supports WebSockets
   **and keeps a permanent disk** for `DATA_DIR` works: **Render, Railway, Fly.io, DigitalOcean App Platform, a VPS…**
   (Without a permanent disk every account is lost when the server restarts.)

### Free hosting on Cloudflare (no credit card)

The same app runs on Cloudflare's free Workers plan: [`worker/`](worker) renders the pages and a single
**Durable Object** (`worker/lobby.js`) runs the matching, chat and sign-in API with the same code as the Node
server, keeping accounts, bans and reports in its built-in SQLite database. [`wrangler.jsonc`](wrangler.jsonc) holds
the settings.

1. Create a free account at [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up) (email and password,
   no card) and confirm your email.
2. Open **Workers & Pages** and pick your free `workers.dev` subdomain when asked.
3. **Create → Import a repository**: connect GitHub, choose this repository, name the project **`clock1t`** (it must
   match `"name"` in `wrangler.jsonc`) and pick the branch to deploy. Keep the suggested deploy command
   `npx wrangler deploy`; there is no separate build command (wrangler runs `scripts/build-worker.mjs` itself).
4. **Deploy.** After a minute or two the site is live at `https://clock1t.<your-subdomain>.workers.dev`. Every push
   to that branch redeploys it.

   If the first build fails: Cloudflare builds the `main` branch unless told otherwise, and it needs the project name
   to match `"name"` in `wrangler.jsonc`. Fix both under your Worker → **Settings** (Build → Branch, and the name).

Settings live in `wrangler.jsonc` → `"vars"` (they are applied on every deploy, so change them there; a variable
added only in the dashboard is kept, because of `"keep_vars": true`):

- `GOOGLE_CLIENT_ID`, `FACEBOOK_APP_ID` and `ALLOW_EMAIL_SIGNUP` — the ways to sign in. Set Google or Facebook up as
  described in [Accounts & sign-in](#accounts--sign-in), with `https://clock1t.<your-subdomain>.workers.dev` as your
  site, and paste the ID here; Facebook also needs its App Secret, as a dashboard *Secret* (below).
  `ALLOW_EMAIL_SIGNUP: "true"` adds **Continue with email**: the slow password hashing runs in each visitor's
  browser, so it fits the free plan's ~10 ms of computing per request. With at least one way on, people sign in before
  chatting; with all three off the site runs in **anonymous mode** (the 18+ guidelines dialog, no accounts).
- `CONTACT_EMAIL` — shown on the Terms and Privacy pages.

Secrets go in the dashboard instead (**your Worker → Settings → Variables and Secrets → Add**, type *Secret*; they are
kept across deploys): `FACEBOOK_APP_SECRET` for Facebook sign-in, `ADMIN_TOKEN` for the admin API, and optionally `CLOUDFLARE_TURN_KEY_ID` + `CLOUDFLARE_TURN_API_TOKEN` for a TURN
relay. A secret `SERVER_SECRET` is optional (one is generated and stored automatically).

After each deploy, or a change to a variable or secret in the dashboard, the Lobby restarts itself onto the new
version the first time someone visits ([`worker/version.js`](worker/version.js)); people online are reconnected
automatically. `/healthz` shows which version it runs (`"version"`, the start of the version ID in the dashboard's
*Deployments* list).

Free-plan limits: 100,000 requests a day (each page view, API call or connection counts, and chat messages count
at roughly 1/20 of a request), resetting at 00:00 UTC; above that the site stops answering until the reset. No
limit on how many people are online at once. Try it locally with `npm run dev:cloudflare`, test it with
`npm run test:cloudflare`, or deploy from your computer with `npm run deploy:cloudflare`.

### Free: share it from your own computer (Windows)

Double-click **`share-windows.bat`**. It starts Clock1t and opens a free Cloudflare
[Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) (no account, money or card
needed; it installs Cloudflare's `cloudflared` tool with `winget` the first time). After a few seconds it prints a
public address like `https://some-random-words.trycloudflare.com` — share it, and anyone can use the site, cameras
included. Accounts are saved on your computer in `data\`.

Limits: the site is online only while your computer is awake and both windows stay open; the address changes every
time you run it; Cloudflare meant Quick Tunnels for testing and allows about 200 requests at a time (roughly 200
people at once). Google sign-in needs a fixed address, so use email accounts.

### Deploy on Render (easiest)

The repository includes a Render Blueprint ([`render.yaml`](render.yaml)): a web service in Singapore on the
**Starter** plan with a 1 GB disk for accounts and bans, and freshly generated `SERVER_SECRET` and `ADMIN_TOKEN`.
Render's free plan can't be used: it sleeps after 15 minutes and can't keep a disk.

1. Sign up at [render.com](https://render.com) with your GitHub account and add a payment card
   (Starter is about $7 a month plus $0.25 for the disk — check [render.com/pricing](https://render.com/pricing)).
2. **New → Blueprint**, pick this repository and the branch that contains `render.yaml`.
3. Render asks for `CONTACT_EMAIL` (shown on the Terms and Privacy pages). Fill it in and click **Apply**.
4. After the first build (a few minutes) the site is live at `https://clock1t.onrender.com` (or a similar name if
   that one is taken), with HTTPS. Every push to the branch redeploys it automatically; with a disk attached the
   site restarts for about a minute during each update.

Afterwards, in the service's **Environment** tab: add `GOOGLE_CLIENT_ID` for Google sign-in (and add the site's
address to the client's *Authorized JavaScript origins*) and/or `FACEBOOK_APP_ID` + `FACEBOOK_APP_SECRET` for
Facebook sign-in (with the site's `/api/auth/facebook/callback` as a redirect URI), copy `ADMIN_TOKEN` for the admin API, and — once you use
your own domain (**Settings → Custom Domains**) — set `PUBLIC_URL` to it. Starter (0.5 CPU, 512 MB) suits a few
thousand people online at once; switch the instance type to **Standard** when the site gets busy.

### Docker

```bash
docker build -t clock1t .
```

```bash
docker run -d -p 3000:3000 -v clock1t-data:/data --env-file .env --name clock1t clock1t
```

### VPS with automatic HTTPS (Caddy)

```caddyfile
clock1t.example {
    reverse_proxy 127.0.0.1:3000
}
```

Caddy gets a Let's Encrypt certificate automatically and forwards WebSockets. The default `TRUST_PROXY` already trusts a
proxy on the same machine.

### Put Cloudflare in front (recommended for a worldwide audience)

Free DDoS protection, a global edge network, and the `CF-IPCountry` header gives exact visitor countries for the flags.
WebSockets are supported out of the box. Set `CLIENT_IP_HEADER=cf-connecting-ip` and allow only
[Cloudflare's IP ranges](https://www.cloudflare.com/ips/) to reach your server, so nobody can fake that header.

### TURN server — don't skip this

Without TURN, roughly 10–20% of people (strict NATs, many mobile carriers, corporate networks) will see “Couldn't
connect”. Options:

1. **Self-hosted [coturn](https://github.com/coturn/coturn)** on a small VPS with good bandwidth:

   ```ini
   # /etc/turnserver.conf
   listening-port=3478
   tls-listening-port=5349
   fingerprint
   use-auth-secret
   static-auth-secret=<same value as TURN_SECRET>
   realm=turn.clock1t.example
   cert=/etc/letsencrypt/live/turn.clock1t.example/fullchain.pem
   pkey=/etc/letsencrypt/live/turn.clock1t.example/privkey.pem
   no-cli
   no-multicast-peers
   denied-peer-ip=10.0.0.0-10.255.255.255
   denied-peer-ip=172.16.0.0-172.31.255.255
   denied-peer-ip=192.168.0.0-192.168.255.255
   ```

   Then set `TURN_URLS=turn:turn.clock1t.example:3478?transport=udp,turn:turn.clock1t.example:3478?transport=tcp,turns:turn.clock1t.example:5349?transport=tcp` and `TURN_SECRET`.
   For global users, run a few TURN servers in different regions.
2. **Cloudflare Realtime TURN** — anycast across Cloudflare's network; set the two `CLOUDFLARE_TURN_*` variables.
3. **Any TURN provider** with static credentials (`TURN_USERNAME` / `TURN_CREDENTIAL`).

## Moderation & admin API

Reports are kept in memory and appended to `DATA_DIR/reports.jsonl`; bans are saved to `DATA_DIR/bans.json`.
Set `ADMIN_TOKEN` to enable:

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://clock1t.example/api/admin/reports?limit=50
```

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://clock1t.example/api/admin/users?limit=50
```

```bash
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" -H "Content-Type: application/json" \
  -d '{"key":"u:<userId from a report>","hours":720,"reason":"nudity"}' \
  https://clock1t.example/api/admin/bans
```

```bash
curl -X DELETE -H "Authorization: Bearer $ADMIN_TOKEN" https://clock1t.example/api/admin/bans/u:<userId>
```

Ban keys are `u:<userId>` (an account), `c:<clientId>` (one browser) or `i:<ipHash>` (a network — use sparingly;
many people can share one IP).

## ⚠️ Before you launch publicly

Anonymous video chat with strangers attracts abuse. Omegle shut down in November 2023 after 14 years, its founder citing
the cost of fighting misuse. Plan for it from day one:

- [ ] **HTTPS** everywhere and a **TURN** server
- [ ] Set `SERVER_SECRET`, `ADMIN_TOKEN`, `CONTACT_EMAIL`, `PUBLIC_URL`; mount a persistent, backed-up `DATA_DIR`
- [ ] Set up **Google and/or Facebook sign-in**, and add email verification + password reset or turn email sign-up off
- [ ] **Have a lawyer review** the Terms, Privacy Policy and Guidelines (in `server/views/docs/`) for every market you
      target, and translate them. Laws that may apply include the EU Digital Services Act and GDPR, the UK Online Safety Act,
      US federal law requiring providers to report child sexual abuse material to NCMEC, Australia's Online Safety Act,
      India's IT Rules and DPDP Act, and Brazil's LGPD
- [ ] Decide on **age assurance**: a checkbox is the bare minimum, and regulators increasingly expect more
- [ ] Add **automated content moderation** for video and text (e.g. periodic frame sampling to a nudity/CSAM
      classifier, hash-matching services) plus a **human review** workflow for reports and appeals
- [ ] Watch `/healthz`, back up `DATA_DIR`, and review `reports.jsonl` daily

## Scaling

- **One instance** comfortably handles thousands of concurrent users (signalling is tiny; media is peer-to-peer).
- **Several instances**: the matchmaking queue lives in memory. Move it to Redis (the `Matchmaker` class is pure
  and isolated for exactly this) and relay messages between servers with Redis pub/sub. Accounts live in one JSON
  file (`UserStore`): move them to a database such as PostgreSQL at the same time.
- **On Cloudflare**, one Durable Object holds everyone; Cloudflare advises keeping a single object under about
  1,000 requests a second, so very large audiences would need the lobby split by region or language.
- **Bandwidth** goes almost entirely to TURN: budget roughly 0.5–1 Mbps per relayed participant.

## Languages

Each language is one JSON file in [`locales/`](locales). To add one:

1. Copy `locales/en.json` to `locales/<code>.json` (e.g. `vi.json`) and translate the values. Keep `{placeholders}` and
   the `*star*` around the highlighted word in `hero.title`. Missing keys fall back to English.
2. For right-to-left scripts, add the code to `RTL` in `server/render.js` (Arabic, Persian, Hebrew and Urdu are already listed).
3. Restart — the page appears at `/<code>`, in the language menu, the sitemap and `hreflang` tags.

## Renaming the brand

Set `APP_NAME` — the intro animation spells whatever name you choose. The logo (a camera lens in a clock dial) is
drawn in code: `LOGO_PATHS` in `server/render.js`. After changing it, run `npm run gen:images` to rebuild
`public/favicon.svg`, the PNG app icons and the social-preview image from it. Other logo ideas are in `docs/logo/`.

## Testing

```bash
npm test
```

Unit and integration tests: matchmaking, moderation, sanitising, TURN credentials, geo, accounts (password hashing,
sessions, Google token checks, guidelines), real WebSocket clients (the browser's own client code) against the real
server, HTTP security headers, admin API.

```bash
npm run test:e2e
```

End-to-end: real Chromium browsers with fake cameras go through the whole journey on the real server — intro,
sign-up, guidelines, lobby, matching, peer-to-peer video, chat, link blocking, skipping, reporting & account bans,
sign out / sign in, text mode, RTL and the back button. Needs Playwright
(`npm i -D playwright && npx playwright install chromium`).
`npm run screenshots` regenerates `docs/screenshots/` (each fake camera shows a portrait from `assets/photos/`);
then `npm run gen:landing` rebuilds the landing-page images from those photos and screenshots.

```bash
npm run test:cloudflare
```

The Cloudflare version end to end: starts `wrangler dev` (Cloudflare's own runtime, locally) and runs real browsers
through guidelines, lobby, matching via the Durable Object, video, chat, bans that survive a reload, and text mode —
then, on a second run with email sign-up on: sign up, a wrong password, and signing back in.

## Project structure

```
server/             shared by both runtimes, except where noted
  index.js          Node entry point (config, start, graceful shutdown)
  app.js            Node: wires HTTP + WebSockets (ws) + chat
  web.js            Node: Express adapter for pages, API and static files
  file-stores.js    Node: accounts, bans and reports saved in DATA_DIR
  render-files.js   Node: reads translations and templates from disk
  realtime.js       Socket.IO-style server over plain WebSockets (/ws)
  chat-server.js    sessions, pairing, signalling & message relay, reports
  matchmaker.js     the matching queue (pure, unit-tested)
  moderation.js     reports, strikes, bans
  api.js            JSON API: sign-in, guidelines, stats, admin
  users.js          accounts (password-key hashes, guidelines acceptance)
  session.js        signed session cookies
  google.js         Google ID-token checks (Web Crypto)
  facebook.js       Facebook Login (server-side code flow)
  pages.js          page routes; render.js does the i18n templating
  headers.js ice.js geo.js sanitize.js rate-limit.js client-ip.js config.js
  views/            HTML templates (+ legal docs)
worker/             Cloudflare: index.js (pages, routing), lobby.js (Durable Object), sql-stores.js,
                    version.js (moves the Lobby onto each new deploy)
wrangler.jsonc      Cloudflare settings
public/
  js/               browser modules: main (screens), intro (word-cloud animation), account (sign-in &
                    guidelines), password (stretches passwords), lobby, camera, chat, peer (WebRTC), media, i18n…
  img/              landing-page photos and device mockups (built from assets/photos by gen:landing)
  css/app.css       the design system
  fonts/ icons/     self-hosted fonts, Lucide icon sprite, app icons
locales/            one JSON file per language
scripts/            e2e test, screenshots, asset generators
test/               node:test suites
assets/photos/      licensed portrait photos the landing images and screenshots are made from
docs/               design system, screenshots
```

## Credits

[ws](https://github.com/websockets/ws) & [Express](https://expressjs.com) (MIT) ·
[Lucide](https://lucide.dev) icons (ISC) ·
[Bricolage Grotesque](https://github.com/ateliertriay/bricolage) (OFL) ·
flag font from [country-flag-emoji-polyfill](https://github.com/talkjs/country-flag-emoji-polyfill) with
[Twemoji](https://github.com/twitter/twemoji) artwork (CC-BY 4.0). See [`public/fonts/LICENSES.md`](public/fonts/LICENSES.md).
Portrait photos from [Pexels](https://www.pexels.com) under the [Pexels License](https://www.pexels.com/license/)
(free for commercial use; the people shown are models, not users of the site) — sources in
[`assets/photos/photos.json`](assets/photos/photos.json). To use your own photos, see
[`assets/photos/README.md`](assets/photos/README.md).
