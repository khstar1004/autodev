'use strict';

const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');

/**
 * Local control channel for the `autodev` CLI.
 *
 * Newline-delimited JSON over a named pipe (Windows) or a unix socket. Both
 * are local-only and inherit filesystem/namespace permissions, so no auth is
 * layered on top — this never listens on TCP.
 */
function socketPath() {
  if (process.platform === 'win32') return '\\\\.\\pipe\\autodev-control';
  return path.join(os.tmpdir(), `autodev-${process.getuid ? process.getuid() : 'user'}.sock`);
}

function startControlServer(handle) {
  const p = socketPath();
  if (process.platform !== 'win32') {
    try {
      fs.unlinkSync(p);
    } catch {
      // No stale socket to clear.
    }
  }

  const server = net.createServer((sock) => {
    let buf = '';
    sock.on('data', async (chunk) => {
      buf += chunk.toString('utf8');
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!line.trim()) continue;
        let res;
        try {
          res = { ok: true, result: await handle(JSON.parse(line)) };
        } catch (e) {
          res = { ok: false, error: e.message };
        }
        sock.write(JSON.stringify(res) + '\n');
      }
    });
    sock.on('error', () => {
      // Client vanished mid-request; nothing to recover.
    });
  });

  server.on('error', (e) => console.error('[control] ', e.message));
  server.listen(p, () => console.log('[control] listening on', p));
  return server;
}

module.exports = { startControlServer, socketPath };
