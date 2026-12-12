const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
const { Readable } = require('node:stream');
const ipaddr = require('ipaddr.js');
const net = require('node:net');

function publicAddress(address) {
  try {
    const ip = ipaddr.process(address);
    return ip.range() === 'unicast' && (ip.kind() === 'ipv4' || (ip.toByteArray()[0] & 0xe0) === 0x20);
  } catch { return false; }
}

async function resolvePublicUrl(value, lookup = dns.lookup) {
  let url;
  try { url = new URL(value); } catch { throw Object.assign(new Error('Invalid public media URL.'), { status: 400 }); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.href.length > 8192) {
    throw Object.assign(new Error('Only public HTTP(S) media URLs are allowed.'), { status: 400 });
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const records = await lookup(hostname, { all: true, verbatim: true });
  if (!records.length || records.some(record => !publicAddress(record.address))) {
    throw Object.assign(new Error('Private, local, and reserved network addresses are not allowed.'), { status: 400 });
  }
  return { url, records };
}

function requestPublic({ url, records }, options = {}) {
  return new Promise((resolve, reject) => {
    const transport = url.protocol === 'https:' ? https : http;
    const request = transport.request(url, {
      method: 'GET', headers: options.headers || {}, agent: false,
      // Pin the validated DNS answers for the connection. Re-resolving in
      // fetch() after a separate check would still permit DNS rebinding.
      lookup: (_hostname, lookupOptions, callback) => lookupOptions.all
        ? callback(null, records)
        : callback(null, records[0].address, records[0].family),
      timeout: 15000
    }, incoming => {
      const headers = new Headers();
      for (const [name, value] of Object.entries(incoming.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
      }
      resolve(new Response([204, 304].includes(incoming.statusCode) ? null : Readable.toWeb(incoming), { status: incoming.statusCode, headers }));
    });
    request.on('timeout', () => request.destroy(new Error('Upstream media request timed out.')));
    request.on('error', reject);
    request.end();
  });
}

async function fetchPublic(value, options = {}, { lookup = dns.lookup, request = requestPublic, redirects = 5 } = {}) {
  let target = value;
  for (let hop = 0; hop <= redirects; hop++) {
    const destination = await resolvePublicUrl(target, lookup);
    const response = await request(destination, options);
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location || hop === redirects) throw new Error('Invalid or excessive upstream redirects.');
    target = new URL(location, destination.url).href;
  }
}

async function readLimitedBody(response, maxBytes) {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks = []; let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw Object.assign(new Error('Upstream response is too large.'), { status: 413 });
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks);
  } finally { await reader.cancel().catch(() => {}); }
}

async function startPublicProxy({ lookup = dns.lookup } = {}) {
  const sockets = new Set();
  const proxy = http.createServer(async (req, res) => {
    try {
      const destination = await resolvePublicUrl(req.url, lookup);
      if (destination.url.protocol !== 'http:') throw new Error('Use CONNECT for HTTPS.');
      const headers = { ...req.headers, host: destination.url.host, connection: 'close' };
      delete headers['proxy-authorization']; delete headers['proxy-connection'];
      const upstream = http.request(destination.url, {
        method: req.method, headers, agent: false, timeout: 30000,
        lookup: (_name, options, callback) => options.all ? callback(null, destination.records) : callback(null, destination.records[0].address, destination.records[0].family)
      }, incoming => {
        res.writeHead(incoming.statusCode, incoming.headers); incoming.pipe(res);
        incoming.on('error', () => res.destroy());
      });
      upstream.on('timeout', () => upstream.destroy());
      upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      res.on('close', () => upstream.destroy());
      req.pipe(upstream);
    } catch { res.writeHead(403); res.end('Public network destinations only.'); }
  });
  proxy.on('connection', socket => {
    if (sockets.size >= 64) { socket.destroy(); return; }
    sockets.add(socket); socket.setTimeout(30000, () => socket.destroy());
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
  });
  proxy.on('connect', async (req, socket, head) => {
    try {
      const destination = await resolvePublicUrl(`https://${req.url}`, lookup);
      if (socket.destroyed) return;
      const upstream = net.connect({ host: destination.records[0].address, port: Number(destination.url.port) || 443 });
      upstream.setTimeout(30000, () => upstream.destroy());
      upstream.on('connect', () => {
        if (socket.destroyed) { upstream.destroy(); return; }
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        socket.pipe(upstream); upstream.pipe(socket);
      });
      upstream.on('error', () => socket.destroy());
      socket.on('close', () => upstream.destroy());
      upstream.on('close', () => socket.destroy());
    } catch { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); }
  });
  await new Promise((resolve, reject) => { proxy.once('error', reject); proxy.listen(0, '127.0.0.1', resolve); });
  proxy.unref();
  return { url: `http://127.0.0.1:${proxy.address().port}`, close: () => new Promise(resolve => {
    for (const socket of sockets) socket.destroy();
    proxy.close(resolve);
  }) };
}

module.exports = { publicAddress, resolvePublicUrl, fetchPublic, readLimitedBody, requestPublic, startPublicProxy };
