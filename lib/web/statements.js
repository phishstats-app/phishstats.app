'use strict';
// Every SQL statement the public site runs, one per endpoint.
//
// These were EXTRACTED from the page sources that used to send them to
// Datasette's /phish.json?sql= endpoint, not retyped. Each is byte-identical to
// what the site ran on 2026-09-07, which is what let the transition be proven
// to change no statistic: every endpoint was compared against Datasette's answer.
//
// DO NOT reformat, realias, or "simplify" any statement here. If one needs to
// change, that is a deliberate behaviour change: give it its own commit and
// say why, as was done for song/lengths.
//
// One such change since the extraction: every bustout
// test reads "si.gap >= 50 AND s.debut <> sh.showdate". phish.net stores a
// debut row's gap as the shows since the band's first show, so without the
// second half 803 of the 980 debuts in the mirror counted as bustouts.
// tests/web-bustouts.test.js holds the registry to it.

// The era names and ranges, for the era index below. Defined in one place so
// a fourth era is a row there rather than a change here.
const { ERAS } = require('./eras');

// The Phish-only filter every page applies, from assets/app.js:9.
const PHISH = "sh.artist_name = 'Phish' AND sh.exclude = 0";

// The artists whose songs count as originals: Phish, and the band members'
// own projects, which Phish.net credits to the member. The same list as OWN in
// assets/app.js (isCover), which the pages use; tests/web-browse.test.js
// fails if the two differ. Compared lower-cased and trimmed, as isCover does,
// because Phish.net spells some of them two ways ("Page Mcconnell").
const OWN_ARTISTS = ['phish', 'trey anastasio', 'mike gordon', 'page mcconnell', 'jon fishman',
  'ghosts of the forest', 'vida blue', 'amfibian', 'new york!'];
const IS_ORIGINAL = "LOWER(TRIM(s.artist)) IN (" + OWN_ARTISTS.map((a) => "'" + a + "'").join(', ') + ")";

// Which show a debut belongs to, for statements that join songs to shows on
// sh.showdate = s.debut. A date is not enough: four dates hold two Phish
// shows, and on 11/19/94 the five bluegrass debuts (Dooley and the rest) were
// played in the parking-lot jam, not the Indiana University Auditorium show
// that night. Matching on the date alone credited them to both venues, to
// the 1994 Fall Tour (which the parking lot is not part of), and listed them
// twice on the Bloomington city page. So a debut belongs to the show whose
// setlist has the song; if no setlist that day has it (Disco Set, 8/16/97,
// has a debut date and no setlist row), the date decides, as before.
const DEBUT_SHOW = "(EXISTS (SELECT 1 FROM setlist_items dx WHERE dx.showid = sh.showid AND dx.songid = s.songid) " +
  "OR NOT EXISTS (SELECT 1 FROM setlist_items dx JOIN shows dy ON dy.showid = dx.showid " +
  "WHERE dy.showdate = s.debut AND dx.songid = s.songid))";

// How many shows Phish has played since a song's debut, for place/songs and
// period/songs. Counted from a list of the show dates made once per query.
// Counting the shows table itself read a full row for every show, for each of
// up to 300 songs: 120 to 380 ms a statement, 10 to 26 ms this way
// (2026-12-24, same rows for every venue, city, year, tour and era).
const PHISH_DATES = "WITH ph AS MATERIALIZED (SELECT z.showdate FROM shows z WHERE z.artist_name = 'Phish' AND z.exclude = 0) ";
const SHOWS_SINCE_DEBUT = "(SELECT COUNT(*) FROM ph WHERE ph.showdate >= s.debut) AS shows_since_debut";

// Read the shows in scope first, then their setlists. SQLite picks the other
// order here: it walks all 66,000 setlist rows and looks up the show of each,
// which took 130 to 190 ms for one year or tour against 3 ms. CROSS JOIN is
// how SQLite is told to keep the order as written; the rows are the same.
// Only for statements whose scope is a few shows. Two wider remedies were
// tried on 2026-12-24 and are worse: an index on shows (artist_name, exclude,
// showdate) made song/history 36 times slower and reordered catalog/venues,
// and ANALYZE doubled period/songs for a year.
const ITEMS_FIRST = /FROM setlist_items (si2?) JOIN shows sh ON sh\.showid = \1\.showid/g;
function showsFirst(sql) {
  const out = sql.replace(ITEMS_FIRST, 'FROM shows sh CROSS JOIN setlist_items $1 ON $1.showid = sh.showid');
  if (out === sql) throw new Error('showsFirst: no setlist_items join to turn round');
  return out;
}

// The two statements that took a variable-length id list. They were built by
// string concatenation (IN (" + key + ")); they now emit bound placeholders.
const placeholders = (n) => new Array(n).fill('?').join(', ');

