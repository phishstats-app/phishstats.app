'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { initDb } = require('../db/schema');
const { upsertSongs, upsertSetlistRows } = require('../db/queries');

function makeRow(overrides = {}) {
  return {
    showid: 1, showdate: '1995-07-27', showyear: 1995, venueid: 157,
    venue: 'Madison Square Garden', city: 'New York', state: 'NY', country: 'USA',
    tourid: 217, tourname: '2026 Summer Tour', permalink: 'http://example.com',
    setlistnotes: '', songid: 10, set: '1', position: 1, transition: 1,
    trans_mark: ', ', is_original: 1, isjamchart: 0, gap: 5, footnote: '',
    artistid: 1, artist_name: 'Phish',
    ...overrides,
  };
}

test('upsertSongs inserts then updates in place on re-run', () => {
  const db = initDb(':memory:');
  upsertSongs(db, [{ songid: 1, song: 'Reba', slug: 'reba', artist: 'Phish', debut: '1988-01-01', last_played: '2026-07-01', times_played: 300, gap: 3 }]);
  upsertSongs(db, [{ songid: 1, song: 'Reba', slug: 'reba', artist: 'Phish', debut: '1988-01-01', last_played: '2026-07-27', times_played: 301, gap: 0 }]);

  const rows = db.prepare('SELECT * FROM songs').all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].times_played, 301);
  assert.equal(rows[0].gap, 0);
  db.close();
});

test('upsertSetlistRows is idempotent on (showid, position)', () => {
  const db = initDb(':memory:');
  upsertSetlistRows(db, [makeRow()]);
  upsertSetlistRows(db, [makeRow({ footnote: 'updated note' })]);

  const shows = db.prepare('SELECT * FROM shows').all();
  const items = db.prepare('SELECT * FROM setlist_items').all();
  assert.equal(shows.length, 1);
  assert.equal(items.length, 1);
  assert.equal(items[0].footnote, 'updated note');
  db.close();
});

test('upsertSetlistRows stores multiple songs per show at distinct positions', () => {
  const db = initDb(':memory:');
  upsertSetlistRows(db, [
    makeRow({ songid: 10, position: 1, set: '1' }),
    makeRow({ songid: 20, position: 2, set: '1' }),
  ]);

  const items = db.prepare('SELECT songid, position FROM setlist_items ORDER BY position').all().map((r) => ({ ...r }));
  assert.deepEqual(items, [{ songid: 10, position: 1 }, { songid: 20, position: 2 }]);
  db.close();
});
