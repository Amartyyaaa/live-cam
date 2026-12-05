// HTTP side on Node (Express): security headers, pages, the JSON API, static
// files and the health check. The routes themselves live in pages.js and
// api.js, shared with the Cloudflare version.

import compression from 'compression';
import express from 'express';
import { MAX_BODY, parseBody } from './api.js';
import { securityHeaders } from './headers.js';
import { createPages } from './pages.js';

/**
 * @param {{ config: any, renderer: import('./render.js').Renderer, publicDir: string,
 *           api: ReturnType<typeof import('./api.js').createApi>, clientKeyOf: (req: any) => string,
 *           getStats: (full?: boolean) => any, logger?: Console }} deps
 */
export function createWebApp({ config, renderer, publicDir, api, clientKeyOf, getStats, logger = console }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(compression());
  app.use((req, res, next) => {
    for (const [name, value] of Object.entries(securityHeaders(config, { host: req.get('host'), secure: req.secure }))) {
      res.setHeader(name, value);
    }
    next();
  });

  const pages = createPages({ renderer });
  const originOf = (req) => config.publicUrl || `${req.protocol}://${req.get('host')}`;
  const queryOf = (req) => new URLSearchParams(req.originalUrl.split('?')[1] || '');
  const send = (res, { status, headers, body }) => {
    res.status(status);
    for (const [name, value] of Object.entries(headers || {})) res.setHeader(name, value);
    res.send(body);
  };

  app.get('/healthz', (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ ok: true, ...getStats(true) });
  });

  app.use('/api', express.text({ type: () => true, limit: MAX_BODY }), async (req, res, next) => {
    const parsed = parseBody(typeof req.body === 'string' ? req.body : '', req.get('content-type'));
    if (parsed.error) return res.status(parsed.error).json({ error: parsed.error === 413 ? 'too_large' : 'invalid_json' });
    const result = await api.handle({
      method: req.method,
      path: req.path,
      query: queryOf(req),
      headers: req.headers,
      body: parsed.body,
      isJson: parsed.isJson,
      secure: req.secure,
      host: req.get('host'),
      clientKey: clientKeyOf(req),
    });
    if (!result) return next();
    for (const [name, value] of Object.entries(result.headers || {})) res.append(name, value);
    if (result.body === undefined) res.status(result.status).end(); // a redirect
    else res.status(result.status).json(result.body);
  });

  app.use((req, res, next) => {
    const page = pages.handle({ method: req.method, path: req.path, query: queryOf(req), headers: req.headers, origin: originOf(req) });
    if (page) send(res, page);
    else next();
  });

  app.use(
    express.static(publicDir, {
      index: false,
      setHeaders(res, filePath) {
        // Pages link images and icons.svg as "?v=<content hash>" (see render.js), so those URLs never change
        // content and can be cached for a year. Anything requested without a version is re-checked every time.
        const versioned = /[?&]v=\w+/.test(res.req?.originalUrl ?? '');
        if (versioned || filePath.endsWith('.woff2')) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        else res.setHeader('Cache-Control', 'public, max-age=0, must-revalidate');
      },
    }),
  );

  app.use((req, res) => send(res, pages.notFound({ origin: originOf(req) })));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) logger.error(err);
    res.status(status).type('text/plain').send(status === 500 ? 'Internal Server Error' : 'Bad Request');
  });

  return app;
}
