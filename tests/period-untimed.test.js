'use strict';
// A year whose first show has no recorded lengths yet. SUM() over no rows is
// NULL, and the year page called .toFixed() on it: /year/2027 would have read
// "Couldn't load that" from the first January show until its lengths arrived.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('the year page renders before any song of the year has a length', async () => {
  const text = (x) => String(x);
  const answers = {
    'period/core': [{ shows: 1, first_show: '2027-01-01', last_show: '2027-01-01', distinct_songs: 20, venues: 1, cities: 1 }],
    'period/summary': [{ shows: 1, songs_per_show: 20, avg_ms: null, jams15: null, segues: 2, music: null, longest_ms: null, tops: 0, firsts: 0 }],
  };
  const Phish = new Proxy({ api: async (name) => answers[name] || [], loadTours: async () => ({}), errorState: (e) => 'ERROR ' + (e && e.message) }, { get: (o, k) => (k in o ? o[k] : text) });
  const context = vm.createContext({ console, document: { getElementById: () => null, title: '' }, location: { hash: '' } });
  context.window = context;
  context.Phish = Phish;
  vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'assets', 'period.js'), 'utf8'), context);
  const out = { innerHTML: '', addEventListener() {}, querySelector: () => null, querySelectorAll: () => [] };
  await context.Phish.renderPeriod({ kind: 'year', year: '2027', label: '2027' }, out);
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  assert.doesNotMatch(out.innerHTML, /ERROR|Couldn/, out.innerHTML.slice(0, 200));
  assert.match(out.innerHTML, /15\+ minute songs per show[^–]{0,80}–/, 'a dash, not 0.0, until there are lengths');
});
