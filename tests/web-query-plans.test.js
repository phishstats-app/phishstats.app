'use strict';
// Holds the statements that were slow to the plans that made them quick.
//
// node:sqlite is synchronous, so a slow statement holds up every visitor. The
// slow ones each had one cause visible in the query plan or the text, and an
// innocent edit could bring it back with every answer still correct. Timing
// would be flaky in CI; the plan is not.
const test = require('node:test');
const assert = require('node:assert/strict');
const { initDb } = require('../db/schema');
const { STATEMENTS } = require('../lib/web/statements');
const { warmRequests } = require('../lib/web/warm');

function planOf(sql) {
  const db = initDb(':memory:');
  try {
    return db.prepare('EXPLAIN QUERY PLAN ' + sql).all().map((r) => r.detail);
  } finally {
    db.close();
  }
}

test('a year, a tour and a season start from their shows, never from the whole setlist table', () => {
  for (const [name, sql] of [
    ['season/most-played', STATEMENTS['season/most-played']],
    ['period/core year', STATEMENTS['period/core'].year],
    ['period/core tour', STATEMENTS['period/core'].tour],
    ['period/summary year', STATEMENTS['period/summary'].year],
  ]) {
    const scans = planOf(sql).filter((d) => /^SCAN si2?\b/.test(d));
    assert.deepEqual(scans, [], `${name} walks setlist_items`);
  }
});

test('shows since a debut are counted from the list of dates, not the shows table', () => {
  for (const [name, sql] of [
    ...Object.entries(STATEMENTS['period/songs']).map(([k, v]) => [`period/songs ${k}`, v]),
    ...Object.entries(STATEMENTS['place/songs']).map(([k, v]) => [`place/songs ${k}`, v]),
  ]) {
    assert.match(sql, /^WITH ph AS MATERIALIZED/, name);
    assert.match(sql, /\(SELECT COUNT\(\*\) FROM ph WHERE ph\.showdate >= s\.debut\)/, name);
  }
});

test('ranking the lengths of one show reads only the songs of that show', () => {
  for (const name of ['show/setlist', 'landing/latest-ranks']) {
    assert.match(STATEMENTS[name], /FROM recorded_lengths WHERE single = 1 AND songid IN \(/, name);
  }
});

test('the warm list asks for nothing twice', () => {
  const list = warmRequests(new Date(Date.UTC(2026, 11, 24)), new Set([2025, 2026]))
    .map((r) => r.pathname + JSON.stringify(r.query));
  assert.deepEqual(list.filter((k, i) => list.indexOf(k) !== i), []);
});
