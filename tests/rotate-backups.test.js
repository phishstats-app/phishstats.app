'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { serverOf, plan, lastSlotAfter, cli, parseArgs, main } = require('../scripts/rotate-backups');

const DAY = 24 * 60 * 60 * 1000;
// Sunday 2026-10-25 13:00 UTC, the workflow's slot before the 10-26 run.
const SUNDAY = Date.parse('2026-10-25T13:00:00Z');

// The shape `oci bv boot-volume-backup list` prints. Server names are made up;
// the second has the "restored" volume name a server gets after a restore.
function auto(server, day, { state = 'AVAILABLE', suffix = '', id } = {}) {
  const vol = server === 'web-b' ? 'Boot Volume, restored 2026-09-15' : 'Boot Volume';
  return {
    'display-name': `Auto-backup for ${server} (${vol}) via policy: weekly on ${day} 13:00:00${suffix}`,
    'lifecycle-state': state,
    'source-type': 'SCHEDULED',
    'time-created': `${day}T13:03:06.000000+00:00`,
    id: id || `backup-${server}-${day}`,
  };
}
function manual(name, day) {
  return { 'display-name': name, 'lifecycle-state': 'AVAILABLE', 'source-type': 'MANUAL', 'time-created': `${day}T14:00:00+00:00`, id: `manual-${day}` };
}

function run(backups, argv = ['--compartment-id', 'c'], now = SUNDAY, { failRemove = false } = {}) {
  const removed = [];
  const lines = [];
  const client = {
    list: () => backups,
    remove: (id) => { if (failRemove) throw new Error('oci bv boot-volume-backup failed: NotAuthorizedOrNotFound'); removed.push(id); },
  };
  const code = main(argv, { client, now, out: (l) => lines.push(l) });
  return { code, removed, lines };
}

test('a scheduled backup belongs to the server named before its boot volume label', () => {
  assert.equal(serverOf('Auto-backup for web-a (Boot Volume) via policy: weekly on 2026-10-12 13:00:00'), 'web-a');
  assert.equal(serverOf('Auto-backup for web-b (Boot Volume, restored 2026-09-15) via policy: weekly on 2026-10-12 13:00:00'), 'web-b');
  assert.equal(serverOf('Auto-backup for web-a (Boot Volume) via policy: weekly on 2026-10-12 13:00:00 - Quota exceeded'), 'web-a');
  assert.equal(serverOf('web-a manual 2026-10-12'), null, 'a manual backup is not a scheduled one');
  assert.equal(serverOf(''), null);
});

test('the steady state: each server\'s older backup goes and the run fits at four', () => {
  const { code, removed, lines } = run([
    auto('web-a', '2026-10-12'), auto('web-b', '2026-10-12'),
    auto('web-a', '2026-10-19'), auto('web-b', '2026-10-19'),
  ]);
  assert.equal(code, 0);
  assert.deepEqual(removed.sort(), ['backup-web-a-2026-10-12', 'backup-web-b-2026-10-12']);
  assert.ok(lines.includes('after rotation: 2 held; the next run needs 4 of 5'));
});

test('a server whose last run failed keeps the one backup it has', () => {
  // 2026-10-12 replayed: one server's run failed "Quota exceeded".
  const { code, removed } = run([
    auto('web-a', '2026-10-05'), auto('web-b', '2026-10-05'), auto('web-b', '2026-10-12'),
    auto('web-a', '2026-10-12', { state: 'TERMINATED', suffix: ' - Quota exceeded' }),
  ], undefined, Date.parse('2026-10-18T13:00:00Z'));
  assert.equal(code, 0);
  assert.deepEqual(removed, ['backup-web-b-2026-10-05']);
});

test('a server with no backup is noted, and still counted for the run', () => {
  const { code, removed, lines } = run([auto('web-b', '2026-10-19')]);
  assert.equal(code, 0);
  assert.deepEqual(removed, []);
  assert.ok(lines.includes('note: 1 server(s) have no scheduled backup'));
  assert.ok(lines.includes('after rotation: 1 held; the next run needs 3 of 5'));
});

test('three held for one server: all but the newest go', () => {
  const { removed } = run(['2026-10-05', '2026-10-12', '2026-10-19'].map((d) => auto('web-a', d)));
  assert.deepEqual(removed.sort(), ['backup-web-a-2026-10-05', 'backup-web-a-2026-10-12']);
});