const STATEMENTS = {

  // ---- Catalog — the song and venue lists every page loads for its search box and id maps ---

  // assets/app.js:95
  "catalog/songs": "SELECT songid, song, artist, times_played, gap FROM songs ORDER BY song",

  // assets/app.js:96  (song.html:73 was byte-identical). A venue Phish.net
  // aliases under another is one row; it takes the name of its latest show,
  // and names carries every name it has had (newline-separated) so search
  // still finds "Deer Creek" under Ruoff Music Center.
  "catalog/venues": "SELECT venueid, (SELECT x.venue FROM shows x WHERE x.venueid = sh.venueid AND x.artist_name = 'Phish' AND x.exclude = 0 ORDER BY x.showdate DESC LIMIT 1) AS venue, (SELECT GROUP_CONCAT(n, char(10)) FROM (SELECT DISTINCT x.venue AS n FROM shows x WHERE x.venueid = sh.venueid AND x.artist_name = 'Phish' AND x.exclude = 0)) AS names, city, state, COUNT(*) AS shows, MIN(showdate) AS first_show, MAX(showdate) AS last_show, SUM(showyear = (SELECT MAX(showyear) FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0)) AS shows_this_year FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY venueid ORDER BY shows DESC",

  // ---- Landing panels ------------------------------------------------------

  // assets/landing.js:21
  "landing/history": "SELECT sh.showid, sh.showdate, sh.venueid, sh.venue, sh.city, sh.state, sh.tourname, COUNT(si.id) AS songs, SUM(si.is_jamchart) AS jamcharts, GROUP_CONCAT(CASE WHEN si.gap >= 50 AND s.debut <> sh.showdate THEN s.song || '|' || si.gap END, ';') AS bustouts, GROUP_CONCAT(CASE WHEN s.debut = sh.showdate THEN s.song END, ';') AS debuts FROM shows sh JOIN setlist_items si ON si.showid = sh.showid JOIN songs s ON s.songid = si.songid WHERE strftime('%m-%d', sh.showdate) = :md AND sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY sh.showid ORDER BY sh.showdate DESC",

  // assets/landing.js:28
  "landing/history-ranks": "WITH rl AS MATERIALIZED (SELECT songid, show_date, ms FROM recorded_lengths WHERE single = 1), ranked AS (SELECT songid, show_date, ms, RANK() OVER (PARTITION BY songid ORDER BY ms DESC) AS rnk, COUNT(*) OVER (PARTITION BY songid) AS cnt FROM rl) SELECT r.show_date, s.song, r.ms, r.rnk, r.cnt FROM ranked r JOIN songs s ON s.songid = r.songid WHERE strftime('%m-%d', r.show_date) = :md ORDER BY r.show_date DESC, r.rnk",

  // assets/landing.js:31
  "landing/scheduled": "SELECT showdate, venueid, venue, city, state, country, tourname, permalink FROM scheduled_shows WHERE showdate BETWEEN date(:d, '-1 day') AND date(:d, '+1 day') ORDER BY showdate",

  // assets/landing.js:32
  "landing/latest": "SELECT sh.showdate, sh.venue, sh.city, sh.state, COUNT(si.id) AS songs, SUM(si.is_jamchart) AS jamcharts, GROUP_CONCAT(CASE WHEN si.gap >= 50 AND s.debut <> sh.showdate THEN s.song || '|' || si.gap END, ';') AS bustouts, GROUP_CONCAT(CASE WHEN s.debut = sh.showdate THEN s.song END, ';') AS debuts FROM shows sh JOIN setlist_items si ON si.showid = sh.showid JOIN songs s ON s.songid = si.songid WHERE sh.showid = (SELECT showid FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0 ORDER BY showdate DESC LIMIT 1) GROUP BY sh.showid",

  // assets/landing.js:37
  // rl holds only the songs of the latest show: a rank needs every version of
  // those songs and none of any other (2026-12-24, 31 ms to 4).
  "landing/latest-ranks": "WITH rl AS MATERIALIZED (SELECT songid, show_date, ms FROM recorded_lengths WHERE single = 1 AND songid IN (SELECT x.songid FROM recorded_lengths x WHERE x.single = 1 AND x.show_date = (SELECT MAX(showdate) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0))), ranked AS (SELECT songid, show_date, ms, RANK() OVER (PARTITION BY songid ORDER BY ms DESC) AS rnk, COUNT(*) OVER (PARTITION BY songid) AS cnt FROM rl) SELECT r.show_date, s.song, r.ms, r.rnk, r.cnt FROM ranked r JOIN songs s ON s.songid = r.songid WHERE r.show_date = (SELECT MAX(showdate) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0) ORDER BY r.rnk",

  // assets/landing.js:40
  "landing/venue-info": "SELECT COUNT(*) AS prior_here FROM shows sh WHERE sh.venueid = :v AND sh.showdate < :d AND sh.artist_name = 'Phish' AND sh.exclude = 0",

  // assets/landing.js:41. Earlier nights only (>= and <, not BETWEEN): once
  // Phish.net posts tonight's first song, tonight is a row too (2026-10-03).
  "landing/run-shows": "SELECT sh.showdate FROM shows sh WHERE sh.venueid = :v AND sh.showdate >= date(:d, '-6 days') AND sh.showdate < :d AND sh.artist_name = 'Phish' AND sh.exclude = 0 ORDER BY sh.showdate",

  // assets/landing.js:42
  "landing/run-songs": "SELECT DISTINCT si.songid, s.song, MAX(sh.showdate) AS played FROM setlist_items si JOIN shows sh ON sh.showid = si.showid JOIN songs s ON s.songid = si.songid WHERE sh.venueid = :v AND sh.showdate >= date(:d, '-6 days') AND sh.showdate < :d AND sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY si.songid",

  // assets/landing.js:44
  "landing/shows-2y": "SELECT COUNT(*) AS n FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0 AND sh.showdate >= date(:d, '-2 years') AND sh.showdate < :d",

  // assets/landing.js:46  (ORDER BY RANDOM)
  "landing/longshots": "SELECT songid, song, artist, gap, times_played, last_played FROM songs WHERE times_played >= 3 AND gap >= 300 ORDER BY RANDOM() LIMIT 5",

  // assets/landing.js status strip: the latest show on file, how far into its
  // tour that is (shows played, scheduled dates after it under the same tour
  // name, from :d on), and the next scheduled date on or after :d.
  // scheduled_shows keeps played dates too, hence "after the latest show";
  // ">= :d" keeps a cancelled date that never got played from counting.
  "landing/status": "SELECT l.showdate AS last_date, l.venueid AS last_venueid, l.venue AS last_venue, l.city AS last_city, l.state AS last_state, l.tourid, l.tourname, (SELECT COUNT(*) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0 AND x.tourid = l.tourid) AS tour_played, (SELECT COUNT(*) FROM scheduled_shows q WHERE q.tourname = l.tourname AND q.showdate > l.showdate AND q.showdate >= :d) AS tour_left, n.showdate AS next_date, n.venueid AS next_venueid, n.venue AS next_venue, n.city AS next_city, n.state AS next_state, n.tourname AS next_tourname FROM (SELECT showdate, venueid, venue, city, state, tourid, tourname FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0 ORDER BY showdate DESC LIMIT 1) l LEFT JOIN (SELECT q.showdate, q.venueid, q.venue, q.city, q.state, q.tourname FROM scheduled_shows q WHERE q.showdate > (SELECT MAX(x.showdate) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0) AND q.showdate >= :d ORDER BY q.showdate LIMIT 1) n ON 1 = 1",

  // assets/landing.js "Due" chips: songs in regular rotation (played at 12%+
  // of the last two years' shows) whose current gap is past their usual
  // spacing, most overdue first. overdue = plays the gap has missed at that rate.
  "landing/due": "WITH recent AS (SELECT sh.showid FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0 AND sh.showdate >= date(:d, '-2 years') AND sh.showdate < :d), n AS (SELECT COUNT(*) AS n FROM recent), plays AS (SELECT si.songid, COUNT(DISTINCT si.showid) AS p FROM setlist_items si JOIN recent r ON r.showid = si.showid GROUP BY si.songid) SELECT s.songid, s.song, s.gap, p.p AS plays_2y, n.n AS shows_2y, 1.0 * s.gap * p.p / n.n AS overdue FROM plays p JOIN songs s ON s.songid = p.songid, n WHERE 1.0 * p.p / n.n >= 0.12 AND s.gap > 1.0 * n.n / p.p ORDER BY overdue DESC, s.song LIMIT 8",

  // assets/landing.js: later dates of tonight's run (same venue, within six
  // days), so the status strip can say "night 2 of 3".
  "landing/run-left": "SELECT COUNT(*) AS n FROM scheduled_shows q WHERE q.venueid = :v AND q.showdate > :d AND q.showdate <= date(:d, '+6 days')",

  // assets/live-end.js. Wall-clock set lengths: the set's start (its marker
  // post, else its first song) to the closer's post plus the closer's
  // LivePhish length, as percentiles in seconds per set label. Sets whose
  // closer is not released yet cannot be measured and are left out.
  "live/set-lengths": "WITH starts AS (SELECT showdate, set_label, MIN(unixepoch(COALESCE(set_started_at, posted_at))) AS s FROM bsky_setlist_posts GROUP BY showdate, set_label), ends AS (SELECT b.showdate, b.set_label, MAX(unixepoch(b.posted_at) + l.seconds) AS e FROM bsky_setlist_posts b JOIN livephish_tracks l ON l.show_date = b.showdate AND l.songid = b.songid WHERE b.is_set_closer = 1 GROUP BY b.showdate, b.set_label), lens AS (SELECT st.set_label, en.e - st.s AS secs FROM starts st JOIN ends en ON en.showdate = st.showdate AND en.set_label = st.set_label WHERE en.e - st.s BETWEEN 300 AND 12000), ranked AS (SELECT set_label, secs, ROW_NUMBER() OVER (PARTITION BY set_label ORDER BY secs) - 1 AS i, COUNT(*) OVER (PARTITION BY set_label) AS n FROM lens) SELECT set_label, n, MAX(CASE WHEN i = CAST(n * 0.10 AS INTEGER) THEN secs END) AS p10, MAX(CASE WHEN i = CAST(n * 0.25 AS INTEGER) THEN secs END) AS p25, MAX(CASE WHEN i = CAST(n * 0.50 AS INTEGER) THEN secs END) AS median, MAX(CASE WHEN i = CAST(n * 0.75 AS INTEGER) THEN secs END) AS p75, MAX(CASE WHEN i = CAST(n * 0.90 AS INTEGER) THEN secs END) AS p90 FROM ranked GROUP BY set_label ORDER BY set_label",

  // assets/landing.js:47  (two texts, by slot)
  "landing/openers": {
    "set1": "SELECT s.songid, s.song, s.gap, s.times_played, SUM(sh.showdate >= date(:d, '-2 years')) AS opens_2y, SUM(sh.showdate >= date(:d, '-5 years')) AS opens_5y, COUNT(*) AS opens_all, MAX(sh.showdate) AS last_opened FROM setlist_items si JOIN shows sh ON sh.showid = si.showid JOIN songs s ON s.songid = si.songid WHERE sh.artist_name = 'Phish' AND sh.exclude = 0 AND sh.showdate < :d AND si.position = 1 GROUP BY s.songid HAVING opens_5y > 0 ORDER BY opens_2y DESC, opens_5y DESC LIMIT 40",
    "set2": "SELECT s.songid, s.song, s.gap, s.times_played, SUM(sh.showdate >= date(:d, '-2 years')) AS opens_2y, SUM(sh.showdate >= date(:d, '-5 years')) AS opens_5y, COUNT(*) AS opens_all, MAX(sh.showdate) AS last_opened FROM setlist_items si JOIN shows sh ON sh.showid = si.showid JOIN songs s ON s.songid = si.songid WHERE sh.artist_name = 'Phish' AND sh.exclude = 0 AND sh.showdate < :d AND si.set_label = '2' AND si.position = (SELECT MIN(x.position) FROM setlist_items x WHERE x.showid = si.showid AND x.set_label = '2') GROUP BY s.songid HAVING opens_5y > 0 ORDER BY opens_2y DESC, opens_5y DESC LIMIT 40",
  },

  // assets/landing.js: the Tonight card's encore candidates, counted like the
  // set-2 openers above. Its own name rather than a third openers variant, so
  // the transitioned statements stay exactly the set the harness proved.
  "landing/encore-openers": "SELECT s.songid, s.song, s.gap, s.times_played, SUM(sh.showdate >= date(:d, '-2 years')) AS opens_2y, SUM(sh.showdate >= date(:d, '-5 years')) AS opens_5y, COUNT(*) AS opens_all, MAX(sh.showdate) AS last_opened FROM setlist_items si JOIN shows sh ON sh.showid = si.showid JOIN songs s ON s.songid = si.songid WHERE sh.artist_name = 'Phish' AND sh.exclude = 0 AND sh.showdate < :d AND si.set_label = 'e' AND si.position = (SELECT MIN(x.position) FROM setlist_items x WHERE x.showid = si.showid AND x.set_label = 'e') GROUP BY s.songid HAVING opens_5y > 0 ORDER BY opens_2y DESC, opens_5y DESC LIMIT 40",

  // ---- Season panel --------------------------------------------------------

  // assets/landing.js:276
  "season/shows": "WITH rl AS MATERIALIZED (SELECT r.songid, r.show_date, r.ms, s.song, ROW_NUMBER() OVER (PARTITION BY r.show_date ORDER BY r.ms DESC) AS rn FROM recorded_lengths r JOIN songs s ON s.songid = r.songid WHERE r.single = 1 AND r.show_date >= :y) SELECT sh.showid, sh.showdate, sh.venueid, sh.venue, sh.city, sh.state, sh.tourname, COUNT(si.id) AS songs, SUM(si.gap >= 50 AND s.debut <> sh.showdate) AS bustouts, SUM(s.debut = sh.showdate) AS debuts, SUM(si.transition IN (2, 3)) AS segues, SUM(rl.ms >= 900000) AS jams15, SUM(rl.ms >= 1200000) AS jams20, MAX(rl.ms) AS longest_ms, SUM(rl.ms) AS total_ms, COUNT(rl.ms) AS timed, MAX(CASE WHEN rl.rn = 1 THEN rl.song END) AS longest_song, GROUP_CONCAT(CASE WHEN si.gap >= 50 AND s.debut <> sh.showdate THEN s.song || '|' || si.gap END, ';') AS bustout_names, GROUP_CONCAT(CASE WHEN s.debut = sh.showdate THEN s.song END, ';') AS debut_names FROM shows sh JOIN setlist_items si ON si.showid = sh.showid JOIN songs s ON s.songid = si.songid LEFT JOIN rl ON rl.songid = si.songid AND rl.show_date = sh.showdate WHERE sh.showdate >= :y AND sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY sh.showid ORDER BY sh.showdate",

  // assets/landing.js:286
  "season/tops": "WITH rl AS MATERIALIZED (SELECT songid, show_date, ms FROM recorded_lengths WHERE single = 1), ranked AS (SELECT songid, show_date, ms, RANK() OVER (PARTITION BY songid ORDER BY ms DESC) AS rnk, COUNT(*) OVER (PARTITION BY songid) AS cnt FROM rl) SELECT r.show_date, s.song, r.ms, r.rnk, r.cnt FROM ranked r JOIN songs s ON s.songid = r.songid WHERE r.show_date >= :y AND r.rnk <= 5 AND r.cnt >= 10 ORDER BY r.show_date, r.rnk",

  // assets/landing.js:289
  "season/year": "SELECT MAX(sh.showdate) AS latest, (SELECT COUNT(*) FROM scheduled_shows q WHERE q.showdate > (SELECT MAX(x.showdate) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0) AND strftime('%Y', q.showdate) = strftime('%Y', (SELECT MAX(x.showdate) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0))) AS remaining FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0",

  // assets/landing.js:290
  "season/review": "SELECT COUNT(DISTINCT si.songid) AS distinct_songs, COUNT(DISTINCT sh.venueid) AS venues, COUNT(DISTINCT sh.city || '|' || sh.state) AS cities FROM setlist_items si JOIN shows sh ON sh.showid = si.showid WHERE sh.showdate >= :y AND sh.artist_name = 'Phish' AND sh.exclude = 0",

  // assets/landing.js:291
  "season/most-played": showsFirst("SELECT s.song, COUNT(*) AS n FROM setlist_items si JOIN shows sh ON sh.showid = si.showid JOIN songs s ON s.songid = si.songid WHERE sh.showdate >= :y AND sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY si.songid ORDER BY n DESC, s.song LIMIT 5"),

  // ---- Venue and city pages — one statement per scope ----------------------

  // web.js: an aliased venue id redirects to its root (lib/venues.js). The
  // only statement that reads the venues table, and web.js tolerates its
  // absence in a database published before the table existed.
  "venue/root": "SELECT root FROM venues WHERE venueid = :v",

  // assets/place.js:18  (two texts, by scope). The venue scope is named after
  // its latest show, so a venue Phish.net merged reads under its current name.
  "place/core": {
    "venue": "SELECT (SELECT x.venue FROM shows x WHERE x.venueid = :v AND x.artist_name = 'Phish' AND x.exclude = 0 ORDER BY x.showdate DESC LIMIT 1) AS venue, MIN(sh.city) AS city, MIN(sh.state) AS state, MIN(sh.country) AS country, COUNT(*) AS shows, COUNT(DISTINCT sh.venueid) AS venues, MIN(sh.showdate) AS first_show, MAX(sh.showdate) AS last_show, SUM(sh.showyear = (SELECT MAX(showyear) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0)) AS shows_this_year, (SELECT MAX(showdate) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0) AS latest_show, (SELECT COUNT(*) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0) AS all_shows FROM shows sh WHERE sh.venueid = :v AND sh.artist_name = 'Phish' AND sh.exclude = 0",
    "city": "SELECT MIN(sh.venue) AS venue, MIN(sh.city) AS city, MIN(sh.state) AS state, MIN(sh.country) AS country, COUNT(*) AS shows, COUNT(DISTINCT sh.venueid) AS venues, MIN(sh.showdate) AS first_show, MAX(sh.showdate) AS last_show, SUM(sh.showyear = (SELECT MAX(showyear) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0)) AS shows_this_year, (SELECT MAX(showdate) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0) AS latest_show, (SELECT COUNT(*) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0) AS all_shows FROM shows sh WHERE LOWER(sh.city) = :c AND LOWER(sh.state) = :s AND sh.artist_name = 'Phish' AND sh.exclude = 0",
  },

  // assets/place.js:25  (two texts, by scope)
  "place/venues": {
    "venue": "SELECT sh.venueid, sh.venue, COUNT(*) AS shows, MIN(sh.showdate) AS first_show, MAX(sh.showdate) AS last_show FROM shows sh WHERE sh.venueid = :v AND sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY sh.venueid ORDER BY shows DESC",
    "city": "SELECT sh.venueid, sh.venue, COUNT(*) AS shows, MIN(sh.showdate) AS first_show, MAX(sh.showdate) AS last_show FROM shows sh WHERE LOWER(sh.city) = :c AND LOWER(sh.state) = :s AND sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY sh.venueid ORDER BY shows DESC",
  },

  // assets/place.js:28  (two texts, by scope)
  "place/shows": {
    "venue": "SELECT sh.showdate, sh.venue, sh.venueid, sh.tourname, sh.permalink, COUNT(si.id) AS songs, SUM(si.gap >= 50 AND s.debut <> sh.showdate) AS bustouts, SUM(s.debut = sh.showdate) AS debuts, SUM(si.is_jamchart) AS jamcharts, MAX(rl.ms) AS longest_ms, (SELECT s2.song FROM setlist_items x JOIN songs s2 ON s2.songid = x.songid JOIN recorded_lengths r2 ON r2.songid = x.songid AND r2.show_date = sh.showdate AND r2.single = 1 WHERE x.showid = sh.showid ORDER BY r2.ms DESC LIMIT 1) AS longest_song FROM shows sh JOIN setlist_items si ON si.showid = sh.showid JOIN songs s ON s.songid = si.songid LEFT JOIN recorded_lengths rl ON rl.songid = si.songid AND rl.show_date = sh.showdate AND rl.single = 1 WHERE sh.venueid = :v AND sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY sh.showid ORDER BY sh.showdate DESC",
    "city": "SELECT sh.showdate, sh.venue, sh.venueid, sh.tourname, sh.permalink, COUNT(si.id) AS songs, SUM(si.gap >= 50 AND s.debut <> sh.showdate) AS bustouts, SUM(s.debut = sh.showdate) AS debuts, SUM(si.is_jamchart) AS jamcharts, MAX(rl.ms) AS longest_ms, (SELECT s2.song FROM setlist_items x JOIN songs s2 ON s2.songid = x.songid JOIN recorded_lengths r2 ON r2.songid = x.songid AND r2.show_date = sh.showdate AND r2.single = 1 WHERE x.showid = sh.showid ORDER BY r2.ms DESC LIMIT 1) AS longest_song FROM shows sh JOIN setlist_items si ON si.showid = sh.showid JOIN songs s ON s.songid = si.songid LEFT JOIN recorded_lengths rl ON rl.songid = si.songid AND rl.show_date = sh.showdate AND rl.single = 1 WHERE LOWER(sh.city) = :c AND LOWER(sh.state) = :s AND sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY sh.showid ORDER BY sh.showdate DESC",
  },

  // assets/place.js:35  (two texts, by scope)
  "place/songs": {
    "venue": PHISH_DATES + "SELECT s.songid, s.song, s.artist, COUNT(DISTINCT sh.showid) AS here, s.times_played, " + SHOWS_SINCE_DEBUT + " FROM setlist_items si JOIN shows sh ON sh.showid = si.showid JOIN songs s ON s.songid = si.songid WHERE sh.venueid = :v AND sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY s.songid ORDER BY here DESC, s.times_played DESC LIMIT 300",
    "city": PHISH_DATES + "SELECT s.songid, s.song, s.artist, COUNT(DISTINCT sh.showid) AS here, s.times_played, " + SHOWS_SINCE_DEBUT + " FROM setlist_items si JOIN shows sh ON sh.showid = si.showid JOIN songs s ON s.songid = si.songid WHERE LOWER(sh.city) = :c AND LOWER(sh.state) = :s AND sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY s.songid ORDER BY here DESC, s.times_played DESC LIMIT 300",
  },

  // assets/place.js:40  (two texts, by scope)
  "place/never": {
    "venue": "SELECT song, times_played FROM songs WHERE times_played > 0 AND artist = 'Phish' AND songid NOT IN (SELECT si.songid FROM setlist_items si JOIN shows sh ON sh.showid = si.showid WHERE sh.venueid = :v AND sh.artist_name = 'Phish' AND sh.exclude = 0) ORDER BY times_played DESC LIMIT 8",
    "city": "SELECT song, times_played FROM songs WHERE times_played > 0 AND artist = 'Phish' AND songid NOT IN (SELECT si.songid FROM setlist_items si JOIN shows sh ON sh.showid = si.showid WHERE LOWER(sh.city) = :c AND LOWER(sh.state) = :s AND sh.artist_name = 'Phish' AND sh.exclude = 0) ORDER BY times_played DESC LIMIT 8",
  },

  // assets/place.js:43  (two texts, by scope)
  "place/longest": {
    "venue": "SELECT s.song, rl.show_date, rl.ms, rl.source, sh.venue FROM recorded_lengths rl JOIN shows sh ON sh.showdate = rl.show_date JOIN songs s ON s.songid = rl.songid WHERE sh.venueid = :v AND sh.artist_name = 'Phish' AND sh.exclude = 0 AND rl.single = 1 ORDER BY rl.ms DESC LIMIT 8",
    "city": "SELECT s.song, rl.show_date, rl.ms, rl.source, sh.venue FROM recorded_lengths rl JOIN shows sh ON sh.showdate = rl.show_date JOIN songs s ON s.songid = rl.songid WHERE LOWER(sh.city) = :c AND LOWER(sh.state) = :s AND sh.artist_name = 'Phish' AND sh.exclude = 0 AND rl.single = 1 ORDER BY rl.ms DESC LIMIT 8",
  },

  // assets/place.js:46  (two texts, by scope)
  // Changed since the transition (2026-10-04): DEBUT_SHOW and DISTINCT, so
  // the comparison harness will report a difference here, for venues 747 and
  // 748 and for Bloomington, IN. That difference is the fix.
  "place/debuts": {
    "venue": "SELECT DISTINCT s.song, s.artist, s.debut, s.times_played FROM songs s JOIN shows sh ON sh.showdate = s.debut WHERE sh.venueid = :v AND sh.artist_name = 'Phish' AND sh.exclude = 0 AND " + DEBUT_SHOW + " ORDER BY s.debut DESC",
    "city": "SELECT DISTINCT s.song, s.artist, s.debut, s.times_played FROM songs s JOIN shows sh ON sh.showdate = s.debut WHERE LOWER(sh.city) = :c AND LOWER(sh.state) = :s AND sh.artist_name = 'Phish' AND sh.exclude = 0 AND " + DEBUT_SHOW + " ORDER BY s.debut DESC",
  },

  // ---- Song page -----------------------------------------------------------

  // templates/pages/song.html:63
  "song/core": "SELECT s.songid, s.song, s.slug, s.artist, s.debut, s.last_played, s.times_played, s.gap, (SELECT COUNT(*) + 1 FROM songs x WHERE x.times_played > s.times_played) AS rank, (SELECT COUNT(*) FROM songs WHERE times_played > 0) AS ranked_of, (SELECT MAX(showdate) FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0) AS latest_show, (SELECT COUNT(*) FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0 AND showyear = CAST(strftime('%Y', (SELECT MAX(showdate) FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0)) AS INTEGER)) AS shows_this_year, (SELECT COUNT(*) FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0 AND showdate >= date((SELECT MAX(showdate) FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0), '-2 years')) AS shows_2y, (SELECT updated_at FROM sync_state WHERE key = 'last_refresh') AS last_refresh, (SELECT venueid FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0 ORDER BY showdate DESC LIMIT 1) AS latest_venueid FROM songs s WHERE s.songid = :id",

  // templates/pages/song.html:77
  "song/history": "WITH ranked AS (SELECT showid, ROW_NUMBER() OVER (ORDER BY showdate) AS rn, COUNT(*) OVER () AS total FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0) SELECT sh.showdate, sh.showyear, sh.venueid, sh.venue, sh.city, sh.state, sh.permalink, si.set_label, si.position, si.gap, (r.total - r.rn) AS gap_from_today, si.tracktime, si.footnote, si.is_jamchart, si.jamchart_description, si.trans_mark, (si.position = 1) AS opened, (si.set_label IN ('e','e2','e3')) AS encored, (si.set_label = '2' AND si.position = (SELECT MIN(position) FROM setlist_items x WHERE x.showid = si.showid AND x.set_label = '2')) AS set2_opened, b.approx_seconds, b.bsky_closer, p.duration_ms, p.track_songs, p.track_title, lp.lp_seconds FROM setlist_items si JOIN shows sh ON sh.showid = si.showid JOIN ranked r ON r.showid = sh.showid LEFT JOIN (SELECT showdate, songid, MAX(approx_seconds) AS approx_seconds, MAX(is_set_closer) AS bsky_closer FROM bsky_setlist_posts GROUP BY showdate, songid) b ON b.showdate = sh.showdate AND b.songid = si.songid LEFT JOIN (SELECT ts.songid, t.show_date, t.duration_ms, t.song_count AS track_songs, t.title AS track_title, ROW_NUMBER() OVER (PARTITION BY ts.songid, t.show_date ORDER BY t.duration_ms DESC) AS rn FROM phishin_tracks t JOIN phishin_track_songs ts ON ts.track_id = t.track_id WHERE ts.songid = :id AND t.set_name IS NOT 'Soundcheck' AND t.exclude_from_stats = 0 AND t.duration_ms > 0) p ON p.show_date = sh.showdate AND p.songid = si.songid AND p.rn = 1 LEFT JOIN (SELECT show_date, songid, MAX(seconds) AS lp_seconds FROM livephish_tracks WHERE songid = :id GROUP BY show_date, songid) lp ON lp.show_date = sh.showdate AND lp.songid = si.songid WHERE si.songid = :id AND sh.artist_name = 'Phish' AND sh.exclude = 0 ORDER BY sh.showdate DESC, si.position DESC",

  // templates/pages/song.html:97
  "song/shows-by-year": "SELECT showyear AS year, COUNT(*) AS n FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY showyear ORDER BY year",

  // templates/pages/song.html:99
  "song/segues": "SELECT 'into' AS dir, s2.songid AS other_id, s2.song AS other, si1.trans_mark AS mark, COUNT(*) AS n FROM setlist_items si1 JOIN setlist_items si2 ON si2.showid = si1.showid AND si2.position = si1.position + 1 JOIN shows sh ON sh.showid = si1.showid JOIN songs s2 ON s2.songid = si2.songid WHERE si1.songid = :id AND si1.transition IN (2, 3) AND sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY si2.songid UNION ALL SELECT 'from', s1.songid, s1.song, si1.trans_mark, COUNT(*) FROM setlist_items si1 JOIN setlist_items si2 ON si2.showid = si1.showid AND si2.position = si1.position + 1 JOIN shows sh ON sh.showid = si1.showid JOIN songs s1 ON s1.songid = si1.songid WHERE si2.songid = :id AND si1.transition IN (2, 3) AND sh.artist_name = 'Phish' AND sh.exclude = 0 GROUP BY si1.songid ORDER BY n DESC",

  // templates/pages/song.html:206  (was IN (" + key + "))
  // CHANGED ON PURPOSE, 2026-09-07 (plan task 17b, spec 3.2.1). This is the
  // one statement in this file that is not what the page sent to Datasette.
  //
  // It used to be:
  //   SELECT songid, ms FROM recorded_lengths WHERE single = 1
  //   AND songid IN (...) ORDER BY songid, ms DESC
  // one row per version, which for the 30 songs of a busy setlist is 12,102
  // rows against a 5000-row cap. Because the order was by songid, truncation
  // dropped whole songs off the end rather than trimming each song's tail, so
  // some songs in tonight's setlist got no length ranking at all.
  //
  // The live panel reads only four things (song.html liveNote): how many timed
  // versions exist, the longest, the median, and the rank of tonight's length
  // when that rank is five or better. So the statement returns exactly those,
  // one row per song - bounded by the number of songs asked for, never by the
  // number of versions they happen to have.
  //
  // median_ms reproduces the old L[Math.floor(L.length / 2)] over a descending
  // list: integer division, so row cnt/2 + 1.
  "song/lengths": (n) => "WITH picked AS (" +
    "SELECT songid, ms, ROW_NUMBER() OVER (PARTITION BY songid ORDER BY ms DESC) AS rn, " +
    "COUNT(*) OVER (PARTITION BY songid) AS cnt " +
    "FROM recorded_lengths WHERE single = 1 AND songid IN (" + placeholders(n) + ")) " +
    "SELECT songid, cnt AS n, " +
    "MAX(CASE WHEN rn = 1 THEN ms END) AS top1, " +
    "MAX(CASE WHEN rn = 2 THEN ms END) AS top2, " +
    "MAX(CASE WHEN rn = 3 THEN ms END) AS top3, " +
    "MAX(CASE WHEN rn = 4 THEN ms END) AS top4, " +
    "MAX(CASE WHEN rn = 5 THEN ms END) AS top5, " +
    "MAX(CASE WHEN rn = cnt / 2 + 1 THEN ms END) AS median_ms " +
    "FROM picked GROUP BY songid ORDER BY songid",

  // templates/pages/song.html:207  (was IN (" + key + "))
  "song/facts": (n) => "SELECT songid, last_played, times_played, gap FROM songs WHERE songid IN (" + placeholders(n) + ")",

  // ---- Show page -----------------------------------------------------------

  // templates/pages/song.html:248
  "show/livephish-tracks": "SELECT position, set_label, title, seconds FROM livephish_tracks WHERE show_date = :d ORDER BY position",

  // templates/pages/show/{date}.html:112
  "show/core": "SELECT sh.showid, sh.showdate, sh.showyear, sh.venueid, sh.venue, sh.city, sh.state, sh.country, sh.tourname, sh.permalink, sh.setlistnotes, (SELECT COUNT(*) FROM shows x WHERE x.venueid = sh.venueid AND x.showdate <= sh.showdate AND x.artist_name = 'Phish' AND x.exclude = 0) AS venue_nth, (SELECT COUNT(*) FROM shows x WHERE x.venueid = sh.venueid AND x.artist_name = 'Phish' AND x.exclude = 0) AS venue_total, (SELECT COUNT(*) FROM shows x WHERE x.showdate <= sh.showdate AND x.artist_name = 'Phish' AND x.exclude = 0) AS show_nth, (SELECT MAX(showdate) FROM shows x WHERE x.showdate < sh.showdate AND x.artist_name = 'Phish' AND x.exclude = 0) AS prev_date, (SELECT MIN(showdate) FROM shows x WHERE x.showdate > sh.showdate AND x.artist_name = 'Phish' AND x.exclude = 0) AS next_date, (SELECT MAX(showdate) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0) AS latest_show, (SELECT livephish_url FROM bsky_setlist_posts b WHERE b.showdate = sh.showdate AND b.livephish_url IS NOT NULL LIMIT 1) AS livephish_url, (SELECT show_ended_at FROM bsky_setlist_posts b WHERE b.showdate = sh.showdate AND b.show_ended_at IS NOT NULL LIMIT 1) AS ended_at, (SELECT COUNT(*) FROM phishin_tracks t WHERE t.show_date = sh.showdate) AS phishin_tracks FROM shows sh WHERE sh.showdate = :d AND sh.artist_name = 'Phish' AND sh.exclude = 0",

  // templates/pages/show/{date}.html:127
  // rl holds only this show's songs, as in landing/latest-ranks (107 ms to 50).
  "show/setlist": "WITH rl AS MATERIALIZED (SELECT songid, show_date, ms, source FROM recorded_lengths WHERE single = 1 AND songid IN (SELECT q.songid FROM setlist_items q JOIN shows w ON w.showid = q.showid WHERE w.showdate = :d AND w.artist_name = 'Phish' AND w.exclude = 0)), ranked AS (SELECT songid, show_date, ms, source, RANK() OVER (PARTITION BY songid ORDER BY ms DESC) AS rnk, COUNT(*) OVER (PARTITION BY songid) AS cnt FROM rl) SELECT si.position, si.set_label, si.transition, si.trans_mark, si.gap, si.footnote, si.is_jamchart, si.jamchart_description, si.tracktime, s.songid, s.song, s.slug, s.artist, s.debut, s.times_played, r.ms, r.source, r.rnk, r.cnt, (SELECT MAX(x.ms) FROM rl x WHERE x.songid = si.songid AND x.show_date < sh.showdate) AS prev_best_ms, (SELECT x.show_date FROM rl x WHERE x.songid = si.songid AND x.show_date < sh.showdate ORDER BY x.ms DESC LIMIT 1) AS prev_best_date, (SELECT COUNT(DISTINCT z.showid) FROM setlist_items y JOIN shows z ON z.showid = y.showid WHERE y.songid = si.songid AND z.showdate < sh.showdate AND z.artist_name = 'Phish' AND z.exclude = 0) AS prior_plays, (SELECT COUNT(DISTINCT z.showid) FROM setlist_items y JOIN shows z ON z.showid = y.showid WHERE y.songid = si.songid AND z.venueid = sh.venueid AND z.showdate < sh.showdate AND z.artist_name = 'Phish' AND z.exclude = 0) AS prior_here, (SELECT COUNT(*) FROM setlist_items y JOIN shows z ON z.showid = y.showid WHERE y.songid = si.songid AND y.position = 1 AND z.showdate < sh.showdate AND z.artist_name = 'Phish' AND z.exclude = 0) AS prior_opens, (SELECT COUNT(*) FROM setlist_items y JOIN shows z ON z.showid = y.showid WHERE y.songid = si.songid AND y.set_label IN ('e','e2','e3') AND z.showdate < sh.showdate AND z.artist_name = 'Phish' AND z.exclude = 0) AS prior_encores, (SELECT MAX(z.showdate) FROM setlist_items y JOIN shows z ON z.showid = y.showid WHERE y.songid = si.songid AND z.showdate < sh.showdate AND z.artist_name = 'Phish' AND z.exclude = 0) AS prev_played, b.approx_seconds, b.set_started_local FROM setlist_items si JOIN shows sh ON sh.showid = si.showid JOIN songs s ON s.songid = si.songid LEFT JOIN ranked r ON r.songid = si.songid AND r.show_date = sh.showdate LEFT JOIN bsky_setlist_posts b ON b.showdate = sh.showdate AND b.songid = si.songid AND b.position = (SELECT MIN(q.position) FROM bsky_setlist_posts q WHERE q.showdate = sh.showdate AND q.songid = si.songid) WHERE sh.showdate = :d AND sh.artist_name = 'Phish' AND sh.exclude = 0 ORDER BY si.position",

  // templates/pages/show/{date}.html:145
  "show/set-starts": "SELECT set_label, set_started_local FROM bsky_setlist_posts WHERE showdate = :d AND set_started_at IS NOT NULL ORDER BY position",

  // templates/pages/show/{date}.html:104  (two texts, by ordering)
  "show/pick": {
    "latest": "SELECT showdate FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0 ORDER BY showdate DESC LIMIT 1",
    "random": "SELECT showdate FROM shows sh WHERE sh.artist_name = 'Phish' AND sh.exclude = 0 ORDER BY RANDOM() LIMIT 1",
  },
};

