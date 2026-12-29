'use strict';
// Starts a server on a random port that fetch will use. fetch refuses a fixed
// list of ports ("bad port"), the highest of them 10080. Asking the system for
// a free port is not enough: Windows can be set to hand them out from 1024 up,
// roughly in order, so asking again gives the next low one.
const HIGHEST_REFUSED = 10080;
const LOW = 20000, HIGH = 60000;
// Taken, or (Windows) in a range the system has reserved.
const TRY_ANOTHER = new Set(['EADDRINUSE', 'EACCES']);

const randomPort = () => LOW + Math.floor(Math.random() * (HIGH - LOW));

async function listen(server, host = '127.0.0.1', pick = randomPort) {
  for (let i = 0; i < 100; i++) {
    const port = pick();
    const err = await new Promise((resolve) => {
      const failed = (e) => { server.removeListener('listening', ready); resolve(e); };
      const ready = () => { server.removeListener('error', failed); resolve(null); };
      server.once('error', failed);
      server.once('listening', ready);
      server.listen(port, host);
    });
    if (!err) return port;
    if (!TRY_ANOTHER.has(err.code)) throw err;
  }
  throw new Error('no free port found');
}

module.exports = { listen, HIGHEST_REFUSED, LOW };
