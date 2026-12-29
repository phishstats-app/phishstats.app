'use strict';
// assets/setlist-text.js: the plain text behind "Copy setlist".
const test = require('node:test');
const assert = require('node:assert/strict');
const { setlistText } = require('../assets/setlist-text');

const plain = (html) => String(html || '').replace(/<\/p>|<br>/g, '\n').replace(/<[^>]+>/g, '');
const row = (set_label, song, trans_mark = '', footnote = '') => ({ set_label, song, trans_mark, footnote });
const core = { venue: 'Madison Square Garden', city: 'New York', state: 'NY', permalink: 'https://phish.net/setlists/x.html', setlistnotes: '<p>Trey teased <em>Peace Frog</em>.</p><p>Second line.</p>' };

test('date, venue, sets with segues, shared footnote numbers, notes and the source', () => {
  const text = setlistText(core, [
    row('1', "Mike's Song", ' -> '), row('1', 'I Am Hydrogen', ' > '), row('1', 'Weekapaug Groove', ', ', 'Unfinished.'), row('1', 'Simple'),
    row('2', 'Tweezer', ', ', 'Mini kit.'), row('2', 'Carini', '', 'Unfinished.'),
    row('e', 'Fluffhead'), row('e2', 'Tweezer Reprise'),
  ], { date: 'Thursday, December 31, 2026', plain });
  assert.equal(text, [
    'Phish, Thursday, December 31, 2026', 'Madison Square Garden, New York, NY', '',
    "Set 1: Mike's Song -> I Am Hydrogen > Weekapaug Groove [1], Simple",
    'Set 2: Tweezer [2], Carini [1]', 'Encore: Fluffhead', 'Encore 2: Tweezer Reprise', '',
    '[1] Unfinished.', '[2] Mini kit.', '',
    'Notes: Trey teased Peace Frog.', 'Second line.', '',
    'Setlist from Phish.net: https://phish.net/setlists/x.html',
  ].join('\n'));
});

test('no notes, no state and a set that runs into the next', () => {
  const text = setlistText({ venue: 'Paradiso', city: 'Amsterdam', state: '' }, [row('1', 'Ghost', ' > '), row('2', 'Wilson')], { date: 'D', plain });
  assert.equal(text, 'Phish, D\nParadiso, Amsterdam\n\nSet 1: Ghost >\nSet 2: Wilson');
});