test('nothing under seven days old is deleted', () => {
  const { code, removed, lines } = run([auto('web-a', '2026-10-19'), auto('web-a', '2026-10-20', { id: 'newer' })]);
  assert.deepEqual(removed, []);
  assert.ok(lines.some((l) => l.includes('under seven days old')));
  assert.equal(code, 0, 'two held + two new is four');
});

test('manual and FAULTY backups are reported, never deleted', () => {
  const { code, removed, lines } = run([
    auto('web-a', '2026-10-12'), auto('web-a', '2026-10-19'), auto('web-b', '2026-10-19'),
    manual('web-a manual 2026-10-20', '2026-10-20'),
    auto('web-b', '2026-10-12', { state: 'FAULTY', suffix: ' - Quota exceeded' }),
  ]);
  assert.deepEqual(removed, ['backup-web-a-2026-10-12']);
  assert.ok(lines.some((l) => l.startsWith('note: manual backup held, left alone: web-a manual 2026-10-20')));
  assert.ok(lines.some((l) => l.startsWith('note: FAULTY backup')));
  assert.equal(code, 0, 'two scheduled + one manual + two new is five: it fits, just');
});

test('a run that still will not fit fails the job', () => {
  const { code, removed, lines } = run([
    auto('web-a', '2026-10-19'), auto('web-b', '2026-10-19'),
    manual('web-a manual x', '2026-10-20'), manual('web-b manual y', '2026-10-21'),
  ]);
  assert.equal(code, 2);
  assert.deepEqual(removed, []);
  assert.match(lines.at(-1), /^error: the next run will not fit \(6\/5\)/);
});

// An extra pair taken the day before Monday's: 2026-12-20 and 12-21 replayed.
const extraPair = () => [
  auto('web-a', '2026-12-20'), auto('web-b', '2026-12-20'),
  auto('web-a', '2026-12-21'), auto('web-b', '2026-12-21'),
];
test('an extra pair that Sunday\'s run will delete is not a failure on Thursday or Saturday', () => {
  for (const t of ['2026-12-24T23:28:00Z', '2026-12-26T19:17:00Z', '2026-12-27T12:00:00Z']) {
    const { code, removed, lines } = run(extraPair(), undefined, Date.parse(t));
    assert.equal(code, 0, t);
    assert.deepEqual(removed, [], 'still nothing under seven days old is deleted');
    assert.ok(lines.includes('after rotation: 4 held; the next run needs 6 of 5'));
    assert.equal(lines.filter((l) => l.startsWith("note: Sunday's run will delete: Auto-backup for web-")).length, 2);
    assert.equal(lines.at(-1), "not a failure: after Sunday's run the next run needs 4 of 5");
  }
  const sunday = run(extraPair(), undefined, Date.parse('2026-12-27T13:17:00Z'));
  assert.equal(sunday.code, 0);
  assert.deepEqual(sunday.removed.sort(), ['backup-web-a-2026-12-20', 'backup-web-b-2026-12-20']);
});

test('what Sunday\'s run cannot clear still fails on Thursday', () => {
  // Manual backups are never deleted, so no later run helps.
  const { code, lines } = run([
    auto('web-a', '2026-12-21'), auto('web-b', '2026-12-21'),
    manual('web-a manual x', '2026-12-22'), manual('web-b manual y', '2026-12-22'),
  ], undefined, Date.parse('2026-12-24T23:28:00Z'));
  assert.equal(code, 2);
  assert.match(lines.at(-1), /^error: the next run will not fit \(6\/5\)/);
  // Nor does it help a pair that is still too young on Sunday.
  const young = run([
    auto('web-a', '2026-12-21'), auto('web-b', '2026-12-21'),
    auto('web-a', '2026-12-22'), auto('web-b', '2026-12-22'),
  ], undefined, Date.parse('2026-12-26T19:17:00Z'));
  assert.equal(young.code, 2);
});

test('from Sunday\'s slot on, not fitting is a failure: no later run is counted on', () => {
  const pair = [
    auto('web-a', '2026-12-21'), auto('web-b', '2026-12-21'),
    auto('web-a', '2026-12-22'), auto('web-b', '2026-12-22'),
  ];
  for (const t of ['2026-12-27T13:17:00Z', '2026-12-28T07:17:00Z']) assert.equal(run(pair, undefined, Date.parse(t)).code, 2, t);
  const iso = (t) => new Date(lastSlotAfter(Date.parse(t))).toISOString();
  assert.equal(iso('2026-12-24T23:28:00Z'), '2026-12-27T13:17:00.000Z');
  assert.equal(iso('2026-12-28T12:59:00Z'), '2026-12-27T13:17:00.000Z');
  assert.equal(iso('2026-12-28T13:00:00Z'), '2027-01-03T13:17:00.000Z');
});

