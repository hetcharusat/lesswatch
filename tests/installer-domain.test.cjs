const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const domainModule = import('../scripts/installer-domain.mjs');

test('saved domain is reused without asking or replacing it with a tunnel', async () => {
  const { selectInstallerDomain } = await domainModule;
  const domain = await selectInstallerDomain({ envContent: 'SECRET=keep\nCADDY_DOMAIN=watch.example.com\n',
    prompt() { throw Error('Must not prompt again'); } });
  assert.equal(domain, 'watch.example.com');
});

test('CLI domain survives environment loss during sudo and overrides previous domain', async () => {
  const { selectInstallerDomain } = await domainModule;
  for (const args of [['--domain', 'https://new.example.com/'], ['--domain=new.example.com']]) {
    assert.equal(await selectInstallerDomain({ args, environment: {}, envContent: 'CADDY_DOMAIN=old.example.com' }), 'new.example.com');
  }
});

test('explicit environment domain is supported and last saved value wins', async () => {
  const { selectInstallerDomain } = await domainModule;
  assert.equal(await selectInstallerDomain({ environment: { LESSWATCH_DOMAIN: 'watch.example.com' } }), 'watch.example.com');
  assert.equal(await selectInstallerDomain({ envContent: 'CADDY_DOMAIN=:80\nexport CADDY_DOMAIN="WATCH.EXAMPLE.COM"\n' }), 'watch.example.com');
});

test('new installations can choose domain or temporary access; noninteractive runs never block', async () => {
  const { selectInstallerDomain } = await domainModule;
  assert.equal(await selectInstallerDomain({ prompt: async () => 'watch.example.com' }), 'watch.example.com');
  assert.equal(await selectInstallerDomain({ envContent: 'CADDY_DOMAIN=:80', prompt: async () => '' }), '');
  assert.equal(await selectInstallerDomain(), '');
});

test('invalid or missing domain is rejected before it can reach Compose', async () => {
  const { selectInstallerDomain, normalizeInstallerDomain } = await domainModule;
  for (const value of ['$(touch bad).example.com', 'host.example.com/path', 'example.com:443', '*.example.com', '127.0.0.1', 'https://user@host.example.com', 'bad..example.com']) {
    assert.throws(() => normalizeInstallerDomain(value), /Use a domain/);
  }
  await assert.rejects(selectInstallerDomain({ args: ['--domain', '--real'] }), /requires a hostname/);
  await assert.rejects(selectInstallerDomain({ args: ['--domain='] }), /requires a hostname/);
});

test('domain persistence preserves secrets and remains stable across reruns', async () => {
  const { saveInstallerDomain } = await domainModule;
  const original = 'LIVEKIT_API_SECRET=unchanged\nVAULT_SECRET=keep\n';
  const saved = saveInstallerDomain(original, 'watch.example.com');
  assert.equal(saveInstallerDomain(saved, 'watch.example.com'), saved);
  assert.match(saved, /LIVEKIT_API_SECRET=unchanged\nVAULT_SECRET=keep/);
  assert.equal(saveInstallerDomain(original, ''), original);
  const updated = saveInstallerDomain(saved, 'new.example.com');
  assert.equal(updated.match(/CADDY_DOMAIN=/g).length, 1);
  assert.match(updated, /CADDY_DOMAIN=new.example.com/);
});

test('domain setup pulls and starts Caddy even without a tunnel, then verifies local and public HTTPS', async () => {
  const { startInstallerDomain } = await domainModule;
  const calls = [], checks = [];
  const url = await startInstallerDomain({ domain: 'watch.example.com',
    docker: async args => { calls.push(args); },
    probeLocal: async domain => checks.push(['local', domain]),
    probePublic: async url => checks.push(['public', url]) });
  assert.equal(url, 'https://watch.example.com');
  assert.deepEqual(calls[0], ['compose', '--profile', 'caddy', 'pull', 'caddy']);
  assert.ok(calls[1].includes('--no-deps'));
  assert.ok(calls[1].includes('--no-build'));
  assert.deepEqual(checks, [['local', 'watch.example.com'], ['public', url]]);
});

test('TLS is retried and domain is not marked ready until both checks pass', async () => {
  const { startInstallerDomain } = await domainModule;
  let time = 0, tries = 0, publicChecks = 0;
  const url = await startInstallerDomain({ domain: 'watch.example.com', docker: async () => {},
    probeLocal: async () => { if (++tries < 3) throw Error('certificate pending'); },
    probePublic: async () => { publicChecks++; }, now: () => time, sleep: async ms => { time += ms; }, retryMs: 5, timeoutMs: 100 });
  assert.equal(url, 'https://watch.example.com');
  assert.equal(tries, 3);
  assert.equal(publicChecks, 1);
});

