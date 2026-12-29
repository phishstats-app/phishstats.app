// A show as plain text, for the show page's "Copy setlist" button.
//
// Dual-mode, like assets/length-notable.js: window.Phish in a browser,
// module.exports under Node. Load it after app.js.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) {
    root.Phish = root.Phish || {};
    root.Phish.setlistText = api.setlistText;
  }
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  function setName(label) {
    var s = String(label);
    return s === 'e' ? 'Encore' : /^e\d/.test(s) ? 'Encore ' + s.slice(1) : 'Set ' + s;
  }
  function tidy(text) {
    return String(text || '').replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{2,}/g, '\n').trim();
  }

  // core, rows: the show/core row and the show/setlist rows, in order.
  // opts.date: the date as it should read. opts.plain: a note's HTML to text.
  // The same footnote on several songs gets one number, as on phish.net.
  function setlistText(core, rows, opts) {
    var plain = opts.plain, notes = [], sets = [];
    rows.forEach(function (r) {
      var set = sets[sets.length - 1];
      if (!set || set.label !== r.set_label) { set = { label: r.set_label, text: '', join: '' }; sets.push(set); }
      var mark = String(r.trans_mark || '').trim(), foot = tidy(plain(r.footnote)), ref = '';
      if (foot) {
        if (notes.indexOf(foot) < 0) notes.push(foot);
        ref = ' [' + (notes.indexOf(foot) + 1) + ']';
      }
      set.text += set.join + r.song + ref;
      set.join = mark === '>' || mark === '->' ? ' ' + mark + ' ' : ', ';
      set.segue = mark === '>' || mark === '->' ? ' ' + mark : '';
    });
    var place = [core.venue, core.city, core.state].filter(Boolean).join(', ');
    var blocks = ['Phish, ' + opts.date + '\n' + place,
      sets.map(function (s) { return setName(s.label) + ': ' + s.text + s.segue; }).join('\n')];
    if (notes.length) blocks.push(notes.map(function (t, i) { return '[' + (i + 1) + '] ' + t.replace(/\n/g, ' '); }).join('\n'));
    var about = tidy(plain(core.setlistnotes));
    if (about) blocks.push('Notes: ' + about);
    if (core.permalink) blocks.push('Setlist from Phish.net: ' + core.permalink);
    return blocks.join('\n\n');
  }

  return { setlistText: setlistText };
});