// The script counts on Sunday's slot and on Thursday's distance from Monday's
// backup; the slots themselves are set in the workflow.
test('the workflow runs when the script expects it to', () => {
  const root = path.join(__dirname, '..');
  // The public repository has it at the root; the private tree under public/.
  const file = ['.github', 'public/.github'].map((d) => path.join(root, d, 'workflows', 'backups.yml')).find((f) => fs.existsSync(f));
  assert.ok(file, 'backups.yml is in the tree');
  const crons = [...fs.readFileSync(file, 'utf8').matchAll(/^\s*- cron: '([^']+)'/gm)].map((m) => m[1]);
  assert.ok(crons.length > 0, 'the workflow has a schedule');
  // The week between two policy runs, Mondays at 13:00 UTC.
  const from = Date.parse('2026-12-21T13:00:00Z'), next = from + 7 * DAY;
  const slots = crons.map((cron) => {
    const m = /^(\d+) (\d+) \* \* ([0-6])$/.exec(cron);
    assert.ok(m, `a weekly slot at a fixed time: ${cron}`);
    let t = Date.parse('2026-12-20T00:00:00Z') + Number(m[3]) * DAY + (Number(m[2]) * 60 + Number(m[1])) * 60000;
    if (t < from) t += 7 * DAY;
    return t;
  }).sort((a, b) => a - b);
  const iso = (t) => new Date(t).toISOString();
  // Monday's own retry is not counted on: GitHub has started it after the backup.
  const counted = slots.filter((t) => new Date(t).getUTCDay() !== 1);
  assert.equal(iso(counted.at(-1)), iso(lastSlotAfter(from)), 'the last slot before the run');
  assert.ok(slots[0] - from > 3 * DAY, `the first slot is over three days after the backup, or it keeps both: ${iso(slots[0])}`);
  assert.ok(slots.at(-1) < next);
});

test('a dry run deletes nothing and says what it would delete', () => {
  const { code, removed, lines } = run([auto('web-a', '2026-10-12'), auto('web-a', '2026-10-19')], ['--compartment-id', 'c', '--dry-run']);
  assert.equal(code, 0);
  assert.deepEqual(removed, []);
  assert.ok(lines.some((l) => l.startsWith('would delete: Auto-backup for web-a')));
});

test('a failed delete throws, so the job fails', () => {
  assert.throws(() => run([auto('web-a', '2026-10-12'), auto('web-a', '2026-10-19')], undefined, SUNDAY, { failRemove: true }), /NotAuthorizedOrNotFound/);
});

test('the log names backups by name and date, never by resource id', () => {
  const { lines } = run([auto('web-a', '2026-10-12'), auto('web-a', '2026-10-19')]);
  assert.ok(lines.every((l) => !l.includes('backup-web-a')), 'the id stays out of the public run log');
});

test('the CLI is called with the config, the whole list, and a delete that waits', () => {
  const calls = [];
  const fake = (bin, args) => {
    calls.push([bin, ...args]);
    return { status: 0, stdout: args.includes('list') ? '{"data": []}' : '', stderr: '' };
  };
  const c = cli({ compartmentId: 'comp', configFile: '/tmp/cfg', run: fake, bin: 'oci' });
  assert.deepEqual(c.list(), []);
  c.remove('b1');
  assert.deepEqual(calls[0].slice(0, 3), ['oci', '--config-file', '/tmp/cfg']);
  assert.ok(calls[0].includes('--all'), 'without --all the list is one page');
  assert.ok(calls[1].includes('--force'));
  assert.equal(calls[1][calls[1].indexOf('--wait-for-state') + 1], 'TERMINATED');
});

test('an empty listing is no backups; a CLI error is reported without resource ids', () => {
  assert.deepEqual(cli({ compartmentId: 'c', run: () => ({ status: 0, stdout: '', stderr: '' }) }).list(), []);
  const id = `${'ocid'}1.bootvolumebackup.oc1.region.abc`;
  const failing = () => ({ status: 1, stdout: '', stderr: `ServiceError: NotAuthorizedOrNotFound for ${id}\nmore` });
  assert.throws(() => cli({ compartmentId: 'c', run: failing }).list(), (err) => {
    assert.match(err.message, /NotAuthorizedOrNotFound for <id>/);
    assert.ok(!err.message.includes(id));
    return true;
  });
});

