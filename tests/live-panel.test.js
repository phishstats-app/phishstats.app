'use strict';
// Parts of the song page's inline script (templates/pages/song.html), lifted
// out and run: which host the live feed comes from, and what counts as "this
// run" at tonight's venue.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '..', 'templates', 'pages', 'song.html'), 'utf8').replace(/\r\n/g, '\n');
// A two-space-indented function of the page script, by name.
function fn(name) {
  const start = html.indexOf(`\n  function ${name}(`);
  const end = html.indexOf('\n  }\n', start);
  assert.ok(start > 0 && end > start, `${name} is in song.html`);
  return html.slice(start, end + 5);
}
const line = (start) => { const at = html.indexOf(start); assert.ok(at > 0, start); return html.slice(at, html.indexOf('\n', at) + 1); };

function feedWith(answer) {
  const asked = [];
  const fetchStub = (url, opts) => { const host = new URL(url).host; asked.push(host); return answer(host, opts); };
  const code = line('  var BSKY_HOSTS') + line('  var BSKY_FEED') + line('  function feedUrl(') + fn('fetchFeed') + '\nreturn fetchFeed;';
  const quick = (f) => setTimeout(f, 20); // the page waits 8 s
  return { asked, fetchFeed: new Function('fetch', 'setTimeout', code)(fetchStub, quick) };
}
const ok = { ok: true, json: async () => ({ feed: [1] }) };
const hang = (opts) => new Promise((_, no) => opts.signal.addEventListener('abort', () => no(new Error('aborted'))));

test('the feed comes from the public host while it answers', async () => {
  const f = feedWith(async () => ok);
  assert.deepEqual(await f.fetchFeed(0), { feed: [1] });
  assert.deepEqual(f.asked, ['public.api.bsky.app']);
});

test('a host that hangs, errors or answers 429 falls back to api.bsky.app', async () => {
  for (const bad of [(o) => hang(o), async () => { throw new Error('network'); }, async () => ({ ok: false, status: 429 })]) {
    const f = feedWith((host, opts) => (host === 'public.api.bsky.app' ? bad(opts) : Promise.resolve(ok)));
    assert.deepEqual(await f.fetchFeed(0), { feed: [1] });
    assert.deepEqual(f.asked, ['public.api.bsky.app', 'api.bsky.app']);
  }
});

test('with both hosts down it fails once, for the panel to keep its last answer', async () => {
  const f = feedWith((host, opts) => hang(opts));
  await assert.rejects(f.fetchFeed(0));
  assert.equal(f.asked.length, 2);
});

test('every host the page asks for the feed is allowed by the content security policy', () => {
  const csp = fs.readFileSync(path.join(__dirname, '..', 'lib', 'web', 'csp.js'), 'utf8');
  for (const [host] of line('  var BSKY_HOSTS').matchAll(/https:\/\/[a-z.]+/g)) assert.ok(csp.includes(`'${host}'`), host);
});

const MSG = { venueid: 157, city: 'New York', state: 'NY', shows: 100 };
const RADIO = { venueid: 9, city: 'New York', state: 'NY', shows: 2, last_show: '2000-05-22' };
const play = (showdate, venueid = 157) => ({ showdate, venueid, showyear: Number(showdate.slice(0, 4)) });
// Dates in "this run" for a song at a venue; null when the page shows no run count.
function run({ live, venue, venues, latest, plays, posts, count }) {
  const code = 'var showsSinceDebut = 100;' + fn('tonightFor') + fn('tonightVenue') + fn('venueStats') + 'return venueStats;';
  const yearOf = (d) => Number(String(d).slice(0, 4));
  const stats = new Function('live', 'venues', 'yearOf', 'bskyKey', code)({ entries: live ? (posts || ['Free']).map((song) => ({ song, showdate: live, location: 'New York, NY' })) : [] }, venues || [venue], yearOf, (x) => String(x).toLowerCase());
  const all = stats({ song: 'Tweezer', times_played: 50, latest_show: latest }, plays, venue), r = all.thisRun;
  if (count) return all.runPlays;
  return r && r.map((h) => h.showdate);
}

test('July at the Garden is not this run in December', () => {
  const venue = { ...MSG, last_show: '2026-07-29', shows_this_year: 7 };
  assert.deepEqual(run({ live: '2026-12-30', venue, latest: '2026-10-12', plays: [play('2026-07-29')] }), []);
});

test('a New Year\'s run keeps its December nights in January', () => {
  const venue = { ...MSG, last_show: '2027-01-01', shows_this_year: 1 };
  assert.deepEqual(run({ live: '2027-01-02', venue, latest: '2027-01-01', plays: [play('2026-12-30'), play('2026-07-29')] }), ['2026-12-30']);
  assert.deepEqual(run({ live: null, venue, latest: '2027-01-01', plays: [play('2026-12-30')] }), ['2026-12-30'], 'between shows too');
});

test('another venue in the same city is not tonight\'s', () => {
  const msg = { ...MSG, last_show: '2026-07-29' };
  assert.equal(run({ live: '2026-12-30', venue: RADIO, venues: [RADIO, msg], latest: '2026-10-12', plays: [play('2000-05-22', 9)] }), null);
});

test('the run count includes tonight, once', () => {
  const venue = { ...MSG, last_show: '2026-12-30' };
  const night = { live: '2026-12-31', venue, count: true };
  assert.equal(run({ ...night, latest: '2026-12-30', plays: [], posts: ['Free', 'Tweezer'] }), 1, 'played tonight only');
  assert.equal(run({ ...night, latest: '2026-12-30', plays: [], posts: ['Free'] }), 0, 'not played');
  assert.equal(run({ ...night, latest: '2026-12-31', plays: [play('2026-12-31')], posts: ['Tweezer'] }), 1, 'and not twice once the show is on file');
});

test('a slow feed answer does not undo a newer one', async () => {
  const waiting = [], live = {};
  const code = 'var feedPosts = {}, socketPosts = {};' + line('  var feedAsked') + fn('loadLive') + 'return { loadLive: loadLive, posts: function () { return Object.keys(feedPosts); } };';
  const page = new Function('live', 'fetchFeed', 'postTime', 'applyPosts', 'afterLive', code)(live, () => new Promise((ok) => waiting.push(ok)), (a) => a, () => {}, () => {});
  const answer = (...uris) => ({ feed: uris.map((uri) => ({ post: { uri, record: { text: uri, createdAt: '2027-01-01T01:00:00Z' } } })) });
  page.loadLive(); page.loadLive();
  waiting[1](answer('B', 'A')); await new Promise((r) => setImmediate(r));
  waiting[0](answer('A')); await new Promise((r) => setImmediate(r));
  assert.deepEqual(page.posts(), ['B', 'A']);
});
