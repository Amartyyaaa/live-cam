// Security headers for every response, shared by the Node server and the
// Cloudflare version.

/**
 * @param {any} config
 * @param {{ host?: string, secure?: boolean }} req  host = the Host header
 * @returns {Record<string, string>}
 */
export function securityHeaders(config, { host = '', secure = false } = {}) {
  // "Sign in with Google" loads Google's script and iframe — only allowed when configured.
  const google = Boolean(config.auth.googleClientId);
  const gsi = 'https://accounts.google.com/gsi/';
  // Same-origin websocket URL, spelled out for browsers that don't map 'self' to ws(s).
  const cleanHost = String(host || '').replace(/[^\w.:[\]-]/g, '');
  const ws = cleanHost ? ` ${secure ? 'wss' : 'ws'}://${cleanHost}` : '';
  const headers = {
    'Content-Security-Policy': [
      "default-src 'self'",
      `script-src 'self'${google ? ` ${gsi}client` : ''}`,
      // Google's button script sets inline styles on its container; without them it renders broken.
      `style-src 'self'${google ? ` 'unsafe-inline' ${gsi}style` : ''}`,
      `img-src 'self' data: blob:${google ? ' https://*.googleusercontent.com' : ''}`,
      "media-src 'self' blob: mediastream:",
      "font-src 'self'",
      `connect-src 'self'${ws}${google ? ` ${gsi}` : ''}`,
      `frame-src ${google ? gsi : "'none'"}`,
      "manifest-src 'self'",
      "worker-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "object-src 'none'",
    ].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    // "-allow-popups" keeps the Google sign-in popup working.
    'Cross-Origin-Opener-Policy': 'same-origin-allow-popups',
    'Permissions-Policy':
      'camera=(self), microphone=(self), display-capture=(), geolocation=(), payment=(), usb=(), browsing-topics=()',
  };
  if (secure) headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  return headers;
}
