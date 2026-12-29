'use strict';
// Which show or song a page is about, written into its <head> by the server.
//
// A scraper that draws a link preview runs no script, so it saw the same
// "Show · Phish Stats App" for every show. The pages are rendered once at
// start (pages.js); this swaps the title and the preview tags for the one
// asked for, per request.
//
// It asks through handleApi, so the answer is the cached one the page itself
// fetches a moment later (show/core, catalog/songs), and no statement is new.
// Only names from the database are written, never the text of the URL.

const { handleApi } = require('./api');
const { songKey } = require('../bsky');

const SITE = 'https://phishstats.app';
const escapeHtml = (text) => String(text)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const count = (n) => Number(n || 0).toLocaleString('en-US');
const plural = (n, word) => `${count(n)} ${word}${Number(n) === 1 ? '' : 's'}`;

function rowsOf(db, pathname, query = {}) {
  const { status, body } = handleApi({ pathname, query }, db);
  return status === 200 ? body : [];
}

// { title, heading, description, path } or null when there is no such show.
// title is what the page's own script sets a moment later, so the tab does
// not change its name twice.
function showPreview(db, date) {
  const show = rowsOf(db, '/api/show/core', { d: date })[0];
  if (!show) return null;
  const [y, m, d] = show.showdate.split('-').map(Number);
  const day = (options) => new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric', ...options });
  const place = [show.city, show.state].filter(Boolean).join(', ');
  return {
    title: `${m}/${d}/${String(y).slice(2)} ${show.venue}`,
    heading: `Phish, ${day()}: ${show.venue}`,
    description: `Phish at ${show.venue}, ${place}, on ${day({ weekday: 'long' })}. Setlist, song gaps, lengths and notable versions.`,
    path: '/show/' + show.showdate,
  };
}

// The song list by name, built once per answer: the rows are the cache's own
// frozen array until it lets go of them.
const byRows = new WeakMap();
function songIndex(rows) {
  let index = byRows.get(rows);
  if (!index) {
    index = { name: new Map(), key: new Map() };
    for (const row of rows) {
      const name = row.song.toLowerCase(), key = songKey(row.song);
      if (!index.name.has(name)) index.name.set(name, row);
      if (!index.key.has(key)) index.key.set(key, row);
    }
    byRows.set(rows, index);
  }
  return index;
}

// The same match song.html makes: the exact name, then the forgiving one.
function songPreview(db, asked) {
  const { name, key } = songIndex(rowsOf(db, '/api/catalog/songs'));
  const song = name.get(asked.toLowerCase()) || key.get(songKey(asked));
  if (!song) return null;
  const by = song.artist && song.artist !== 'Phish' ? ` (${song.artist})` : '';
  const played = Number(song.times_played) > 0
    ? `Played ${plural(song.times_played, 'time')} by Phish, ${Number(song.gap) > 0 ? plural(song.gap, 'show') + ' since the last one' : 'most recently at the latest show'}.`
    : 'Not yet played by Phish.';
  return {
    title: song.song,
    heading: `${song.song}${by}: Phish song history`,
    description: `${song.song}${by}. ${played} Every performance, gaps, longest versions and segues.`,
    path: '/song?song=' + encodeURIComponent(song.song),
  };
}

const TITLE = /<title>[^<]*<\/title>/;
const DESCRIPTION = /(<meta (?:name="description"|property="og:description") content=")[^"]*(">)/g;
const SITE_NAME = '<meta property="og:site_name"';

function withPreview(html, preview) {
  const head = html.indexOf('</head>');
  const top = html.slice(0, head)
    .replace(TITLE, () => `<title>${escapeHtml(preview.title)} · Phish Stats App</title>`)
    .replace(DESCRIPTION, (_, open, close) => open + escapeHtml(preview.description) + close)
    .replace(SITE_NAME, () => `<meta property="og:title" content="${escapeHtml(preview.heading)}">\n<meta property="og:url" content="${escapeHtml(SITE + preview.path)}">\n${SITE_NAME}`);
  return top + html.slice(head);
}

module.exports = { showPreview, songPreview, withPreview };
