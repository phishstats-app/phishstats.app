'use strict';
// The landing page over a run that crosses New Year (MSG, 2026-12-30 to
// 2027-01-02), run from assets/landing.js itself with a fixed clock and canned
// API answers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { seasonStats } = require('../assets/season-stats');

const ASSETS = path.join(__dirname, '..', 'assets');
const MSG = { venueid: 157, venue: 'Madison Square Garden', city: 'New York', state: 'NY', country: 'USA', tourname: '2026/2027 NYE Run' };
const RUN = ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'];
const stat = (showdate, extra) => ({ showdate, ...MSG, songs: 20, timed: 0, total_ms: 0, jams15: null, jams20: null, segues: 2, longest_ms: null, longest_song: null, bustout_names: null, debut_names: null, ...extra });
const JULY = ['2026-07-28', '2026-07-29'].map((d) => stat(d, { tourname: '2026 Summer Tour' }));

// Two sections share one answer, so neither may change it.
const deepFreeze = (rows) => { rows.forEach((r) => Object.freeze(r)); return Object.freeze(rows); };

// Renders the landing page as of `now` with the shows in `stored` on file.
async function landingAt(now, stored, renders = 1) {
  const fixed = Date.parse(now), calls = [], parts = {};
  class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(fixed); } static now() { return fixed; } }
  const shows = [...JULY, ...stored.map((d) => stat(d))];
  const latest = shows[shows.length - 1];
  const day = (d, k) => new Date(Date.parse(d) + k * 86400000).toISOString().slice(0, 10);
  const answers = {
    'season/year': () => [{ latest: latest.showdate, remaining: RUN.filter((d) => d > latest.showdate && d.slice(0, 4) === latest.showdate.slice(0, 4)).length }],
    'season/shows': ({ y }) => shows.filter((s) => s.showdate >= y),
    'landing/scheduled': ({ d }) => RUN.filter((r) => r >= day(d, -1) && r <= day(d, 1)).map((showdate) => ({ showdate, ...MSG })),
    'landing/latest': () => [latest],
    'landing/status': () => [{ last_date: latest.showdate, tourname: latest.tourname, next_date: null, tour_played: stored.length, tour_left: 0, last_venueid: latest.venueid, last_venue: latest.venue, last_city: latest.city, last_state: latest.state }],
  };
  const api = (name, args = {}) => { calls.push([name, args]); return Promise.resolve(deepFreeze((answers[name] || (() => []))(args))); };
  const text = (x) => String(x);
  const Phish = {
    api, esc: text, n: text, fmtDate: text, mmss: text, seasonStats, ordinal: text, longDate: text,
    showPage: (d) => '/show/' + d, songPage: text, songKey: text, venuePage: text, loadTours: async () => null, loadCatalog: async () => ({ songs: [] }), tourLink: (_, name) => name,
  };
  const context = vm.createContext({ Date: FakeDate, Intl, URLSearchParams, console, location: { search: '' }, document: { getElementById: () => null }, localStorage: { getItem: () => null }, fetch: () => Promise.reject(new Error('offline')) });
  context.window = context;
  context.Phish = Phish;
  vm.runInContext(fs.readFileSync(path.join(ASSETS, 'timezones.js'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(path.join(ASSETS, 'landing.js'), 'utf8'), context);
  const part = (sel) => (parts[sel] = parts[sel] || { innerHTML: '', querySelector: () => null, querySelectorAll: () => [], addEventListener() {} });
  for (let k = 0; k < renders; k++) {
    Phish.renderLanding({ innerHTML: '', querySelector: part });
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  }
  return { calls, season: parts['#landingSeason'].innerHTML, now: parts['#landingNow'].innerHTML };
}
const forecastFor = (r) => (r.calls.find(([name]) => name === 'landing/venue-info') || [null, {}])[1].d;

test('at 12:30 AM on Jan 1, with set 3 under way, tonight is still Dec 31', async () => {
  const r = await landingAt('2027-01-01T05:30:00Z', ['2026-12-30']);
  assert.equal(forecastFor(r), '2026-12-31');
  assert.deepEqual(r.calls.filter(([n]) => n === 'landing/status').map(([, a]) => a.d), ['2026-12-31'], 'the strip is about the same show');
});

test('the show day turns at 4 AM on the venue clock', async () => {
  assert.equal(forecastFor(await landingAt('2027-01-01T08:59:00Z', ['2026-12-30'])), '2026-12-31', '3:59 AM');
  assert.equal(forecastFor(await landingAt('2027-01-01T09:01:00Z', ['2026-12-30'])), '2027-01-01', '4:01 AM');
  assert.equal(forecastFor(await landingAt('2026-12-30T17:00:00Z', [])), '2026-12-30', 'noon on the first day');
  assert.equal(forecastFor(await landingAt('2026-12-29T17:00:00Z', [])), undefined, 'no show the day before');
});

test('after the run, the tour strip counts its December nights too', async () => {
  const r = await landingAt('2027-01-04T17:00:00Z', RUN);
  const asked = r.calls.filter(([name]) => name === 'season/shows').map(([, a]) => a.y);
  assert.deepEqual(asked, ['2026-01-01'], 'one request for the season cards and the strip');
  assert.match(r.now, /class="now-strip tour"/, 'the strip has its rows');
  assert.match(r.season, /<h3>This run<\/h3>/, 'and so do the cards');
});

test('no request is made twice in one render, and a new render asks again', async () => {
  for (const [now, stored] of [['2026-12-30T17:00:00Z', []], ['2027-01-01T05:30:00Z', ['2026-12-30']], ['2027-01-04T17:00:00Z', RUN]]) {
    const counts = async (renders) => {
      const seen = {};
      for (const c of (await landingAt(now, stored, renders)).calls) seen[JSON.stringify(c)] = (seen[JSON.stringify(c)] || 0) + 1;
      return seen;
    };
    const one = await counts(1);
    assert.deepEqual(Object.entries(one).filter(([, k]) => k > 1), [], now);
    const two = await counts(2);
    assert.deepEqual(Object.keys(two).sort(), Object.keys(one).sort());
    assert.ok(Object.values(two).every((k) => k === 2), 'a tab left open overnight gets fresh rows');
  }
});

test('the run card keeps its December nights once a January show is on file', async () => {
  const two = await landingAt('2027-01-01T17:00:00Z', RUN.slice(0, 2));
  assert.match(two.season, /<h3>This run<\/h3><div class="sub">[^<]*2 nights so far, 2026-12-30 – 2026-12-31/);
  const three = await landingAt('2027-01-02T17:00:00Z', RUN.slice(0, 3));
  assert.match(three.season, /<h3>This run<\/h3><div class="sub">[^<]*3 nights so far, 2026-12-30 – 2027-01-01/);
  assert.match(three.season, /<h3>2027 so far<\/h3><div class="sub">1 shows, 2027-01-01</, 'the year card counts 2027 only');
  const four = await landingAt('2027-01-03T17:00:00Z', RUN);
  assert.match(four.season, /<h3>This run<\/h3><div class="sub">[^<]*4 nights, 2026-12-30 – 2027-01-02/);
});