// ---- Era, year and tour ----------------------------------------------------
//
// These three are one thing: a set of shows chosen by a predicate. Rather than
// write each statement three times, each is written once with a %SCOPE% marker
// and emitted per scope, so the variants cannot drift apart.
//
// The scope fragment always speaks of `sh`, including inside subqueries, where
// the inner `shows sh` shadows the outer one. That keeps one substitution rule
// for every statement.
const PERIOD_SCOPES = {
  era: 'sh.showdate BETWEEN :from AND :to',
  year: 'sh.showyear = :y',
  tour: 'sh.tourid = :t',
};

function period(sql, scopes) {
  const out = {};
  for (const scope of scopes) {
    if (!PERIOD_SCOPES[scope]) throw new Error(`unknown period scope: ${scope}`);
    out[scope] = sql.split('%SCOPE%').join(PERIOD_SCOPES[scope]);
  }
  return out;
}

// Shows in scope, for the CTEs below. Written as a subquery rather than a date
// range because a tour is not a date range - it is a set of shows that may sit
// either side of a New Year.
const IN_SCOPE = '(SELECT sh.showdate FROM shows sh WHERE %SCOPE% AND ' + PHISH + ')';

// period/stats and period/tops are season/shows and season/tops with the
// range filter swapped for the scope. Their column lists are deliberately
// IDENTICAL to the season statements: tests/web-period-parity.test.js compares
// whole rows through seasonStats(), so an extra column here would break a real
// check for no reason.
Object.assign(STATEMENTS, {
  // Counts for the period. distinct_songs needs its own scoped subquery.
  'period/core': period(showsFirst(
    "SELECT COUNT(*) AS shows, COUNT(DISTINCT sh.tourid) AS tours, " +
    "COUNT(DISTINCT sh.venueid) AS venues, COUNT(DISTINCT sh.city || '|' || sh.state) AS cities, " +
    "MIN(sh.showdate) AS first_show, MAX(sh.showdate) AS last_show, " +
    "MIN(sh.showyear) AS first_year, MAX(sh.showyear) AS last_year, " +
    "MIN(sh.tourname) AS tourname, " +
    "(SELECT COUNT(DISTINCT si.songid) FROM setlist_items si JOIN shows sh ON sh.showid = si.showid " +
    "WHERE %SCOPE% AND " + PHISH + ") AS distinct_songs, " +
    "(SELECT MAX(showdate) FROM shows x WHERE x.artist_name = 'Phish' AND x.exclude = 0) AS latest_show " +
    "FROM shows sh WHERE %SCOPE% AND " + PHISH),
    ['tour', 'year', 'era']),

  // The show list. Chronological, unlike place/shows: a tour or a year reads
  // forwards, where a venue's history reads newest first.
  'period/shows': period(
    "SELECT sh.showdate, sh.venue, sh.venueid, sh.city, sh.state, sh.tourname, sh.tourid, sh.permalink, " +
    "COUNT(si.id) AS songs, SUM(si.gap >= 50 AND s.debut <> sh.showdate) AS bustouts, SUM(s.debut = sh.showdate) AS debuts, " +
    "SUM(si.is_jamchart) AS jamcharts, MAX(rl.ms) AS longest_ms, " +
    "(SELECT s2.song FROM setlist_items x JOIN songs s2 ON s2.songid = x.songid " +
    "JOIN recorded_lengths r2 ON r2.songid = x.songid AND r2.show_date = sh.showdate AND r2.single = 1 " +
    "WHERE x.showid = sh.showid ORDER BY r2.ms DESC LIMIT 1) AS longest_song " +
    "FROM shows sh JOIN setlist_items si ON si.showid = sh.showid JOIN songs s ON s.songid = si.songid " +
    "LEFT JOIN recorded_lengths rl ON rl.songid = si.songid AND rl.show_date = sh.showdate AND rl.single = 1 " +
    "WHERE %SCOPE% AND " + PHISH + " GROUP BY sh.showid ORDER BY sh.showdate",
    ['tour', 'year']),

  'period/stats': period(
    "WITH rl AS MATERIALIZED (SELECT r.songid, r.show_date, r.ms, s.song, " +
    "ROW_NUMBER() OVER (PARTITION BY r.show_date ORDER BY r.ms DESC) AS rn " +
    "FROM recorded_lengths r JOIN songs s ON s.songid = r.songid " +
    "WHERE r.single = 1 AND r.show_date IN " + IN_SCOPE + ") " +
    "SELECT sh.showid, sh.showdate, sh.venueid, sh.venue, sh.city, sh.state, sh.tourname, " +
    "COUNT(si.id) AS songs, SUM(si.gap >= 50 AND s.debut <> sh.showdate) AS bustouts, SUM(s.debut = sh.showdate) AS debuts, " +
    "SUM(si.transition IN (2, 3)) AS segues, SUM(rl.ms >= 900000) AS jams15, " +
    "SUM(rl.ms >= 1200000) AS jams20, MAX(rl.ms) AS longest_ms, SUM(rl.ms) AS total_ms, " +
    "COUNT(rl.ms) AS timed, MAX(CASE WHEN rl.rn = 1 THEN rl.song END) AS longest_song, " +
    "GROUP_CONCAT(CASE WHEN si.gap >= 50 AND s.debut <> sh.showdate THEN s.song || '|' || si.gap END, ';') AS bustout_names, " +
    "GROUP_CONCAT(CASE WHEN s.debut = sh.showdate THEN s.song END, ';') AS debut_names " +
    "FROM shows sh JOIN setlist_items si ON si.showid = sh.showid JOIN songs s ON s.songid = si.songid " +
    "LEFT JOIN rl ON rl.songid = si.songid AND rl.show_date = sh.showdate " +
    "WHERE %SCOPE% AND " + PHISH + " GROUP BY sh.showid ORDER BY sh.showdate",
    ['tour', 'year', 'era']),

  'period/tops': period(
    "WITH rl AS MATERIALIZED (SELECT songid, show_date, ms FROM recorded_lengths WHERE single = 1), " +
    "ranked AS (SELECT songid, show_date, ms, RANK() OVER (PARTITION BY songid ORDER BY ms DESC) AS rnk, " +
    "COUNT(*) OVER (PARTITION BY songid) AS cnt FROM rl) " +
    "SELECT r.show_date, s.song, r.ms, r.rnk, r.cnt FROM ranked r JOIN songs s ON s.songid = r.songid " +
    "WHERE r.show_date IN " + IN_SCOPE + " AND r.rnk <= 5 AND r.cnt >= 10 ORDER BY r.show_date, r.rnk",
    ['tour', 'year', 'era']),

  // Most played in the period, with the rate to compare against everywhere.
  'period/songs': period(
    PHISH_DATES + "SELECT s.songid, s.song, s.artist, COUNT(DISTINCT sh.showid) AS here, s.times_played, " +
    SHOWS_SINCE_DEBUT + " FROM setlist_items si JOIN shows sh ON sh.showid = si.showid JOIN songs s ON s.songid = si.songid " +
    "WHERE %SCOPE% AND " + PHISH + " GROUP BY s.songid ORDER BY here DESC, s.times_played DESC LIMIT 300",
    ['tour', 'year', 'era']),

  // DEBUT_SHOW credits a debut to the show that played it, so the 1994 Fall
  // Tour no longer claims the parking-lot debuts of 11/19/94; DISTINCT keeps
  // a song played at both shows of a date from being listed twice.
  'period/debuts': period(
    "SELECT DISTINCT s.song, s.artist, s.debut, s.times_played FROM songs s JOIN shows sh ON sh.showdate = s.debut " +
    "WHERE %SCOPE% AND " + PHISH + " AND " + DEBUT_SHOW + " ORDER BY s.debut",
    ['tour', 'year', 'era']),

  // Every bustout, biggest gap first. Uncapped: era, year and tour pages all
  // list them in full (era 3.0 has 714), and the landing card's "and N more"
  // must land on a list as long as its count. Same rule as season/shows'
  // bustout_names (a gap of 50+, not the debut), which a test checks.
  'period/bustouts': period(
    "SELECT s.song, s.songid, si.gap, sh.showdate, sh.venue " +
    "FROM setlist_items si JOIN shows sh ON sh.showid = si.showid JOIN songs s ON s.songid = si.songid " +
    "WHERE %SCOPE% AND " + PHISH + " AND si.gap >= 50 AND s.debut <> sh.showdate ORDER BY si.gap DESC, sh.showdate",
    ['tour', 'year', 'era']),
});