test('wrong public routing or certificate failure fails setup instead of silently using a tunnel', async () => {
  const { startInstallerDomain } = await domainModule;
  for (const failure of ['local', 'public']) {
    let time = 0;
    await assert.rejects(startInstallerDomain({ domain: 'watch.example.com', docker: async () => {},
      probeLocal: async () => { if (failure === 'local') throw Error('TLS failed'); },
      probePublic: async () => { throw Error('DNS points elsewhere'); },
      now: () => time, sleep: async ms => { time += ms; }, retryMs: 5, timeoutMs: 10 }), /has not declared this domain live/);
  }
});

test('Docker failure is propagated; no-domain mode makes no Docker calls', async () => {
  const { startInstallerDomain } = await domainModule;
  await assert.rejects(startInstallerDomain({ domain: 'watch.example.com', docker: async () => { throw Error('pull failed'); } }), /pull failed/);
  assert.equal(await startInstallerDomain({ domain: '', docker: async () => { throw Error('Must not run'); } }), '');
});

for (const useSavedDomain of [false, true]) {
  test(`production installer includes domain HTTPS without creating a tunnel (${useSavedDomain ? 'saved config' : 'fresh --domain'})`, t => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'lesswatch-domain-flow-'));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    if (useSavedDomain) fs.writeFileSync(path.join(cwd, '.env'), 'CADDY_DOMAIN=watch.example.com\nLIVEKIT_API_SECRET=keep-existing-key\n');
    // Run the real installer in an isolated directory. Every process/network
    // boundary is intercepted before its imports; no Docker or host mutation.
    const preload = `
      import cp from 'node:child_process';
      import https from 'node:https';
      import fs from 'node:fs';
      import {EventEmitter} from 'node:events';
      import {syncBuiltinESMExports} from 'node:module';
      const record = (command,args=[]) => fs.appendFileSync('calls.jsonl',JSON.stringify([command,args])+'\\n');
      cp.exec = (command,options,callback) => {record(command);const done=typeof options==='function'?options:callback;setImmediate(()=>done?.(null,'13.233.173.1'));return new EventEmitter();};
      cp.execSync = command => {record(command);return 'fixture-image-id';};
      cp.execFile = (command,args,options,callback) => {record(command,args);setImmediate(()=>callback(null,'',''));return new EventEmitter();};
      cp.spawn = (command,args) => {
        record(command,args);
        const child=new EventEmitter(); child.stdout=new EventEmitter(); child.stderr=new EventEmitter(); child.kill=()=>true;
        setImmediate(()=>{child.emit('exit',0);child.emit('close',0)});return child;
      };
      https.get = (options,callback) => {
        record('https-local',[options.hostname,options.servername]);
        const request=new EventEmitter();request.destroy=error=>request.emit('error',error);
        setImmediate(()=>{const response=new EventEmitter();response.statusCode=200;callback(response);response.emit('data','{"ok":true,"status":"healthy"}');response.emit('end')});return request;
      };
      globalThis.fetch=async url=>{record('https-public',[url]);return {ok:true,json:async()=>({ok:true,status:'healthy'})}};
      syncBuiltinESMExports();
    `;
    const preloadPath = path.join(cwd, 'intercept.mjs');
    fs.writeFileSync(preloadPath, preload);
    const args = ['--import', pathToFileURL(preloadPath).href, path.resolve(__dirname, '../scripts/lesswatch-install-v2.mjs'), '--real'];
    if (!useSavedDomain) args.push('--domain', 'watch.example.com');
    const env = { ...process.env };
    for (const name of ['CLOUD_SHELL', 'DEVSHELL_PROJECT_ID', 'CADDY_DOMAIN', 'LESSWATCH_DOMAIN', 'LW_URL']) delete env[name];
    const result = spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    assert.match(result.stdout, /\[OK\].*https:\/\/watch.example.com/);
    const calls = fs.readFileSync(path.join(cwd, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(calls.some(([command,args]) => command === 'docker' && args.includes('caddy') && args.includes('up')));
    assert.ok(calls.some(([command]) => command === 'https-local'));
    assert.ok(calls.some(([command]) => command === 'https-public'));
    assert.ok(!calls.some(([command,args]) => command.includes('docker run') || args.includes('wt-tunnel')));
    const config = fs.readFileSync(path.join(cwd, '.env'), 'utf8');
    assert.match(config, /^CADDY_DOMAIN=watch.example.com$/m);
    if (useSavedDomain) assert.match(config, /LIVEKIT_API_SECRET=keep-existing-key/);
  });
}
