'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { listen, HIGHEST_REFUSED, LOW } = require('./helpers/listen');

const ok = () => http.createServer((_req, res) => res.end('ok'));
const close = (server) => new Promise((resolve) => server.close(resolve));

test('a taken port is passed over, and the server answers on the next', async () => {
  const first = ok(), second = ok();
  const taken = await listen(first);
  const picks = [taken, taken];
  try {
    const port = await listen(second, '127.0.0.1', () => picks.shift() || LOW + Math.floor(Math.random() * 40000));
    try {
      assert.notEqual(port, taken);
      assert.equal(picks.length, 0, 'the taken port was tried');
      assert.equal(second.address().port, port);
      assert.equal(await (await fetch(`http://127.0.0.1:${port}/`)).text(), 'ok');
      assert.equal(second.listenerCount('error'), 0, 'no listeners left behind');
    } finally { await close(second); }
  } finally { await close(first); }
});

test('any other failure to listen is thrown, not retried', async () => {
  let picks = 0;
  await assert.rejects(listen(ok(), '192.0.2.1', () => { picks++; return LOW; }), { code: 'EADDRNOTAVAIL' });
  assert.equal(picks, 1);
});

test('the ports picked are above every port fetch refuses', async () => {
  const cause = (port) => fetch(`http://127.0.0.1:${port}/`).then(() => 'answered', (e) => String(e.cause && e.cause.message));
  assert.equal(await cause(HIGHEST_REFUSED), 'bad port');
  assert.ok(LOW > HIGHEST_REFUSED);
});