// ---- server-side aggregation for the wide scopes ---------------------------
//
// A tour page fetches period/stats and period/tops as rows and reduces them in
// the browser with seasonStats(). At era scale that is 1,205 + 816 rows, about
// 81 KB gzipped, to produce a card of a dozen numbers. So the year and era
// scopes ask for the answer instead: period/summary is one row, period/firsts
// is the short list the card actually displays.
//
// This SQL must produce exactly what seasonStats() produces over the same
// shows. That is not an aspiration - tests/web-period-parity.test.js asserts
// it field by field against the real function, which is the only reason moving
// the arithmetic into SQL is safe.
//
// The tour scope keeps the row-based path: 124 shows is small, and it is the
// scope the parity test uses to check the rows themselves.
const PER_SHOW = (scope) => STATEMENTS['period/stats'][scope];

Object.assign(STATEMENTS, {
  'period/summary': period(
    "WITH per_show AS (" +
    "SELECT sh.showdate, COUNT(si.id) AS songs, SUM(si.transition IN (2, 3)) AS segues, " +
    "SUM(rl.ms >= 900000) AS jams15, SUM(rl.ms >= 1200000) AS jams20, MAX(rl.ms) AS longest_ms, " +
    "SUM(rl.ms) AS total_ms, COUNT(rl.ms) AS timed, " +
    "MAX(CASE WHEN rl.rn = 1 THEN rl.song END) AS longest_song " +
    "FROM shows sh JOIN setlist_items si ON si.showid = sh.showid JOIN songs s ON s.songid = si.songid " +
    "LEFT JOIN (SELECT r.songid, r.show_date, r.ms, s2.song, " +
    "ROW_NUMBER() OVER (PARTITION BY r.show_date ORDER BY r.ms DESC) AS rn " +
    "FROM recorded_lengths r JOIN songs s2 ON s2.songid = r.songid " +
    "WHERE r.single = 1 AND r.show_date IN " + IN_SCOPE + ") rl " +
    "ON rl.songid = si.songid AND rl.show_date = sh.showdate " +
    "WHERE %SCOPE% AND " + PHISH + " GROUP BY sh.showid), " +
    "ranked AS (SELECT songid, show_date, ms, RANK() OVER (PARTITION BY songid ORDER BY ms DESC) AS rnk, " +
    "COUNT(*) OVER (PARTITION BY songid) AS cnt FROM recorded_lengths WHERE single = 1) " +
    "SELECT COUNT(*) AS shows, " +
    "SUM(songs) * 1.0 / COUNT(*) AS songs_per_show, " +
    // seasonStats: sum(timed) ? sum(total_ms) / sum(timed) : 0
    "CASE WHEN SUM(timed) > 0 THEN SUM(total_ms) * 1.0 / SUM(timed) ELSE 0 END AS avg_ms, " +
    "SUM(jams15) * 1.0 / COUNT(*) AS jams15, " +
    "SUM(jams20) * 1.0 / COUNT(*) AS jams20, " +
    "SUM(segues) * 1.0 / COUNT(*) AS segues, " +
    "SUM(total_ms) * 1.0 / COUNT(*) AS music, " +
    // seasonStats sorts by longest_ms descending; JS sort is stable and the
    // rows arrive ordered by showdate, so a tie takes the earliest show.
    "(SELECT longest_ms FROM per_show WHERE longest_ms IS NOT NULL ORDER BY longest_ms DESC, showdate LIMIT 1) AS longest_ms, " +
    "(SELECT longest_song FROM per_show WHERE longest_ms IS NOT NULL ORDER BY longest_ms DESC, showdate LIMIT 1) AS longest_song, " +
    "(SELECT showdate FROM per_show WHERE longest_ms IS NOT NULL ORDER BY longest_ms DESC, showdate LIMIT 1) AS longest_date, " +
    "(SELECT COUNT(*) FROM ranked r WHERE r.show_date IN " + IN_SCOPE + " AND r.rnk <= 5 AND r.cnt >= 10) AS tops, " +
    "(SELECT COUNT(*) FROM ranked r WHERE r.show_date IN " + IN_SCOPE + " AND r.rnk = 1 AND r.cnt >= 10) AS firsts, " +
    // A few facts the era page's Notables block needs, so it can be brief
    // without fetching the 300-song and 633-debut lists behind them.
    "(SELECT COUNT(DISTINCT s.songid) FROM songs s JOIN shows sh ON sh.showdate = s.debut " +
    "WHERE %SCOPE% AND " + PHISH + " AND " + DEBUT_SHOW + ") AS debut_count, " +
    "(SELECT s.song FROM setlist_items si JOIN shows sh ON sh.showid = si.showid " +
    "JOIN songs s ON s.songid = si.songid WHERE %SCOPE% AND " + PHISH +
    " GROUP BY s.songid ORDER BY COUNT(*) DESC, s.song LIMIT 1) AS top_song, " +
    "(SELECT COUNT(*) FROM setlist_items si JOIN shows sh ON sh.showid = si.showid " +
    "WHERE %SCOPE% AND " + PHISH + " AND si.songid = (SELECT si2.songid FROM setlist_items si2 " +
    "JOIN shows sh ON sh.showid = si2.showid WHERE %SCOPE% AND " + PHISH +
    " GROUP BY si2.songid ORDER BY COUNT(*) DESC LIMIT 1)) AS top_song_plays " +
    "FROM per_show",
    ['year', 'era']),

  // The all-time-longest versions the card lists by name. Capped: the card
  // shows six and says "and N more", and N comes from summary.firsts.
  'period/firsts': period(
    "WITH ranked AS (SELECT songid, show_date, ms, RANK() OVER (PARTITION BY songid ORDER BY ms DESC) AS rnk, " +
    "COUNT(*) OVER (PARTITION BY songid) AS cnt FROM recorded_lengths WHERE single = 1) " +
    "SELECT r.show_date, s.song, r.ms, r.rnk, r.cnt FROM ranked r JOIN songs s ON s.songid = r.songid " +
    "WHERE r.show_date IN " + IN_SCOPE + " AND r.rnk = 1 AND r.cnt >= 10 " +
    "ORDER BY r.ms DESC LIMIT 20",
    ['year', 'era']),
});
void PER_SHOW;
// The year form only: an era is a third of all shows, where walking the
// setlists is the quicker way round (93 ms against 100).
STATEMENTS['period/summary'].year = showsFirst(STATEMENTS['period/summary'].year);

