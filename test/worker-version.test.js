// The Worker ↔ Lobby version handshake that moves the Lobby onto the newest deploy (worker/version.js).

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { RESTARTING_HEADER, VERSION_HEADER, isBehind, restartingResponse, sendToLobby, versionTag } from '../worker/version.js';

const OLD = 'aaaa1111 2026-12-06T16:49:33.087Z';
const NEW = 'bbbb2222 2026-12-06T16:55:15.897Z';
const ok = () => new Response('{"ok":true}', { status: 200 });

/** A stand-in for the Lobby's stub: answers with the given responses in turn and records what it was sent. */
function fakeLobby(...answers) {
  const seen = [];
  return {
    seen,
    lobby: () => ({
      async fetch(request) {
        seen.push({ method: request.method, url: request.url, version: request.headers.get(VERSION_HEADER), body: await request.text() });
        const next = answers.shift() ?? ok;
        return next();
      },
    }),
  };
}

const noWait = async () => {};

describe('Lobby version handshake', () => {
  test('version tags come from the version_metadata binding', () => {
    assert.equal(versionTag(undefined), '');
    assert.equal(versionTag({ id: '', timestamp: 'x' }), '');
    assert.equal(versionTag({ id: 'abc', timestamp: '2026-12-06T16:49:33.087Z' }), 'abc 2026-12-06T16:49:33.087Z');
  });

  test('only a newer version counts as being behind', () => {
    assert.equal(isBehind(OLD, NEW), true);
    assert.equal(isBehind(NEW, OLD), false, 'an older Worker (mid-deploy) never restarts a newer Lobby');
    assert.equal(isBehind(NEW, NEW), false);
    assert.equal(isBehind('', NEW), false, 'no binding: no restarts');
    assert.equal(isBehind(OLD, null), false);
    assert.equal(isBehind(OLD, 'cccc3333 not-a-date'), false);
  });

  test('a GET is sent again until the restarted Lobby answers it', async () => {
    const fake = fakeLobby(restartingResponse, restartingResponse, ok);
    const headers = new Headers({ [VERSION_HEADER]: 'spoofed 2099-01-01T00:00:00Z' });
    const res = await sendToLobby({ lobby: fake.lobby, request: new Request('https://x.test/api/me'), headers, version: NEW, maxBody: 4096, wait: noWait });
    assert.equal(res.status, 200);
    assert.equal(fake.seen.length, 3);
    assert.ok(fake.seen.every((r) => r.version === NEW), "the Worker's own version, never a visitor's");
  });

  test('a small POST is sent again with the same body', async () => {
    const fake = fakeLobby(restartingResponse, ok);
    const body = '{"credential":"abc"}';
    const request = new Request('https://x.test/api/auth/google', { method: 'POST', body, headers: { 'content-length': String(body.length) } });
    const res = await sendToLobby({ lobby: fake.lobby, request, headers: new Headers(request.headers), version: NEW, maxBody: 4096, wait: noWait });
    assert.equal(res.status, 200);
    assert.deepEqual(fake.seen.map((r) => [r.method, r.body]), [['POST', body], ['POST', body]]);
  });

  test('large or unsized bodies go through once, as before', async () => {
    const big = 'x'.repeat(5000);
    const sized = new Request('https://x.test/api/report', { method: 'POST', body: big, headers: { 'content-length': String(big.length) } });
    const fakeBig = fakeLobby(restartingResponse);
    const res = await sendToLobby({ lobby: fakeBig.lobby, request: sized, headers: new Headers(sized.headers), version: NEW, maxBody: 4096, wait: noWait });
    assert.equal(res.headers.get(RESTARTING_HEADER), '1');
    assert.equal(fakeBig.seen.length, 1);

    const stream = new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode('{}')), c.close()) });
    const unsized = new Request('https://x.test/api/report', { method: 'POST', body: stream, duplex: 'half' });
    const fakeStream = fakeLobby(restartingResponse);
    await sendToLobby({ lobby: fakeStream.lobby, request: unsized, headers: new Headers(), version: NEW, maxBody: 4096, wait: noWait });
    assert.equal(fakeStream.seen.length, 1);
  });

  test('a reset mid-request is retried for GETs only', async () => {
    const reset = () => {
      throw new Error('Durable Object reset');
    };
    const fakeGet = fakeLobby(reset, ok);
    const res = await sendToLobby({ lobby: fakeGet.lobby, request: new Request('https://x.test/ws'), headers: new Headers(), version: NEW, maxBody: 4096, wait: noWait });
    assert.equal(res.status, 200);

    const request = new Request('https://x.test/api/me/delete', { method: 'POST', body: '{}', headers: { 'content-length': '2' } });
    const fakePost = fakeLobby(reset, ok);
    await assert.rejects(sendToLobby({ lobby: fakePost.lobby, request, headers: new Headers(), version: NEW, maxBody: 4096, wait: noWait }), /reset/);
    assert.equal(fakePost.seen.length, 1, 'never sent twice: it may already have been carried out');
  });

  test('gives up after a few tries and passes the last answer on', async () => {
    const fake = fakeLobby(...Array(9).fill(restartingResponse));
    const res = await sendToLobby({ lobby: fake.lobby, request: new Request('https://x.test/api/me'), headers: new Headers(), version: NEW, maxBody: 4096, attempts: 3, wait: noWait });
    assert.equal(res.status, 503);
    assert.equal(fake.seen.length, 3);
  });
});
