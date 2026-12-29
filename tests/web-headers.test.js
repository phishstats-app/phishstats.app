'use strict';
// The security headers web.js sends itself. Caddy repeats most of them at the
// edge, but the Content-Security-Policy cannot live there: every page has one
// inline <script>, and its hash is only known to the process that read the
// template. Sending the rest from here too means the LAN instance and a
// direct hit on the port behave like production, and the tests can see them.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const crypto = require('node:crypto');
const { createWebServer } = require('../web');
const { webFixtureHandle } = require('./helpers/fixtures');
const { listen } = require('./helpers/listen');

const ROOT = path.join(__dirname, '..');

async function withServer(body) {
  const db = webFixtureHandle();
  const server = createWebServer({ db, rootDir: ROOT });
  await listen(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    await body(base);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  }
}

const get = (base, p) => fetch(base + p, { redirect: 'manual' });

// The directive's sources, as a Set, so the assertions read as membership.
function directive(csp, name) {
  const found = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith(name + ' ') || s === name);
  assert.ok(found, `${name} is present in: ${csp}`);
  return new Set(found.slice(name.length).trim().split(/\s+/).filter(Boolean));
}

const sha256 = (text) => "'sha256-" + crypto.createHash('sha256').update(text, 'utf8').digest('base64') + "'";

const PAGES = ['/song', '/show/2026-07-22', '/venue/1', '/city/other-city-os', '/tour/1',
  '/year/2026', '/era/3.0', '/eras', '/about'];

// Data revalidates like the pages: the browser asks every time and usually
// hears 304. It used to be max-age=3600, so a page loaded before the night's
// LivePhish release kept the empty answer for an hour after it (2026-10-03).
test('data is revalidated on every request: no-cache, a strong ETag, and 304 when unchanged', async () => {
  await withServer(async (base) => {
    const first = await get(base, '/api/landing/latest');
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('cache-control'), 'private, no-cache');
    const tag = first.headers.get('etag');
    assert.match(tag, /^"[0-9a-f]{40}"$/);
    const again = await fetch(base + '/api/landing/latest', { headers: { 'If-None-Match': tag } });
    assert.equal(again.status, 304);
    assert.equal(again.headers.get('etag'), tag);
    assert.equal(await again.text(), '');
    const other = await get(base, '/api/landing/history?md=07-22');
    assert.notEqual(other.headers.get('etag'), tag, 'the tag is over the body');
    const bad = await get(base, '/api/landing/history?md=7-22');
    assert.equal(bad.status, 400);
    assert.equal(bad.headers.get('cache-control'), 'no-store', 'an error is never held');
    assert.equal(bad.headers.get('etag'), null);
  });
});

test('every page carries a CSP whose script-src is self plus the hash of its own inline script', async () => {
  await withServer(async (base) => {
    for (const p of PAGES) {
      const res = await get(base, p);
      assert.equal(res.status, 200, p);
      const csp = res.headers.get('content-security-policy');
      assert.ok(csp, `${p} has a Content-Security-Policy`);
      const body = await res.text();

      // The hashes the page needs: one per bare <script> block, computed from
      // the served bytes, which is what the browser will hash.
      const inline = [...body.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => sha256(m[1]));
      const scriptSrc = directive(csp, 'script-src');
      assert.deepEqual(scriptSrc, new Set(["'self'", ...inline]), `${p} script-src`);
      assert.ok(!scriptSrc.has("'unsafe-inline'"), `${p} allows no unhashed inline script`);
      assert.ok(!scriptSrc.has("'unsafe-eval'"), `${p} allows no eval`);
    }
  });
});