// The listings that hang off a year. Neither takes a scope variant: both are
// only ever asked about one year.
Object.assign(STATEMENTS, {
  // Tours that TOUCH the year, not those that start in it. Four tours cross a
  // New Year - all NYE runs, and their names already say so ("2010/2011 NYE
  // Run") - so each is listed under both years, with its full date range.
  //
  // tourid 61 is "Not Part of a Tour", a bucket of 46 shows spanning 1986 to
  // 2024. It is excluded here; its shows reach a year page through
  // year/untoured instead.
  'year/tours': "SELECT sh.tourid, sh.tourname, COUNT(*) AS shows, " +
    "MIN(sh.showdate) AS first_show, MAX(sh.showdate) AS last_show, " +
    "COUNT(DISTINCT sh.venueid) AS venues, " +
    "SUM(sh.showyear = :y) AS shows_this_year " +
    "FROM shows sh WHERE sh.tourid <> 61 AND sh.tourid IN " +
    "(SELECT x.tourid FROM shows x WHERE x.showyear = :y AND x.artist_name = 'Phish' AND x.exclude = 0) " +
    "AND " + PHISH + " GROUP BY sh.tourid ORDER BY first_show",

  // The year's untoured shows, for the year page to group into runs and
  // singles. Never labelled beyond the venue and the dates: naming them would
  // add taxonomy Phish.net's data does not carry.
  'year/untoured': "SELECT sh.showdate, sh.venueid, sh.venue, sh.city, sh.state, sh.permalink, " +
    "COUNT(si.id) AS songs, SUM(si.gap >= 50 AND s.debut <> sh.showdate) AS bustouts, SUM(s.debut = sh.showdate) AS debuts, " +
    "SUM(si.is_jamchart) AS jamcharts " +
    "FROM shows sh JOIN setlist_items si ON si.showid = sh.showid JOIN songs s ON s.songid = si.songid " +
    "WHERE sh.tourid = 61 AND sh.showyear = :y AND " + PHISH +
    " GROUP BY sh.showid ORDER BY sh.showdate",
});

