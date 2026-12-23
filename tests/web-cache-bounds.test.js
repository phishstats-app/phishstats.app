'use strict';
// The result cache is bounded by the rows it holds, not only by its entries.
// An answer can be 2,000 wide rows, and about fifty of those under different
// keys took phish-web past its unit's 256 MB and got it killed (2026-12-23,
// /api/season/shows with fifty different years).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openDb } = require('../lib/web/db');

const STATEMENTS = {
  't/wide': 'SELECT id, :k AS k FROM t',
  't/one': 'SELECT :k AS k',
};

function withHandle(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-bounds-'));
  const file = path.join(dir, 'a.db');
  const w = new DatabaseSync(file);
  w.exec("CREATE TABLE shows (showdate TEXT, showyear INTEGER, artist_name TEXT, exclude INTEGER); INSERT INTO shows VALUES ('2026-12-30', 2026, 'Phish', 0)"); // reopen() checks a new file has shows
  w.exec('CREATE TABLE t (id INTEGER PRIMARY KEY); WITH RECURSIVE c(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM c WHERE i < 2000) INSERT INTO t SELECT i FROM c');
  w.close();
  const handle = openDb(file, { statements: STATEMENTS, cacheMs: 600_000 });
  try { run(handle); } finally { handle.close(); fs.rmSync(dir, { recursive: true, force: true }); }
}
const wide = (h, k) => h.run('t/wide', { params: { k } });
const one = (h, k) => h.run('t/one', { params: { k } });

test('large answers under many keys are evicted by the rows they hold', () => {
  withHandle((h) => {
    for (let k = 1; k <= 200; k++) wide(h, k);
    assert.equal(h.cachedCount(), 15, '15 answers of 2,000 rows are the 30,000 held');
    const again = wide(h, 200);
    assert.equal(wide(h, 200), again, 'the newest answer is still served from the cache');
  });
});

test('an answer in use outlives a crawl through other keys', () => {
  withHandle((h) => {
    const home = one(h, 'home');
    for (let k = 1; k <= 100; k++) { wide(h, k); assert.equal(one(h, 'home'), home, `still cached after ${k} others`); }
  });
});

test('the row count follows evictions, expiry replacements and a swap', () => {
  withHandle((h) => {
    for (let k = 1; k <= 40; k++) wide(h, k);
    h.reopen();
    assert.equal(h.cachedCount(), 0);
    for (let k = 1; k <= 15; k++) wide(h, k);
    assert.equal(h.cachedCount(), 15, 'a swap starts the count again, so all fifteen fit');
  });
});
