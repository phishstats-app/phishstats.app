'use strict';
// The title and link-preview tags of a show's page and a song's
// (lib/web/preview.js), read the way a scraper reads them: from the served
// HTML, with no script run.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createWebServer } = require('../web');
const { withPreview, songPreview } = require('../lib/web/preview');
const { webFixtureHandle } = require('./helpers/fixtures');
const { listen } = require('./helpers/listen');

const ROOT = path.join(__dirname, '..');
async function withServer(body, wrap = (db) => db) {
  const handle = webFixtureHandle();
  const server = createWebServer({ db: wrap(handle), rootDir: ROOT });
  await listen(server);
  try { await body(`http://127.0.0.1:${server.address().port}`); } finally {
    await new Promise((resolve) => server.close(resolve));
    handle.close();
  }
}
function tags(html) {
  const meta = (kind, name) => [...html.matchAll(new RegExp(`<meta ${kind}="${name}" content="([^"]*)">`, 'g'))].map((m) => m[1]);
  return { title: /<title>([^<]*)<\/title>/.exec(html)[1], description: meta('name', 'description'), ogDescription: meta('property', 'og:description'),
    ogTitle: meta('property', 'og:title'), ogUrl: meta('property', 'og:url'), image: meta('property', 'og:image') };
}

test('a show page names its show, date and place', async () => {
  await withServer(async (base) => {
    const [show] = await (await fetch(base + '/api/show/core?d=2026-07-22')).json();
    const t = tags(await (await fetch(base + '/show/2026-07-22')).text());
    assert.equal(t.title, `7/22/26 ${show.venue} · Phish Stats App`);
    assert.deepEqual(t.ogTitle, [`Phish, July 22, 2026: ${show.venue}`]);
    assert.deepEqual(t.ogUrl, ['https://phishstats.app/show/2026-07-22']);
    assert.match(t.description[0], /on Wednesday, July 22, 2026\. Setlist/);
    assert.deepEqual(t.description, t.ogDescription);
    assert.equal(t.image.length, 1);
  });
});

test('a song page names its song however the name was typed, and points at one address', async () => {
  await withServer(async (base) => {
    for (const q of ['Purple+Rain', 'purple%20rain', 'purplerain']) {
      const t = tags(await (await fetch(base + '/song?song=' + q)).text());
      assert.equal(t.title, 'Purple Rain · Phish Stats App', q);
      assert.deepEqual(t.ogUrl, ['https://phishstats.app/song?song=Purple%20Rain'], q);
      assert.match(t.description[0], /^Purple Rain \(Prince\)\. Played 4 times by Phish, 500 shows since the last one\./, q);
    }
  });
});

test('the home page, an unknown song and a day without a show keep the general tags, and nothing typed is echoed', async () => {
  await withServer(async (base) => {
    const home = await (await fetch(base + '/song')).text();
    assert.deepEqual(tags(home).ogTitle, []);
    const odd = await fetch(base + '/song?song=' + encodeURIComponent('"><script>alert(1)</script>'));
    assert.equal(odd.status, 200);
    assert.equal(await odd.text(), home);
    const none = await fetch(base + '/show/2026-01-05');
    assert.equal(none.status, 200);
    assert.equal(tags(await none.text()).title, 'Show · Phish Stats App');
  });
});

test('each has its own ETag, a match is a 304, and the policy still fits the inline script', async () => {
  await withServer(async (base) => {
    const a = await fetch(base + '/song?song=Glide'), b = await fetch(base + '/song?song=Harry+Hood'), home = await fetch(base + '/song');
    assert.equal(new Set([a, b, home].map((r) => r.headers.get('etag'))).size, 3);
    assert.equal(a.headers.get('content-security-policy'), home.headers.get('content-security-policy'));
    assert.equal(a.headers.get('cache-control'), 'no-cache');
    const script = (html) => /<script>([\s\S]*?)<\/script>/.exec(html)[1];
    assert.equal(script(await a.text()), script(await home.text()));
    const again = await fetch(base + '/song?song=Glide', { headers: { 'If-None-Match': a.headers.get('etag') } });
    assert.equal(again.status, 304);
    assert.equal((await fetch(base + '/song?song=Glide', { headers: { 'If-None-Match': b.headers.get('etag') } })).status, 200);
  });
});

test('a lookup that throws costs the preview, not the page', async (t) => {
  t.mock.method(console, 'error', () => {});
  const broken = (db) => ({ ...db, run: () => { throw new Error('locked'); } });
  await withServer(async (base) => {
    for (const p of ['/show/2026-07-22', '/song?song=Glide']) assert.equal((await fetch(base + p)).status, 200, p);
  }, broken);
});

test('names are escaped, and a "$" in one is only a "$"', () => {
  const html = '<head><title>x</title>\n<meta name="description" content="d">\n<meta property="og:site_name" content="s">\n<meta property="og:description" content="d"></head><body><title>y</title>';
  const out = withPreview(html, { title: 'A & <B> $& "C"', heading: '$1 "h"', description: '$\' "q"', path: '/song?song=A%20%26' });
  assert.ok(out.includes('<title>A &amp; &lt;B&gt; $&amp; &quot;C&quot; · Phish Stats App</title>'));
  assert.match(out, /og:title" content="\$1 &quot;h&quot;"/);
  assert.equal(out.split('content="$\' &quot;q&quot;"').length, 3, 'both descriptions');
  assert.ok(out.endsWith('<body><title>y</title>'), 'the body is untouched');
});

test('wording for a song never played, played once, and played at the latest show', () => {
  const rows = [{ song: 'A', artist: 'Phish', times_played: 0, gap: 0 }, { song: 'B', artist: 'Phish', times_played: 1, gap: 1 }, { song: 'C', artist: 'Phish', times_played: 1200, gap: 0 }];
  const db = { run: () => rows, years: () => new Set() };
  assert.match(songPreview(db, 'a').description, /Not yet played by Phish/);
  assert.match(songPreview(db, 'b').description, /Played 1 time by Phish, 1 show since the last one/);
  assert.match(songPreview(db, 'c').description, /Played 1,200 times by Phish, most recently at the latest show/);
});
