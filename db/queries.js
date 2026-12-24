'use strict';

function upsertSongs(db, songs) {
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO songs (songid, song, slug, artist, debut, last_played, times_played, gap, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(songid) DO UPDATE SET
      song = excluded.song,
      slug = excluded.slug,
      artist = excluded.artist,
      debut = excluded.debut,
      last_played = excluded.last_played,
      times_played = excluded.times_played,
      gap = excluded.gap,
      updated_at = excluded.updated_at
  `);
  db.exec('BEGIN');
  try {
    for (const s of songs) {
      stmt.run(s.songid, s.song, s.slug, s.artist, s.debut, s.last_played, s.times_played, s.gap, now);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function upsertSetlistRows(db, rows) {
  const showStmt = db.prepare(`
    INSERT INTO shows (showid, showdate, showyear, venueid, venueid_raw, venue, city, state, country, tourid, tourname, permalink, setlistnotes, artistid, artist_name, meta, exclude)
    VALUES (?, ?, ?, COALESCE((SELECT root FROM venues WHERE venueid = ?), ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(showid) DO UPDATE SET
      showdate = excluded.showdate,
      showyear = excluded.showyear,
      venueid = excluded.venueid,
      venueid_raw = excluded.venueid_raw,
      venue = excluded.venue,
      city = excluded.city,
      state = excluded.state,
      country = excluded.country,
      tourid = excluded.tourid,
      tourname = excluded.tourname,
      permalink = excluded.permalink,
      setlistnotes = excluded.setlistnotes,
      artistid = excluded.artistid,
      artist_name = excluded.artist_name,
      meta = excluded.meta,
      exclude = excluded.exclude
  `);
  const itemStmt = db.prepare(`
    INSERT INTO setlist_items (showid, songid, set_label, position, transition, trans_mark, is_original, is_jamchart, is_jam, is_reprise, jamchart_description, tracktime, gap, footnote)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(showid, position) DO UPDATE SET
      songid = excluded.songid,
      set_label = excluded.set_label,
      transition = excluded.transition,
      trans_mark = excluded.trans_mark,
      is_original = excluded.is_original,
      is_jamchart = excluded.is_jamchart,
      is_jam = excluded.is_jam,
      is_reprise = excluded.is_reprise,
      jamchart_description = excluded.jamchart_description,
      tracktime = excluded.tracktime,
      gap = excluded.gap,
      footnote = excluded.footnote
  `);

  db.exec('BEGIN');
  try {
    for (const row of rows) {
      showStmt.run(
        // venueid is Phish.net's alias root when the venues are known
        // (lib/venues.js); venueid_raw is always the id the setlist gave.
        row.showid, row.showdate, row.showyear, row.venueid, row.venueid, row.venueid, row.venue,
        row.city, row.state, row.country, row.tourid, row.tourname,
        row.permalink, row.setlistnotes, row.artistid, row.artist_name,
        row.meta ?? '', row.exclude ?? 0
      );
      itemStmt.run(
        row.showid, row.songid, row.set, row.position, row.transition,
        row.trans_mark, row.is_original, row.isjamchart,
        row.isjam ?? 0, row.isreprise ?? 0, row.jamchart_description ?? '',
        row.tracktime ?? '', row.gap, row.footnote
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

module.exports = { upsertSongs, upsertSetlistRows };