test('the page CSP names only the outside hosts the browser talks to, and closes the rest', async () => {
  await withServer(async (base) => {
    const res = await get(base, '/song');
    const csp = res.headers.get('content-security-policy');
    assert.deepEqual(directive(csp, 'default-src'), new Set(["'self'"]));
    assert.deepEqual(directive(csp, 'connect-src'), new Set(["'self'",
      'https://public.api.bsky.app', 'https://api.bsky.app', 'wss://jetstream2.us-east.bsky.network',
      'https://api.open-meteo.com', 'https://geocoding-api.open-meteo.com']));
    assert.deepEqual(directive(csp, 'object-src'), new Set(["'none'"]));
    assert.deepEqual(directive(csp, 'base-uri'), new Set(["'none'"]));
    assert.deepEqual(directive(csp, 'frame-ancestors'), new Set(["'none'"]));
    assert.deepEqual(directive(csp, 'form-action'), new Set(["'self'"]));
  });
});

test('pages, data, assets and 404s all say nosniff; pages also deny framing and limit the referrer', async () => {
  await withServer(async (base) => {
    for (const p of ['/song', '/api/landing/latest', '/assets/app.css', '/nope', '/api/nope']) {
      const res = await get(base, p);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', p);
    }
    const page = await get(base, '/song');
    assert.equal(page.headers.get('x-frame-options'), 'DENY');
    assert.equal(page.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    // Data responses are not documents: no CSP, nothing to frame.
    const data = await get(base, '/api/landing/latest');
    assert.equal(data.headers.get('content-security-policy'), null);
  });
});

test('other sites cannot embed the answers or hold a window on a page, except the preview image', async () => {
  const { PREVIEW_IMAGE } = require('../lib/web/csp');
  await withServer(async (base) => {
    for (const p of ['/song', '/', '/api/landing/latest', '/assets/app.css', '/robots.txt', '/nope', '/api/nope']) {
      const res = await get(base, p);
      assert.equal(res.headers.get('cross-origin-resource-policy'), 'same-origin', p);
      assert.equal(res.headers.get('x-permitted-cross-domain-policies'), 'none', p);
    }
    for (const p of PAGES) assert.equal((await get(base, p)).headers.get('cross-origin-opener-policy'), 'same-origin', p);
    assert.equal((await get(base, '/api/landing/latest')).headers.get('cross-origin-opener-policy'), null, 'documents only');

    const html = await (await get(base, '/song')).text();
    assert.ok(html.includes('content="https://phishstats.app' + PREVIEW_IMAGE + '"'), 'the exception is the image the preview tags name');
    const image = await get(base, PREVIEW_IMAGE);
    assert.equal(image.headers.get('cross-origin-resource-policy'), 'cross-origin');
    const again = await fetch(base + PREVIEW_IMAGE, { headers: { 'If-None-Match': image.headers.get('etag') } });
    assert.equal(again.status, 304);
    assert.equal(again.headers.get('cross-origin-resource-policy'), 'cross-origin', 'a 304 must not take it back');
  });
});

test('every WebSocket a page or asset opens is named in the CSP, with no wildcard host', () => {
  // The CSP used to allow wss://*.bsky.network. It now names the one Jetstream
  // instance in use, so a page pointed at another instance without the CSP
  // being told would be blocked in the browser and pass every other test.
  const fs = require('node:fs');
  const { CONNECT_HOSTS } = require('../lib/web/csp');
  for (const host of CONNECT_HOSTS) assert.ok(!host.includes('*'), `${host} is a wildcard`);
  const dirs = [path.join(ROOT, 'templates', 'pages'), path.join(ROOT, 'assets')];
  const opened = new Set();
  for (const dir of dirs) {
    for (const name of fs.readdirSync(dir)) {
      if (!/\.(html|js)$/.test(name)) continue;
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      for (const m of text.matchAll(/wss:\/\/[A-Za-z0-9.-]+/g)) opened.add(m[0]);
    }
  }
  assert.ok(opened.size > 0, 'the live panel opens a WebSocket');
  for (const origin of opened) assert.ok(CONNECT_HOSTS.includes(origin), `${origin} is opened but not in connect-src`);
});
