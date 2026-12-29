// Exercise the actual request listener without opening a TCP port.
import { Readable, Writable } from 'node:stream';
import server from '../server.js';

export function request(url, options = {}) {
  const u = new URL(url, 'http://localhost');
  return new Promise((resolve, reject) => {
    const req = Object.assign(Readable.from(options.body ? [options.body] : []), {
      method: options.method || 'GET', url: u.pathname + u.search, headers: options.headers || {},
    });
    const chunks = [];
    const res = new Writable({
      write(chunk, encoding, done) { chunks.push(chunk); done(); },
    });
    res.writeHead = (status, headers) => Object.assign(res, { status, headers, headersSent: true });
    res.on('finish', () => resolve(new Response(Buffer.concat(chunks), res)));
    res.on('error', reject);
    server.emit('request', req, res);
  });
}