// tourid -> tourname, so a page showing a tour's name can link to it.
//
// A separate endpoint rather than a column added to show/core, place/shows or
// season/shows: those three are transitioned statements the comparison harness
// proves unchanged, and adding a column to any of them would be a real
// difference for no reason. 118 rows, about 2 KB gzipped, fetched only by
// the pages that need it. Excludes tourid 61, which is not a tour.
Object.assign(STATEMENTS, {
  'catalog/tours': "SELECT sh.tourid, sh.tourname, COUNT(*) AS shows, " +
    "MIN(sh.showdate) AS first_show, MAX(sh.showdate) AS last_show " +
    "FROM shows sh WHERE sh.tourid <> 61 AND " + PHISH +
    " GROUP BY sh.tourid ORDER BY first_show",
});

// The years in an era, for its page to list. An era page does not list shows -
// era 1.0 holds 1,205 of them and listing them would defeat the drill-down the
// hierarchy exists for - so its years and its tours are how a reader gets down
// to one.
Object.assign(STATEMENTS, {
  'era/years': "SELECT sh.showyear AS year, COUNT(*) AS shows, " +
    "COUNT(DISTINCT sh.tourid) AS tours, COUNT(DISTINCT sh.venueid) AS venues, " +
    "MIN(sh.showdate) AS first_show, MAX(sh.showdate) AS last_show " +
    "FROM shows sh WHERE sh.showdate BETWEEN :from AND :to AND " + PHISH +
    " GROUP BY sh.showyear ORDER BY sh.showyear",

  // The era index, one row per era, in a single request.
  //
  // The ranges are interpolated from ERAS rather than bound. That is safe for
  // the same reason the PHISH constant above is safe: they are values this
  // codebase defines, never anything a request carries. A UNION with three
  // pairs of bound dates would be harder to read for no gain in safety.
  'eras/index': ERAS.map((e) =>
    "SELECT '" + e.name + "' AS name, COUNT(*) AS shows, " +
    "COUNT(DISTINCT sh.showyear) AS years, COUNT(DISTINCT sh.tourid) AS tours, " +
    "COUNT(DISTINCT sh.venueid) AS venues, " +
    "MIN(sh.showdate) AS first_show, MAX(sh.showdate) AS last_show " +
    "FROM shows sh WHERE sh.showdate BETWEEN '" + e.from + "' AND '" + e.to + "' AND " + PHISH
  ).join(' UNION ALL '),
});

