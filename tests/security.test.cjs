const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { resolveContainedPath, requestOriginAllowed, readSessionToken, readAppSessionToken, createAuthRateLimit, secretMatches } = require('../scripts/security.cjs');
const { publicAddress, resolvePublicUrl, fetchPublic, readLimitedBody, startPublicProxy } = require('../scripts/public-fetch.cjs');

test('file paths stay inside their root, including existing links and new files', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lesswatch-path-policy-'));
  t.after(() => {
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(root, { recursive: true, force: true });
  });
  const media = path.join(root, 'media'), outside = path.join(root, 'outside');
  fs.mkdirSync(media); fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'example.txt'), 'fixture');
  assert.equal(resolveContainedPath(media, 'folder/movie%20one.mp4'), path.join(media, 'folder/movie one.mp4'));
  for (const invalid of ['../outside/example.txt', '..\\outside\\example.txt', '/absolute/file', 'C:\\file', 'folder/../file', '%2e%2e/outside/file']) {
    assert.throws(() => resolveContainedPath(media, invalid), /inside|Invalid/);
  }
  fs.symlinkSync(outside, path.join(media, 'linked'), 'junction');
  assert.throws(() => resolveContainedPath(media, 'linked/example.txt'), /link/);
  assert.throws(() => resolveContainedPath(media, 'linked/new-file.txt'), /link/);
});

test('session cookies are never accepted from a foreign browser origin', () => {
  const req = { headers: { host: 'watch.example.com', 'x-forwarded-proto': 'https', cookie: 'lesswatch_session=example', origin: 'https://watch.example.com' } };
  assert.equal(readSessionToken(req), 'example');
  req.headers.origin = 'https://other.example.com';
  assert.equal(requestOriginAllowed(req), false);
  assert.equal(readSessionToken(req), '');
  req.headers.authorization = 'Bearer explicit-session';
  assert.equal(readSessionToken(req), 'explicit-session');
  assert.equal(requestOriginAllowed(req, true), true);
  delete req.headers.authorization; delete req.headers.cookie;
  req.query = { token: 'not-accepted-in-url' };
  assert.equal(readSessionToken(req), '');
});

test('Neko viewer credentials do not override the enclosing app session', () => {
  const req = { url: '/neko/api/whoami', headers: { host: 'watch.example.com', 'x-forwarded-proto': 'https', origin: 'https://watch.example.com', cookie: 'lesswatch_session=app-session', authorization: 'Bearer neko-session' } };
  assert.equal(readAppSessionToken(req), 'app-session');
  assert.equal(req.headers.authorization, 'Bearer neko-session');
  req.url = '/neko/api/login'; assert.equal(readAppSessionToken(req), 'app-session');
  req.url = '/neko/site.webmanifest'; assert.equal(readAppSessionToken(req), 'app-session');
  req.url = '/api/ws?token=viewer'; assert.equal(readAppSessionToken(req), 'app-session');
  req.url = '/api/library'; assert.equal(readAppSessionToken(req), 'neko-session');
  req.url = '/neko/api/whoami'; req.headers.origin = 'https://foreign.example';
  assert.equal(readAppSessionToken(req), 'neko-session');
  delete req.headers.authorization; assert.equal(readAppSessionToken(req), '');
});

test('login throttling expires and ignores forged forwarded IPs', () => {
  let time = 0;
  const limit = createAuthRateLimit({ limit: 2, windowMs: 100, now: () => time });
  const req = { body: { email: 'member' }, socket: { remoteAddress: 'fixture-peer' }, headers: {} };
  const res = { code: null, setHeader() {}, status(code) { this.code = code; return this; }, json() {} };
  let permitted = 0;
  for (let i = 0; i < 3; i++) { req.headers['x-forwarded-for'] = `different-${i}`; limit(req, res, () => permitted++); }
  assert.equal(permitted, 2); assert.equal(res.code, 429);
  time = 101; limit(req, res, () => permitted++); assert.equal(permitted, 3);
  assert.equal(secretMatches('same', 'same'), true);
  assert.equal(secretMatches('different', 'same'), false);
});

test('public destination policy excludes local, private, mapped and reserved addresses', async () => {
  for (const address of ['127.0.0.1', '10.0.0.1', '172.16.0.1', '192.168.1.1', '169.254.1.1', '0.0.0.0', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fe80::1']) assert.equal(publicAddress(address), false, address);
  assert.equal(publicAddress('8.8.8.8'), true);
  assert.equal(publicAddress('2606:4700:4700::1111'), true);
  await assert.rejects(resolvePublicUrl('file:///example'), /HTTP/);
  await assert.rejects(resolvePublicUrl('https://media.example', async () => [{ address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 }]), /Private/);
});

test('redirects are revalidated and the request receives pinned DNS answers', async () => {
  const calls = [];
  const lookup = async host => [{ address: host === 'private.example' ? '127.0.0.1' : '8.8.8.8', family: 4 }];
  const request = async destination => {
    calls.push(destination);
    return new Response(null, { status: 302, headers: { location: 'https://private.example/media' } });
  };
  await assert.rejects(fetchPublic('https://media.example/video', {}, { lookup, request }), /Private/);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].records, [{ address: '8.8.8.8', family: 4 }]);
  const response = await fetchPublic('https://media.example/file', {}, { lookup, request: async () => new Response('fixture') });
  assert.equal(await response.text(), 'fixture');
});

test('subtitle and manifest buffering is bounded', async () => {
  assert.equal((await readLimitedBody(new Response('small'), 10)).toString(), 'small');
  await assert.rejects(readLimitedBody(new Response('too much data'), 3), /too large/);
});

test('downloader egress proxy refuses private HTTP and HTTPS destinations without connecting upstream', async t => {
  let lookups = 0;
  const proxy = await startPublicProxy({ lookup: async () => { lookups++; return [{ address: '127.0.0.1', family: 4 }]; } });
  t.after(() => proxy.close());
  const address = new URL(proxy.url);
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ hostname: address.hostname, port: address.port, path: 'http://private.example/media' }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(status, 403);
  const connectStatus = await new Promise((resolve, reject) => {
    const req = http.request({ hostname: address.hostname, port: address.port, method: 'CONNECT', path: 'private.example:443' });
    req.on('connect', (res, socket) => { socket.destroy(); resolve(res.statusCode); });
    req.on('error', reject); req.end();
  });
  assert.equal(connectStatus, 403); assert.equal(lookups, 2);
});
