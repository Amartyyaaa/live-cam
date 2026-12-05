// "Continue with Facebook" — Facebook Login's server-side code flow, with no
// Facebook script in the page. Works the same on Node and Cloudflare.
//
//   1. GET /api/auth/facebook           → 302 to Facebook's login dialog with a random `state`, which is also
//                                          kept in a short-lived cookie so only this browser can finish
//   2. GET /api/auth/facebook/callback  ← Facebook sends the browser back with ?code&state
//   3. The code is swapped for an access token (server to server, with the App Secret), and the token reads
//      the person's app-scoped ID and name. Nothing else is asked for (scope: public_profile).

import crypto from 'node:crypto';
import { AuthError } from './users.js';

const FACEBOOK_ID = /^\d{1,32}$/;

export class FacebookLogin {
  /** @param {{ appId?: string, appSecret?: string, version?: string, fetch?: typeof fetch }} opts */
  constructor({ appId = '', appSecret = '', version = 'v26.0', fetch: fetchImpl = globalThis.fetch?.bind(globalThis) } = {}) {
    this.appId = appId;
    this.appSecret = appSecret;
    this.version = version;
    this.fetch = fetchImpl;
  }

  get enabled() {
    return Boolean(this.appId && this.appSecret);
  }

  /** Where to send the browser to log in. `redirectUri` must be listed in the app's "Valid OAuth Redirect URIs". */
  dialogUrl({ redirectUri, state }) {
    const params = new URLSearchParams({
      client_id: this.appId,
      redirect_uri: redirectUri,
      state,
      response_type: 'code',
      scope: 'public_profile',
    });
    return `https://www.facebook.com/${this.version}/dialog/oauth?${params}`;
  }

  /** Swaps the code from the callback for the person's { id, name }. Throws if Facebook says no. */
  async profile({ code, redirectUri }) {
    if (!this.enabled) throw new AuthError('facebook_disabled');
    if (typeof code !== 'string' || !code || code.length > 4096) throw new AuthError('facebook');
    // The code exchange is a POST, which keeps the App Secret out of URLs (and so out of any logs on the way).
    const token = await this.#graph('oauth/access_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.appId, client_secret: this.appSecret, redirect_uri: redirectUri, code }).toString(),
    });
    if (typeof token.access_token !== 'string' || !token.access_token) throw new Error('no access token');
    // appsecret_proof proves the call comes from the app's server (required when "Require App Secret" is on).
    const proof = crypto.createHmac('sha256', this.appSecret).update(token.access_token).digest('hex');
    const query = new URLSearchParams({ fields: 'id,name', access_token: token.access_token, appsecret_proof: proof });
    const me = await this.#graph(`me?${query}`);
    if (typeof me.id !== 'string' || !FACEBOOK_ID.test(me.id)) throw new Error('no user id');
    return { id: me.id, name: typeof me.name === 'string' ? me.name : '' };
  }

  async #graph(path, init = {}) {
    const res = await this.fetch(`https://graph.facebook.com/${this.version}/${path}`, {
      ...init,
      headers: { Accept: 'application/json', ...init.headers },
      signal: AbortSignal.timeout(8000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body?.error) {
      const endpoint = path.split('?')[0];
      throw new Error(`Facebook /${endpoint} answered HTTP ${res.status}${body?.error?.message ? `: ${body.error.message}` : ''}`);
    }
    return body;
  }
}

/** The FacebookLogin for a config from loadConfig() (switched off unless both the App ID and Secret are set). */
export const facebookLogin = (config, opts = {}) =>
  new FacebookLogin({
    appId: config.auth.facebookAppId,
    appSecret: config.auth.facebookAppSecret,
    version: config.auth.facebookGraphVersion,
    ...opts,
  });
