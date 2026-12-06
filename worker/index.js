// Clock1t on Cloudflare Workers (free plan): static files come straight from
// public/ (Workers Static Assets); this Worker renders the pages in every
// language and hands /ws, /api and /healthz to the Lobby Durable Object.
//
// Deploy: see "Free hosting on Cloudflare" in README.md. Configuration: wrangler.jsonc.

import { MAX_BODY } from '../server/api.js';
import { loadConfig } from '../server/config.js';
import { securityHeaders } from '../server/headers.js';
import { createPages } from '../server/pages.js';
import { Renderer } from '../server/render.js';
import sources from './generated.js';
import { sendToLobby, versionTag } from './version.js';

export { Lobby } from './lobby.js';

// Only the countries Cloudflare reports are trusted, never ones a visitor sends.
const GEO_HEADERS = ['cf-ipcountry', 'x-vercel-ip-country', 'cloudfront-viewer-country', 'x-appengine-country', 'fastly-geo-country-code', 'x-country-code'];

let site; // built once per Worker instance
function setup(env) {
  if (!site) {
    const config = loadConfig(env);
    site = { config, pages: createPages({ renderer: new Renderer({ config, source: () => sources }) }) };
  }
  return site;
}

function withSecurityHeaders(response, config, url) {
  const out = new Response(response.body, response);
  for (const [name, value] of Object.entries(securityHeaders(config, { host: url.host, secure: url.protocol === 'https:' }))) {
    if (!out.headers.has(name)) out.headers.set(name, value);
  }
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { config, pages } = setup(env);

    if (url.pathname === '/ws' || url.pathname === '/healthz' || url.pathname.startsWith('/api/')) {
      const headers = new Headers(request.headers);
      for (const name of GEO_HEADERS) headers.delete(name);
      if (request.cf?.country) headers.set('cf-ipcountry', String(request.cf.country));
      const response = await sendToLobby({
        lobby: () => env.LOBBY.get(env.LOBBY.idFromName('main')),
        request,
        headers,
        version: versionTag(env.CF_VERSION_METADATA),
        maxBody: MAX_BODY,
      });
      return response.status === 101 ? response : withSecurityHeaders(response, config, url);
    }

    const origin = config.publicUrl || url.origin;
    const page =
      pages.handle({ method: request.method, path: url.pathname, query: url.searchParams, headers: Object.fromEntries(request.headers), origin }) ??
      pages.notFound({ origin });
    const body = request.method === 'HEAD' || page.status === 301 || page.status === 302 ? null : page.body;
    return withSecurityHeaders(new Response(body, { status: page.status, headers: page.headers }), config, url);
  },
};
