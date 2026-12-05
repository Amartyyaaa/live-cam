// Page routes (HTML in 12 languages, legal pages, manifest, robots, sitemap),
// shared by the Node server (web.js) and the Cloudflare version.

import { DOCS } from './render.js';
import { readCookie } from './session.js';

/**
 * @typedef {{ status: number, headers: Record<string, string>, body: string }} PageResponse
 */

/** @param {{ renderer: import('./render.js').Renderer }} deps */
export function createPages({ renderer }) {
  const html = (body, status = 200, extra = {}) => ({
    status,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...extra },
    body,
  });
  const redirect = (status, location, extra = {}) => ({ status, headers: { Location: location, ...extra }, body: '' });
  const text = (body, type, extra = {}) => ({ status: 200, headers: { 'Content-Type': `${type}; charset=utf-8`, ...extra }, body });

  return {
    /**
     * @param {{ method: string, path: string, query: URLSearchParams, headers: Record<string, string | undefined>,
     *           origin: string }} req  origin = "https://example.com" (no trailing slash)
     * @returns {PageResponse | null}  null = not a page
     */
    handle({ method, path, query, headers, origin }) {
      if (method !== 'GET' && method !== 'HEAD') return null;
      const route = (path.length > 1 ? path.replace(/\/+$/, '') : path).toLowerCase();

      // "/" is English. Visitors whose browser (or saved choice) prefers another
      // supported language are sent to /<lang>; crawlers get English.
      if (route === '/') {
        const vary = { Vary: 'Accept-Language, Cookie' };
        const saved = readCookie(headers.cookie, 'lang');
        const lang = saved && renderer.has(saved) ? saved : renderer.negotiate(headers['accept-language']);
        const search = query?.toString(); // keep e.g. ?continue=video from a Facebook sign-in
        if (lang && lang !== 'en') return redirect(302, `/${lang}${search ? `?${search}` : ''}`, vary);
        return html(renderer.renderIndex({ lang: 'en', origin }), 200, vary);
      }
      if (route === '/en' || route === '/index.html') return redirect(301, '/');

      const name = route.slice(1);
      if (renderer.has(name)) return html(renderer.renderIndex({ lang: name, origin }));
      const doc = name.replace(/\.html$/, '');
      if (DOCS.includes(doc)) return html(renderer.renderDoc(doc, { origin }));

      if (route === '/manifest.webmanifest') {
        const lang = renderer.has(query.get('lang')) ? query.get('lang') : 'en';
        return text(renderer.manifest(lang), 'application/manifest+json', { 'Cache-Control': 'public, max-age=3600' });
      }
      if (route === '/robots.txt') {
        return text(`User-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${origin}/sitemap.xml\n`, 'text/plain');
      }
      if (route === '/sitemap.xml') return text(renderer.sitemap(origin), 'application/xml');
      return null;
    },

    /** @returns {PageResponse} */
    notFound({ origin }) {
      return html(renderer.renderNotFound({ origin }), 404);
    },
  };
}
