// Keeping the Lobby on the newest deploy.
//
// Each deploy (and each change to a variable or secret in the Cloudflare dashboard) is a new version of the Worker.
// The pages switch to it at once, but the single Lobby Durable Object has been seen to keep running the version
// before it until yet another deploy — so a new setting, such as a sign-in ID, reached the pages but not the
// sign-in API. To catch up, the Worker tells the Lobby which version it runs on every request it forwards. When that
// is newer than the Lobby's own, the Lobby answers "restarting" without handling the request, resets itself, and
// the Worker sends the request again, which starts a fresh Lobby on the newest version. It restarts at most once per
// version, so if a restart doesn't bring the new code, it carries on as before instead of restarting in a loop.
//
// No Cloudflare-only imports here, so the logic can be tested with plain Node (test/worker-version.test.js).

export const VERSION_HEADER = 'x-clock1t-version';
export const RESTARTING_HEADER = 'x-clock1t-restarting';

/** "<id> <timestamp>" for a version_metadata binding (wrangler.jsonc), or '' without one. */
export function versionTag(meta) {
  return typeof meta?.id === 'string' && meta.id && typeof meta.timestamp === 'string' && meta.timestamp
    ? `${meta.id} ${meta.timestamp}`
    : '';
}

/** True when `theirs` (the Worker's version tag) is a newer version than `mine` (the Lobby's). */
export function isBehind(mine, theirs) {
  if (typeof mine !== 'string' || typeof theirs !== 'string') return false;
  const [myId, myTime] = mine.split(' ');
  const [theirId, theirTime] = theirs.split(' ');
  if (!myId || !theirId || myId === theirId) return false;
  const mineAt = Date.parse(myTime);
  const theirsAt = Date.parse(theirTime);
  return Number.isFinite(mineAt) && Number.isFinite(theirsAt) && theirsAt > mineAt;
}

/** What the Lobby answers while it restarts. The Worker retries it; a browser only sees it if every retry failed. */
export function restartingResponse() {
  return new Response(JSON.stringify({ error: 'restarting' }), {
    status: 503,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Retry-After': '1', 'Cache-Control': 'no-store', [RESTARTING_HEADER]: '1' },
  });
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Forwards a request to the Lobby with this Worker's version, and sends it again (up to `attempts` times) while the
 * Lobby restarts onto that version. Request bodies are only kept for resending when they are small (`maxBody`);
 * anything else goes through once, as a stream.
 *
 * @param {{ lobby: () => { fetch(request: Request): Promise<Response> }, request: Request, headers: Headers,
 *           version: string, maxBody: number, attempts?: number, wait?: (ms: number) => Promise<void> }} opts
 */
export async function sendToLobby({ lobby, request, headers, version, maxBody, attempts = 5, wait = pause }) {
  headers.delete(VERSION_HEADER); // only this Worker says which version it runs, never the visitor
  headers.delete(RESTARTING_HEADER);
  if (version) headers.set(VERSION_HEADER, version);

  const bodyless = request.method === 'GET' || request.method === 'HEAD';
  const length = Number(request.headers.get('content-length'));
  const replayable = bodyless || (request.headers.has('content-length') && Number.isInteger(length) && length >= 0 && length <= maxBody);
  if (!replayable) return lobby().fetch(new Request(request, { headers }));

  const body = bodyless ? null : await request.arrayBuffer();
  const copy = () => (bodyless ? new Request(request, { headers }) : new Request(request.url, { method: request.method, headers, body, redirect: 'manual' }));
  for (let attempt = 1; ; attempt += 1) {
    const last = attempt >= attempts;
    let response;
    try {
      response = await lobby().fetch(copy());
    } catch (error) {
      // The Lobby was reset while answering. Only requests that change nothing are safe to send again.
      if (!bodyless || last) throw error;
      await wait(150 * attempt);
      continue;
    }
    if (last || response.headers.get(RESTARTING_HEADER) !== '1') return response;
    await wait(150 * attempt);
  }
}
