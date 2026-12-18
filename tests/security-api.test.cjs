const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { io } = require('socket.io-client');

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
function socketEvent(socket, event, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { socket.off(event, listener); reject(new Error(`${event} timed out`)); }, 5000);
    const listener = value => { if (!predicate(value)) return; clearTimeout(timeout); socket.off(event, listener); resolve(value); };
    socket.on(event, listener);
  });
}

test('isolated API enforces setup ownership, HTTP/socket sessions, file boundaries and revocation', { timeout: 40000 }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lesswatch-security-api-'));
  const data = path.join(root, 'data'), media = path.join(root, 'media');
  fs.mkdirSync(data); fs.mkdirSync(media);
  const portServer = net.createServer(); portServer.listen(0, '127.0.0.1'); await once(portServer, 'listening');
  const port = portServer.address().port; await new Promise(resolve => portServer.close(resolve));
  const voiceStub = net.createServer(socket => socket.end()); voiceStub.listen(0, '127.0.0.1'); await once(voiceStub, 'listening');
  const preload = path.join(root, 'no-external-processes.cjs');
  // Run the actual API with temporary state. External media tools are replaced
  // by deterministic fixtures; no production endpoint or shell is exercised.
  fs.writeFileSync(preload, `
    const cp=require('node:child_process'),fs=require('node:fs'),{EventEmitter}=require('node:events');
    const realNow=Date.now; Date.now=()=>realNow()+(fs.existsSync(process.env.FIXTURE_CLOCK)?8*24*60*60*1000:0);
    cp.execFile=(command,args,options,callback)=>{
      const done=typeof options==='function'?options:callback;
      fs.appendFileSync(process.env.COMMAND_RECORD,JSON.stringify({command,args})+'\\n');
      const child=new EventEmitter();child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.kill=()=>true;
      setImmediate(()=>{
        if(command==='aria2c') return done?.(Error('fixture: downloader disabled'));
        if(command==='ffprobe') return done?.(null,JSON.stringify({streams:[{codec_type:'video',codec_name:'h264'},{codec_type:'audio',codec_name:'aac',index:1}],format:{duration:'1'}}),'');
        if(command==='ffmpeg') fs.writeFileSync(args.at(-1),'fixture-output');
        done?.(null,'','');child.emit('close',0);
      });return child;
    };
    cp.spawn=()=>{throw Error('Unexpected external process in API fixture')};
  `);
  const commands = path.join(root, 'commands.jsonl');
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['--require', preload, path.resolve(__dirname, '../server.js')], {
    cwd: root, env: { ...process.env, NODE_ENV: 'test', PORT: String(port), DATA_DIR: data, DOWNLOADS_DIR: media,
      DOCKER_SOCKET: path.join(root, 'no-docker.sock'), LIVEKIT_URL: `ws://127.0.0.1:${voiceStub.address().port}`,
      LIVEKIT_API_KEY: 'fixture', LIVEKIT_API_SECRET: 'fixture-key-used-only-in-this-test', VAULT_SECRET: 'fixture-vault', COMMAND_RECORD: commands, FIXTURE_CLOCK: path.join(root, 'advance-clock') },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let output = ''; child.stdout.on('data', chunk => { output += chunk; }); child.stderr.on('data', chunk => { output += chunk; });
  const sockets = [];
  t.after(async () => {
    sockets.forEach(socket => socket.disconnect());
    if (child.exitCode === null) { const exited = once(child, 'exit'); child.kill(); await exited; }
    await new Promise(resolve => voiceStub.close(resolve));
    assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(root, { recursive: true, force: true });
  });
  let ready = false;
  for (let attempt = 0; attempt < 300; attempt++) {
    if (child.exitCode !== null) throw new Error(output);
    try { if ((await fetch(`${base}/api/health`)).ok) { ready = true; break; } } catch {}
    await delay(50);
  }
  assert.ok(ready, output || `API did not start (pid ${child.pid}, exit ${child.exitCode}).`);
  const request = (route, token, body, headers = {}) => fetch(base + route, {
    method: body === undefined ? 'GET' : 'POST', headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  for (const route of ['/api/library', '/api/downloads/active', '/api/rooms', '/api/system/diagnostics', '/neko/']) {
    assert.equal((await request(route)).status, 401, route);
  }
  assert.equal((await request('/api/media/resolve', null, { url: 'invalid' })).status, 401);
  const setup = { adminName: 'Test admin', adminEmail: 'admin@fixture.test', adminPassword: 'fixture-password',
    quickLoginMode: 'passwordless', allowPublicSignup: false, modules: { neko: false, downloader: false, mediaStudio: false, livekit: true } };
  assert.equal((await request('/api/setup/complete', null, setup)).status, 403);
  const setupKey = fs.readFileSync(path.join(data, '.setup-token'), 'utf8');
  const setupResponse = await request('/api/setup/complete', null, { ...setup, setupToken: setupKey });
  assert.equal(setupResponse.status, 200);
  const owner = await setupResponse.json();
  assert.ok(owner.token); assert.equal(fs.existsSync(path.join(data, '.setup-token')), false);
  const cookie = setupResponse.headers.get('set-cookie').split(';')[0];
  assert.match(setupResponse.headers.get('set-cookie'), /HttpOnly/i);
  assert.match(setupResponse.headers.get('set-cookie'), /SameSite=Lax/i);
  assert.equal((await request('/api/auth/quick-login', null, { userId: owner.user.id })).status, 403);
  assert.equal((await request('/api/library', null, undefined, { Cookie: cookie })).status, 200);
  assert.equal((await request('/api/library', null, undefined, { Cookie: cookie, Origin: 'https://foreign.example' })).status, 403);
  assert.equal((await request('/api/library?token=' + owner.token)).status, 401);
  assert.equal((await request('/neko/lesswatch-receiver.js', 'neko-viewer-token', undefined, { Cookie: cookie })).status, 200);
  assert.equal((await request('/neko/lesswatch-receiver.js', 'neko-viewer-token')).status, 401);
  assert.equal((await request('/neko/lesswatch-receiver.js', 'neko-viewer-token', undefined, { Cookie: cookie, Origin: 'https://foreign.example' })).status, 401);
  assert.equal((await request('/api/library', 'neko-viewer-token', undefined, { Cookie: cookie })).status, 401);

  const created = await request('/api/admin/users', owner.token, { name: 'Test member', email: 'member@fixture.test', password: 'fixture-member-password', role: 'member' });
  assert.equal(created.status, 200);
  const login = await request('/api/auth/login', null, { email: 'member@fixture.test', password: 'fixture-member-password' });
  assert.equal(login.status, 200); const member = await login.json();
  assert.equal((await request('/api/admin/overview', member.token)).status, 403);

  const guest = io(base, { path: '/api/v1/sync', transports: ['websocket'], autoConnect: false, reconnection: false }); sockets.push(guest);
  const guestDenied = socketEvent(guest, 'connect_error'); guest.connect();
  assert.match((await guestDenied).message, /Authentication/);
  const connect = async (token, room) => {
    const socket = io(base, { path: '/api/v1/sync', transports: ['websocket'], auth: { token }, autoConnect: false, reconnection: false });
    sockets.push(socket); const connected = socketEvent(socket, 'connect'); socket.connect(); await connected;
    const state = socketEvent(socket, 'room:initial_state'); socket.emit('room:join', { roomId: room, username: 'ignored-client-name' });
    return { socket, state: await state };
  };
  const a = await connect(owner.token, 'fixture_room');
  assert.equal(a.state.currentUser.username, 'Test admin');
  const b = await connect(member.token, 'fixture_room');
  assert.equal(b.state.users.length, 2);
  const chat = socketEvent(b.socket, 'chat:new_message', message => message.text === 'Authenticated fixture message'); a.socket.emit('chat:send_message', { text: 'Authenticated fixture message' });
  assert.equal((await chat).text, 'Authenticated fixture message');
  const otherRoom = await connect(member.token, 'other_fixture_room');
  let crossed = false; otherRoom.socket.on('voice:signal', () => { crossed = true; });
  a.socket.emit('voice:signal', { targetPeerId: otherRoom.socket.id, signalData: { requestOffer: true } });
  await delay(80); assert.equal(crossed, false);
  const voice = await request('/api/livekit/token', owner.token, { roomId: 'fixture_room', identity: a.socket.id });
  assert.ok((await voice.json()).token);
  assert.equal((await request('/api/livekit/token', owner.token, { roomId: 'fixture_room', identity: b.socket.id })).status, 403);

  const anonymousUpload = new FormData(); anonymousUpload.append('mediaFile', new Blob(['fixture']), 'example.mp4');
  assert.equal((await fetch(base + '/api/media/upload', { method: 'POST', body: anonymousUpload })).status, 401);
  const validUpload = new FormData(); validUpload.append('mediaFile', new Blob(['fixture']), 'example.mp4'); validUpload.append('folder', 'group');
  const uploaded = await fetch(base + '/api/media/upload', { method: 'POST', body: validUpload, headers: { Cookie: cookie } });
  assert.equal(uploaded.status, 200); assert.equal((await uploaded.json()).relativePath, 'group/example.mp4');
  assert.equal(fs.readFileSync(path.join(media, 'group/example.mp4'), 'utf8'), 'fixture');
  const rejectedUpload = new FormData(); rejectedUpload.append('mediaFile', new Blob(['fixture']), 'outside.mp4'); rejectedUpload.append('folder', '../outside');
  assert.equal((await fetch(base + '/api/media/upload', { method: 'POST', body: rejectedUpload, headers: { Cookie: cookie } })).status, 400);
  assert.equal(fs.existsSync(path.join(root, 'outside')), false);
  const badChunk = new FormData(); badChunk.append('uploadId', 'example'); badChunk.append('chunkIndex', '../invalid'); badChunk.append('totalChunks', '1'); badChunk.append('chunk', new Blob(['fixture']), 'chunk');
  assert.ok((await fetch(base + '/api/media/upload/chunk', { method: 'POST', body: badChunk, headers: { Cookie: cookie } })).status >= 400);

  const mediaName = "movie 'edition'.mp4"; fs.writeFileSync(path.join(media, mediaName), 'fixture-media');
  const info = await request('/api/media/info/' + encodeURIComponent(mediaName), owner.token);
  assert.equal(info.status, 200); assert.equal((await info.json()).videoCodec, 'h264');
  const invocations = fs.readFileSync(commands, 'utf8').trim().split('\n').map(JSON.parse);
  const probe = invocations.find(call => call.command === 'ffprobe');
  assert.equal(probe.args.at(-1), path.join(media, mediaName));
  assert.ok(probe.args.includes('-protocol_whitelist'));
  const ranged = await request('/api/media/stream/' + encodeURIComponent(mediaName), null, undefined, { Cookie: cookie, Range: 'bytes=0-3' });
  assert.equal(ranged.status, 206); assert.equal(await ranged.text(), 'fixt');
  const invalidFolder = await request('/api/library?folder=' + encodeURIComponent('../outside'), owner.token);
  assert.equal(invalidFolder.status, 400);

  const disconnected = socketEvent(b.socket, 'disconnect');
  await request('/api/auth/logout', null, {}, { Cookie: login.headers.get('set-cookie').split(';')[0] });
  await disconnected;
  assert.equal((await request('/api/library', member.token)).status, 401);
  assert.equal((await request('/api/auth/login', null, { email: 'invalid', password: 'x'.repeat(1025) })).status, 400);
  for (let attempt = 0; attempt < 21; attempt++) {
    const response = await request('/api/auth/login', null, { email: 'rate-fixture', password: 'invalid' });
    if (attempt === 20) assert.equal(response.status, 429);
  }
  fs.writeFileSync(path.join(root, 'advance-clock'), 'expire fixture sessions');
  assert.equal((await request('/api/library', owner.token)).status, 401);
  const expired = io(base, { path: '/api/v1/sync', transports: ['websocket'], auth: { token: owner.token }, autoConnect: false, reconnection: false });
  sockets.push(expired); const expiryDenied = socketEvent(expired, 'connect_error'); expired.connect();
  assert.match((await expiryDenied).message, /Authentication/);
});