// ---- the career, and what stood out in it ---------------------------------
//
// The /eras page opens with the whole career before narrowing to an era, and
// each era page carries the same "what stood out" lines for its own shows.
// One text, written with %SCOPE% like the period family: an era binds its
// dates, and the career substitutes a predicate that is always true.

// One row of superlatives over the shows in scope. Every part is a one-row
// CTE, LEFT JOINed so an empty part (a scope with no encore, say) leaves its
// columns null rather than dropping the row.
const NOTABLES =
  "WITH sc AS MATERIALIZED (SELECT sh.showid, sh.showdate, sh.venueid, sh.venue FROM shows sh WHERE %SCOPE% AND " + PHISH + "), " +
  "items AS MATERIALIZED (SELECT si.showid, si.songid, si.position, si.set_label, si.transition, si.gap, sc.showdate " +
  "FROM setlist_items si JOIN sc ON sc.showid = si.showid), " +
  "lens AS MATERIALIZED (SELECT r.songid, r.show_date, r.ms FROM recorded_lengths r WHERE r.single = 1 AND r.show_date IN (SELECT showdate FROM sc)), " +
  // Most played counts shows, as songs.times_played does, not appearances: a
  // song played twice in a night (a YEM split around a set) counts once.
  "top AS (SELECT s.song AS top_song, COUNT(DISTINCT i.showid) AS top_song_shows FROM items i JOIN songs s ON s.songid = i.songid " +
  "GROUP BY i.songid ORDER BY top_song_shows DESC, s.song LIMIT 1), " +
  // Spelled with si/sh so tests/web-bustouts.test.js sees the debut exclusion.
  "bust AS (SELECT s.song AS bust_song, si.gap AS bust_gap, sh.showdate AS bust_date " +
  "FROM setlist_items si JOIN sc sh ON sh.showid = si.showid JOIN songs s ON s.songid = si.songid " +
  "WHERE si.gap >= 50 AND s.debut <> sh.showdate ORDER BY si.gap DESC, sh.showdate LIMIT 1), " +
  // "Jam" is Phish.net's title for an untitled jam, and it holds three of the
  // five longest timed versions. The longest NAMED song is the line; the Jam
  // is reported beside it when it is longer.
  "longv AS (SELECT s.song AS long_song, l.ms AS long_ms, l.show_date AS long_date FROM lens l JOIN songs s ON s.songid = l.songid " +
  "WHERE s.song <> 'Jam' ORDER BY l.ms DESC, l.show_date LIMIT 1), " +
  "jamv AS (SELECT l.ms AS jam_ms, l.show_date AS jam_date FROM lens l JOIN songs s ON s.songid = l.songid " +
  "WHERE s.song = 'Jam' ORDER BY l.ms DESC, l.show_date LIMIT 1), " +
  "longshow AS (SELECT show_date AS longshow_date, SUM(ms) AS longshow_ms FROM lens GROUP BY show_date ORDER BY longshow_ms DESC, show_date LIMIT 1), " +
  "home AS (SELECT venueid AS home_venueid, COUNT(*) AS home_shows FROM sc GROUP BY venueid ORDER BY home_shows DESC, MIN(showdate) LIMIT 1), " +
  "seg AS (SELECT a.song AS seg_from, b.song AS seg_to, COUNT(*) AS seg_n FROM items x " +
  "JOIN setlist_items y ON y.showid = x.showid AND y.position = x.position + 1 " +
  "JOIN songs a ON a.songid = x.songid JOIN songs b ON b.songid = y.songid " +
  "WHERE x.transition IN (2, 3) GROUP BY x.songid, y.songid ORDER BY seg_n DESC, a.song LIMIT 1), " +
  "enc AS (SELECT s.song AS encore_song, COUNT(*) AS encore_n FROM items i JOIN songs s ON s.songid = i.songid " +
  "WHERE i.set_label IN ('e', 'e2', 'e3') GROUP BY i.songid ORDER BY encore_n DESC, s.song LIMIT 1), " +
  "opn AS (SELECT s.song AS opener_song, COUNT(*) AS opener_n FROM items i JOIN songs s ON s.songid = i.songid " +
  "WHERE i.position = 1 GROUP BY i.songid ORDER BY opener_n DESC, s.song LIMIT 1), " +
  // A run is the landing page's rule (assets/landing.js): consecutive shows
  // at one venue, with no other venue between them and no gap of more than
  // three days. That makes the Baker's Dozen one run of 13.
  "seq AS (SELECT showdate, venueid, CASE WHEN venueid = LAG(venueid) OVER w " +
  "AND julianday(showdate) - julianday(LAG(showdate) OVER w) <= 3 THEN 0 ELSE 1 END AS brk " +
  "FROM sc WINDOW w AS (ORDER BY showdate, showid)), " +
  "grp AS (SELECT showdate, venueid, SUM(brk) OVER (ORDER BY showdate ROWS UNBOUNDED PRECEDING) AS g FROM seq), " +
  "run AS (SELECT venueid AS run_venueid, MIN(showdate) AS run_first, MAX(showdate) AS run_last, COUNT(*) AS run_shows " +
  "FROM grp GROUP BY g ORDER BY run_shows DESC, run_first LIMIT 1) " +
  "SELECT top.*, bust.*, longv.*, jamv.*, longshow.*, " +
  "(SELECT COUNT(*) FROM items WHERE showdate = longshow.longshow_date) AS longshow_songs, " +
  "(SELECT venue FROM sc WHERE showdate = longshow.longshow_date LIMIT 1) AS longshow_venue, " +
  "home.*, (SELECT venue FROM sc WHERE venueid = home.home_venueid ORDER BY showdate DESC LIMIT 1) AS home_venue, " +
  "seg.*, enc.*, opn.*, run.*, (SELECT venue FROM sc WHERE venueid = run.run_venueid ORDER BY showdate DESC LIMIT 1) AS run_venue " +
  "FROM (SELECT 1) one LEFT JOIN top LEFT JOIN bust LEFT JOIN longv LEFT JOIN jamv LEFT JOIN longshow " +
  "LEFT JOIN home LEFT JOIN seg LEFT JOIN enc LEFT JOIN opn LEFT JOIN run";

