const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const gitPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout?.trim();
const bash = process.platform === 'win32' ? path.resolve(gitPath, '../../../bin/bash.exe') : 'bash';

function fixture(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lesswatch-memory-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'bin'));
  fs.mkdirSync(path.join(root, 'sysctl'));
  fs.writeFileSync(path.join(root, 'fstab'), '# existing mount\n');
  // Redirect every host path into the fixture. Never touch real swap or fstab.
  const source = fs.readFileSync(path.join(__dirname, '../scripts/ensure-memory.sh'), 'utf8')
    .replaceAll('/.dockerenv', '/nonexistent-lesswatch-memory-test-container')
    .replaceAll('/var/lib/lesswatch', '/tmp/lesswatch-test-swap')
    .replaceAll('/tmp/lesswatch-test-swap', '${TEST_ROOT}/swap')
    .replaceAll('/etc/fstab', '"$TEST_ROOT/fstab"')
    .replaceAll('/etc/sysctl.d/90-lesswatch-memory.conf', '"$TEST_ROOT/sysctl/90-lesswatch-memory.conf"')
    .replace('install -d -m 0700 ${TEST_ROOT}/swap', 'install -d -m 0700 "$TEST_ROOT/swap"')
    .replace("'^${TEST_ROOT}/swap/swapfile[[:space:]]'", '"^$TEST_ROOT/swap/swapfile[[:space:]]"');
  fs.writeFileSync(path.join(root, 'memory.sh'), source);
  const mock = (name, body) => fs.writeFileSync(path.join(root, 'bin', name), '#!/usr/bin/env bash\n' + body + '\n', { mode: 0o755 });
  mock('id', 'echo "${FAKE_UID:-0}"');
  mock('systemd-detect-virt', '[ "${FAKE_CONTAINER:-0}" = 1 ]');
  mock('free', 'swap=0; [ ! -f "$TEST_ROOT/active" ] || swap=2048; printf "Mem: %s 0 0 0 0 0\\nSwap: %s 0 0\\n" "${FAKE_RAM:-3800}" "$swap"');
  mock('df', 'printf "Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/test 9000000 0 %s 0%% /\\n" "${FAKE_DISK:-6000000}"');
  mock('install', 'mkdir -p "${@: -1}"');
  mock('fallocate', 'echo fallocate >> "$TEST_ROOT/calls"');
  mock('mkswap', 'echo mkswap >> "$TEST_ROOT/calls"');
  mock('swapon', 'if [ "$1" = --show=NAME ]; then [ ! -f "$TEST_ROOT/active" ] || cat "$TEST_ROOT/active"; else printf "%s\\n" "$1" > "$TEST_ROOT/active"; echo swapon >> "$TEST_ROOT/calls"; fi');
  mock('sysctl', 'echo sysctl >> "$TEST_ROOT/calls"');
  return {
    root,
    run() {
      const result = spawnSync(bash, ['--noprofile', '--norc', '-c', 'if command -v cygpath >/dev/null 2>&1; then export PATH="$(cygpath -u "$TEST_ROOT/bin"):$PATH"; else export PATH="$TEST_ROOT/bin:$PATH"; fi; bash "$TEST_ROOT/memory.sh"'], {
        encoding: 'utf8', timeout: 10000,
        env: { ...process.env, CLOUD_SHELL: 'false', LESSWATCH_SKIP_SWAP: '0', TEST_ROOT: root.replaceAll('\\', '/'), ...extra }
      });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    }
  };
}

test('low-memory host gets persistent swap once; reruns preserve it', t => {
  const f = fixture(t);
  assert.match(f.run(), /Enabled 2 GiB/);
  const calls = fs.readFileSync(path.join(f.root, 'calls'), 'utf8');
  assert.match(calls, /fallocate\nmkswap\nswapon/);
  assert.match(f.run(), /Preserving existing swap/);
  assert.equal(fs.readFileSync(path.join(f.root, 'calls'), 'utf8').match(/mkswap/g).length, 1);
  assert.equal(fs.readFileSync(path.join(f.root, 'fstab'), 'utf8').match(/none swap/g).length, 1);
  assert.equal(fs.readFileSync(path.join(f.root, 'sysctl/90-lesswatch-memory.conf'), 'utf8'), 'vm.swappiness=10\n');
});

test('existing swap is never reformatted or replaced', t => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.root, 'active'), '/existing-swap\n');
  assert.match(f.run(), /Preserving existing swap/);
  assert.equal(fs.existsSync(path.join(f.root, 'swap')), false);
  assert.equal(fs.readFileSync(path.join(f.root, 'fstab'), 'utf8'), '# existing mount\n');
});

test('insufficient disk space leaves host files unchanged', t => {
  const f = fixture(t, { FAKE_DISK: '2000000' });
  assert.match(f.run(), /Not enough free disk/);
  assert.equal(fs.existsSync(path.join(f.root, 'swap')), false);
});

test('inactive swap files are preserved', t => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.root, 'swap'));
  fs.writeFileSync(path.join(f.root, 'swap/swapfile'), 'keep');
  assert.match(f.run(), /already exists/);
  assert.equal(fs.readFileSync(path.join(f.root, 'swap/swapfile'), 'utf8'), 'keep');
});

for (const extra of [{ FAKE_UID: '1000' }, { FAKE_CONTAINER: '1' }, { CLOUD_SHELL: 'true' }, { LESSWATCH_SKIP_SWAP: '1' }, { FAKE_RAM: '16000' }]) {
  test(`unsupported or opted-out host is unchanged: ${JSON.stringify(extra)}`, t => {
    const f = fixture(t, extra);
    f.run();
    assert.equal(fs.existsSync(path.join(f.root, 'calls')), false);
    assert.equal(fs.readFileSync(path.join(f.root, 'fstab'), 'utf8'), '# existing mount\n');
  });
}
