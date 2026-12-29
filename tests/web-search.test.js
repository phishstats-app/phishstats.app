'use strict';
// The search box in assets/app.js, run against a small stand-in document: the
// lists are fetched on first use, a failed fetch is retried, and the list
// follows the combobox pattern.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const SRC = fs.readFileSync(path.join(ROOT, 'assets', 'app.js'), 'utf8');

function element(id) {
  const on = {}, attrs = {}, classes = new Set();
  let html = '', buttons = [];
  return {
    id, value: '', hidden: true, attrs, style: {}, dataset: {},
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) },
    setAttribute: (k, v) => { attrs[k] = v; }, removeAttribute: (k) => { delete attrs[k]; },
    addEventListener: (t, f) => { on[t] = f; }, fire: (t, e = {}) => on[t] && on[t]({ preventDefault() {}, ...e }),
    scrollIntoView() {}, focus() {}, appendChild() {},
    get innerHTML() { return html; },
    set innerHTML(v) { html = v; buttons = [...v.matchAll(/<button [^>]*id="([^"]+)"/g)].map((m) => element(m[1])); },
    querySelectorAll: () => buttons,
  };
}

const DATA = {
  'catalog/songs': [{ songid: 1, song: 'Fluffhead', artist: 'Phish', times_played: 300, gap: 3 }, { songid: 2, song: 'Fly Famous Mockingbird', artist: 'Phish', times_played: 100, gap: 9 }],
  'catalog/venues': [], 'song/shows-by-year': [{ year: 1997, n: 82 }], 'catalog/tours': [{ tourid: 5, tourname: '1997 Fall Tour' }],
};
function page() {
  const calls = [], timers = [];
  const net = { down: false, stall: false };
  const body = element('body');
  const location = { origin: 'https://phishstats.app', href: '' };
  const document = { body, title: '', createElement: () => element('made'), getElementById: () => null, querySelector: () => null, addEventListener() {}, documentElement: element('html') };
  const window = { addEventListener() {}, scrollY: 0 };
  const fetch = (u, o) => {
    const name = u.pathname.slice(5); calls.push(name);
    if (net.stall) return new Promise((_, no) => o.signal.addEventListener('abort', () => no(new Error('aborted'))));
    return net.down ? Promise.reject(new Error('offline')) : Promise.resolve({ ok: true, json: async () => DATA[name] });
  };
  vm.runInNewContext(SRC, { window, document, location, fetch, URL, AbortController, setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout() {} });
  const input = element('q'), suggest = element('suggest');
  input.form = element('form');
  window.Phish.mountSearch({ input, suggest, clear: null });
  const type = async (t) => { input.value = t; input.fire('input'); await settle(); };
  return { P: window.Phish, calls, timers, net, input, suggest, location, type };
}
const settle = () => new Promise((r) => setTimeout(r, 5));

test('opening a page fetches no search lists; using the box fetches each once', async () => {
  const p = page();
  await settle();
  assert.deepEqual(p.calls, []);
  p.input.fire('focus'); await settle();
  await p.type('flu'); await p.type('fluff');
  assert.deepEqual([...p.calls].sort(), ['catalog/songs', 'catalog/venues', 'song/shows-by-year']);
  assert.match(p.suggest.innerHTML, /Fluff/);
  await p.type('1997');
  assert.match(p.suggest.innerHTML, /82 shows/);
});

test('a failed load says so, and the next keystroke tries again', async () => {
  const p = page();
  p.net.down = true;
  p.input.value = 'flu'; p.input.fire('input');
  assert.match(p.suggest.innerHTML, /Loading/, 'something shows while it waits');
  await settle();
  assert.match(p.suggest.innerHTML, /Type again to retry/);
  p.net.down = false;
  await p.type('fluf');
  assert.match(p.suggest.innerHTML, /<em>Fluf<\/em>fhead/);
});

test('the tour list is retried after a failure too', async () => {
  const p = page();
  p.net.down = true;
  await assert.rejects(p.P.loadTours());
  p.net.down = false;
  assert.equal((await p.P.loadTours()).list.length, 1);
});

test('a date is offered before the lists arrive, and Enter before then goes to the best match after', async () => {
  const p = page();
  p.input.value = '12/31/95'; p.input.fire('input');
  assert.match(p.suggest.innerHTML, /1995/);
  const q = page();
  q.input.value = 'fluff'; q.input.fire('input'); q.input.form.fire('submit');
  await settle();
  assert.equal(q.location.href, '/song?song=Fluffhead');
  assert.equal(q.suggest.hidden, true);
});

test('combobox: the highlighted row is named from the input', async () => {
  const p = page();
  assert.equal(p.input.attrs.role, 'combobox');
  assert.equal(p.input.attrs['aria-expanded'], 'false');
  await p.type('fl');
  assert.equal(p.input.attrs['aria-expanded'], 'true');
  p.input.fire('keydown', { key: 'ArrowDown' }); p.input.fire('keydown', { key: 'ArrowDown' });
  assert.equal(p.input.attrs['aria-activedescendant'], 'suggest-1');
  assert.deepEqual(p.suggest.querySelectorAll().map((b) => b.attrs['aria-selected']), ['false', 'true']);
  p.input.fire('keydown', { key: 'Escape' });
  assert.equal(p.suggest.hidden, true);
  assert.equal(p.input.attrs['aria-expanded'], 'false');
  assert.equal(p.input.attrs['aria-activedescendant'], undefined);
});

test('a request that never answers is given up after 30 seconds', async () => {
  const p = page();
  p.net.stall = true;
  const asked = p.P.api('show/core');
  const timer = p.timers.find((t) => t.ms === 30000);
  assert.ok(timer);
  timer.f();
  await assert.rejects(asked, /No answer after 30 seconds/);
});

test('no page makes its whole main area a live region, and each carries one description', () => {
  const { loadPages } = require('../lib/web/pages');
  for (const [name, html] of Object.entries(loadPages(ROOT))) {
    assert.doesNotMatch(html, /<main[^>]*aria-live/, name);
    assert.equal((html.match(/<meta name="description"/g) || []).length, 1, name);
    assert.match(html, /<meta property="og:image" content="https:\/\/phishstats\.app\/assets\/icon-512\.png">/, name);
    assert.doesNotMatch(html, /\{[%#]/, name + ' has no include left unfilled');
  }
});