Object.assign(STATEMENTS, {
  'period/notables': period(NOTABLES, ['era']),
  'career/notables': NOTABLES.split('%SCOPE%').join('1 = 1'),

  // The career in numbers. Tours exclude tourid 61, "Not Part of a Tour",
  // as catalog/tours does. us_states counts only US shows: the state column
  // also holds Canadian provinces and the like, 85 values in all.
  // One pass over each table rather than a subquery per number.
  'career/summary': "WITH sv AS (SELECT COUNT(*) AS shows, COUNT(DISTINCT sh.venueid) AS venues, " +
    "COUNT(DISTINCT sh.city || '|' || sh.state) AS cities, " +
    "COUNT(DISTINCT CASE WHEN sh.country = 'USA' THEN sh.state END) AS us_states, " +
    "COUNT(DISTINCT sh.country) AS countries, COUNT(DISTINCT sh.showyear) AS years, " +
    "COUNT(DISTINCT CASE WHEN sh.tourid <> 61 THEN sh.tourid END) AS tours, " +
    "MIN(sh.showdate) AS first_show, MAX(sh.showdate) AS last_show FROM shows sh WHERE " + PHISH + "), " +
    "it AS (SELECT COUNT(*) AS performances, COUNT(DISTINCT si.songid) AS songs, " +
    "COUNT(DISTINCT CASE WHEN " + IS_ORIGINAL + " THEN si.songid END) AS originals, " +
    "COUNT(DISTINCT CASE WHEN TRIM(COALESCE(s.artist, '')) <> '' AND NOT " + IS_ORIGINAL + " THEN si.songid END) AS covers, " +
    "SUM(si.transition IN (2, 3)) AS segues, SUM(si.is_jamchart) AS jamcharts, " +
    "COUNT(DISTINCT CASE WHEN s.times_played = 1 THEN si.songid END) AS one_and_done " +
    "FROM setlist_items si JOIN shows sh ON sh.showid = si.showid JOIN songs s ON s.songid = si.songid WHERE " + PHISH + "), " +
    "tm AS (SELECT COUNT(*) AS timed, SUM(r.ms) AS timed_ms FROM recorded_lengths r WHERE r.single = 1 AND r.show_date IN " +
    "(SELECT sh.showdate FROM shows sh WHERE " + PHISH + ")) " +
    "SELECT sv.*, it.*, tm.* FROM sv, it, tm",

  // The eras side by side, one row each, for the /eras comparison table. Like
  // eras/index the ranges are interpolated from ERAS, never from a request.
  // timed is how many versions the average length rests on: 2.0 has about
  // 1,100 against 1.0's 21,000, and the table says so.
  'eras/compare': ERAS.map((e) => {
    const inEra = "sh.showdate BETWEEN '" + e.from + "' AND '" + e.to + "' AND " + PHISH;
    return "SELECT '" + e.name + "' AS name, " +
      "(SELECT COUNT(*) FROM shows sh WHERE " + inEra + ") AS shows, " +
      "(SELECT COUNT(*) FROM setlist_items si JOIN shows sh ON sh.showid = si.showid WHERE " + inEra + ") * 1.0 / " +
      "(SELECT COUNT(*) FROM shows sh WHERE " + inEra + ") AS songs_per_show, " +
      "(SELECT AVG(r.ms) FROM recorded_lengths r WHERE r.single = 1 AND r.show_date IN (SELECT sh.showdate FROM shows sh WHERE " + inEra + ")) AS avg_ms, " +
      "(SELECT COUNT(*) FROM recorded_lengths r WHERE r.single = 1 AND r.show_date IN (SELECT sh.showdate FROM shows sh WHERE " + inEra + ")) AS timed, " +
      "(SELECT SUM(si.transition IN (2, 3)) FROM setlist_items si JOIN shows sh ON sh.showid = si.showid WHERE " + inEra + ") * 1.0 / " +
      "(SELECT COUNT(*) FROM shows sh WHERE " + inEra + ") AS segues_per_show, " +
      "(SELECT COUNT(DISTINCT s.songid) FROM songs s JOIN shows sh ON sh.showdate = s.debut WHERE " + inEra + " AND " + DEBUT_SHOW + ") AS debuts";
  }).join(' UNION ALL '),
});

// ---- browse pages ---------------------------------------------------------
//
// /browse/<kind> lists what the /eras career card counts, so each number there
// opens the things it counted. None takes a parameter: each is the whole list,
// and the page groups, sorts and filters it. Counted the same way as
// career/summary, so a list's length is the card's number.
Object.assign(STATEMENTS, {
  // Every year with shows. Tours exclude tourid 61, as everywhere.
  'browse/years': "SELECT sh.showyear AS year, COUNT(*) AS shows, " +
    "COUNT(DISTINCT CASE WHEN sh.tourid <> 61 THEN sh.tourid END) AS tours, " +
    "COUNT(DISTINCT sh.venueid) AS venues, MIN(sh.showdate) AS first_show, MAX(sh.showdate) AS last_show " +
    "FROM shows sh WHERE " + PHISH + " GROUP BY sh.showyear ORDER BY sh.showyear",

  // Every venue, with its country, so the page can group country > state >
  // city. The cities, states and countries pages are this list regrouped.
  // The name is the venue's latest, as catalog/venues names it.
  'browse/venues': "SELECT sh.venueid, " +
    "(SELECT x.venue FROM shows x WHERE x.venueid = sh.venueid AND x.artist_name = 'Phish' AND x.exclude = 0 ORDER BY x.showdate DESC LIMIT 1) AS venue, " +
    "MIN(sh.city) AS city, MIN(sh.state) AS state, MIN(sh.country) AS country, COUNT(*) AS shows, " +
    "MIN(sh.showdate) AS first_show, MAX(sh.showdate) AS last_show " +
    "FROM shows sh WHERE " + PHISH + " GROUP BY sh.venueid ORDER BY country, state, city, venue",

  // Every song Phish has played, as career/summary counts them: the songs
  // with a row in a Phish setlist. The page splits originals from covers with
  // isCover(), the same rule as IS_ORIGINAL above.
  'browse/songs': "SELECT s.songid, s.song, s.artist, s.times_played, s.debut, s.last_played, s.gap " +
    "FROM songs s WHERE s.songid IN (SELECT si.songid FROM setlist_items si JOIN shows sh ON sh.showid = si.showid WHERE " + PHISH + ") " +
    "ORDER BY s.song",

  // The songs played exactly once, with the one show. With MIN() the bare
  // sh.venue / sh.venueid come from the row holding that date (SQLite's
  // documented min/max bare-column rule).
  'browse/once': "SELECT s.songid, s.song, s.artist, MIN(sh.showdate) AS showdate, sh.venue, sh.venueid " +
    "FROM songs s JOIN setlist_items si ON si.songid = s.songid JOIN shows sh ON sh.showid = si.showid " +
    "WHERE " + PHISH + " AND s.times_played = 1 GROUP BY s.songid ORDER BY showdate, s.song",
});

module.exports = { PHISH, STATEMENTS, PERIOD_SCOPES, OWN_ARTISTS };