test('arguments: the compartment is required, the server count is a positive integer', () => {
  assert.throws(() => parseArgs([]), /--compartment-id is required/);
  assert.throws(() => parseArgs(['--compartment-id', 'c', '--servers', '0']), /positive integer/);
  assert.throws(() => parseArgs(['--compartment-id', 'c', '--bogus']), /unknown argument/);
  assert.deepEqual(parseArgs(['--compartment-id', 'c', '--dry-run']), { servers: 2, dryRun: true, compartmentId: 'c' });
});

test('the plan alone: two pairs held midweek stay, and nothing more is needed yet', () => {
  const r = plan([auto('web-a', '2026-10-12'), auto('web-b', '2026-10-12'), auto('web-a', '2026-10-19'), auto('web-b', '2026-10-19')], { now: SUNDAY - 4 * DAY });
  assert.equal(r.deletions.length, 0);
  assert.equal(r.needed, 4);
});

test('a retry that starts after Monday\'s backup keeps last week\'s pair', () => {
  // 2026-11-09 replayed: the 07:17 UTC retry ran at 17:35, after the 13:00 backup.
  const late = Date.parse('2026-11-09T17:35:00Z');
  const { code, removed, lines } = run([
    auto('web-a', '2026-11-02'), auto('web-b', '2026-11-02'),
    auto('web-a', '2026-11-09'), auto('web-b', '2026-11-09'),
  ], undefined, late);
  assert.equal(code, 0);
  assert.deepEqual(removed, []);
  assert.equal(lines.filter((l) => l.includes("this week's backup is taken, last week's kept")).length, 2);
  assert.ok(lines.includes('after rotation: 4 held; the next run needs 4 of 5'));
});

test('a late retry still clears a third, older backup', () => {
  const late = Date.parse('2026-11-09T17:35:00Z');
  const { removed } = run([
    auto('web-a', '2026-10-26'), auto('web-a', '2026-11-02'), auto('web-a', '2026-11-09'),
    auto('web-b', '2026-11-02'), auto('web-b', '2026-11-09'),
  ], undefined, late);
  assert.deepEqual(removed, ['backup-web-a-2026-10-26']);
});

test('the Thursday slot, started on time, already rotates: the newest is over three days old', () => {
  const thursday = Date.parse('2026-11-05T19:17:00Z');
  const { removed, code, lines } = run([
    auto('web-a', '2026-10-26'), auto('web-b', '2026-10-26'),
    auto('web-a', '2026-11-02'), auto('web-b', '2026-11-02'),
  ], undefined, thursday);
  assert.deepEqual(removed.sort(), ['backup-web-a-2026-10-26', 'backup-web-b-2026-10-26']);
  assert.equal(code, 0);
  assert.ok(lines.includes('after rotation: 2 held; the next run needs 4 of 5'));
});

test('a Monday retry that GitHub starts two days late still keeps last week\'s pair', () => {
  const wednesday = Date.parse('2026-11-11T12:00:00Z');
  const { removed, lines } = run([
    auto('web-a', '2026-11-02'), auto('web-b', '2026-11-02'),
    auto('web-a', '2026-11-09'), auto('web-b', '2026-11-09'),
  ], undefined, wednesday);
  assert.deepEqual(removed, []);
  assert.equal(lines.filter((l) => l.includes("this week's backup is taken, last week's kept")).length, 2);
});

test('the Saturday retry rotates when Thursday\'s run never happened', () => {
  const saturday = Date.parse('2026-11-07T19:17:00Z');
  const { removed, code } = run([
    auto('web-a', '2026-10-26'), auto('web-b', '2026-10-26'),
    auto('web-a', '2026-11-02'), auto('web-b', '2026-11-02'),
  ], undefined, saturday);
  assert.deepEqual(removed.sort(), ['backup-web-a-2026-10-26', 'backup-web-b-2026-10-26']);
  assert.equal(code, 0);
});

test('the Sunday slot, however late on Sunday, is not mistaken for a run after the backup', () => {
  const lateSunday = Date.parse('2026-11-08T23:50:00Z');
  const { removed } = run([
    auto('web-a', '2026-10-26'), auto('web-b', '2026-10-26'),
    auto('web-a', '2026-11-02'), auto('web-b', '2026-11-02'),
  ], undefined, lateSunday);
  assert.deepEqual(removed.sort(), ['backup-web-a-2026-10-26', 'backup-web-b-2026-10-26']);
});
