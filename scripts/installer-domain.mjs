import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import https from 'node:https';

const execute = promisify(execFile);

export function normalizeInstallerDomain(value = '') {
  let domain = String(value).trim().replace(/^https?:\/\//i, '').replace(/\/$/, '').toLowerCase();
  if (!domain || domain === ':80') return '';
  if (domain.length > 253 || !/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain)) {
    throw new Error('Use a domain such as watch.example.com, without a path, port, or wildcard.');
  }
  return domain;
}

export async function selectInstallerDomain({ args = [], environment = {}, envContent = '', prompt } = {}) {
  const flagIndex = args.findIndex(arg => arg === '--domain' || arg.startsWith('--domain='));
  if (flagIndex >= 0) {
    const flag = args[flagIndex];
    const value = flag === '--domain' ? args[flagIndex + 1] : flag.slice('--domain='.length);
    if (!value || value.startsWith('--')) throw new Error('--domain requires a hostname, e.g. --domain watch.example.com');
    const domain = normalizeInstallerDomain(value);
    if (!domain) throw new Error('--domain requires a hostname.');
    return domain;
  }
  const saved = [...envContent.matchAll(/^\s*(?:export\s+)?CADDY_DOMAIN\s*=\s*([^\r\n]*)/gm)].at(-1)?.[1]?.trim().replace(/^(['"])(.*)\1$/, '$2');
  const domain = normalizeInstallerDomain(environment.LESSWATCH_DOMAIN || environment.CADDY_DOMAIN || saved || '');
  if (domain || !prompt) return domain;
  return normalizeInstallerDomain(await prompt('Domain for HTTPS (e.g. watch.example.com; Enter for a temporary tunnel): '));
}

export function saveInstallerDomain(content, domain) {
  domain = normalizeInstallerDomain(domain);
  if (!domain) return content;
  const pattern = /^\s*(?:export\s+)?CADDY_DOMAIN\s*=[^\r\n]*/gm;
  return pattern.test(content)
    ? content.replace(pattern, `CADDY_DOMAIN=${domain}`)
    : `${content.trimEnd()}\nCADDY_DOMAIN=${domain}\n`;
}

async function runDocker(args) {
  return execute('docker', args, { timeout: 300000, maxBuffer: 4 * 1024 * 1024, windowsHide: true });
}

// Check our own Caddy, with certificate validation and the correct TLS hostname.
// A healthy old server still referenced by cached DNS must not pass this check.
export function probeLocalDomain(domain) {
  return new Promise((resolve, reject) => {
    const request = https.get({ hostname: '127.0.0.1', port: 443, servername: domain,
      path: '/api/health', headers: { Host: domain }, timeout: 5000 }, response => {
      let body = '';
      response.on('data', chunk => { body += chunk; if (body.length > 65536) request.destroy(new Error('Unexpected health response.')); });
      response.on('error', reject);
      response.on('end', () => {
        try {
          const health = JSON.parse(body);
          if (response.statusCode !== 200 || health.ok !== true || health.status !== 'healthy') throw new Error('Domain returned an unhealthy application.');
          resolve();
        } catch (error) { reject(error); }
      });
    });
    request.on('timeout', () => request.destroy(new Error('Domain HTTPS check timed out.')));
    request.on('error', reject);
  });
}

async function probePublicDomain(url) {
  const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(5000), redirect: 'error', cache: 'no-store' });
  const health = await response.json();
  if (!response.ok || health.ok !== true || health.status !== 'healthy') throw new Error('Public domain did not return a healthy application.');
}

export async function startInstallerDomain({ domain, log = () => {}, docker = runDocker,
  probeLocal = probeLocalDomain, probePublic = probePublicDomain,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), now = Date.now,
  timeoutMs = 180000, retryMs = 2000 } = {}) {
  domain = normalizeInstallerDomain(domain);
  if (!domain) return '';
  const url = `https://${domain}`;
  log(`Configuring ${url}. DNS must point to this host and inbound TCP 80/443 must be allowed.`);
  for (const args of [
    ['compose', '--profile', 'caddy', 'pull', 'caddy'],
    ['compose', '--profile', 'caddy', 'up', '-d', '--no-build', '--no-deps', 'caddy']
  ]) {
    log(`$ docker ${args.join(' ')}`);
    const result = await docker(args);
    for (const line of `${result?.stdout || ''}\n${result?.stderr || ''}`.trim().split(/\r?\n/).filter(Boolean).slice(-15)) log(line);
  }
  const deadline = now() + timeoutMs;
  let lastError;
  do {
    try {
      await probeLocal(domain);
      await probePublic(url);
      log(`Domain HTTPS and application health verified: ${url}`);
      return url;
    } catch (error) { lastError = error; }
    if (now() >= deadline) break;
    log('Waiting for DNS routing and a valid HTTPS certificate; domain setup is not complete yet.');
    await sleep(retryMs);
  } while (now() < deadline);
  throw new Error(`Domain HTTPS is not ready for ${domain}. Check A/AAAA records, TCP 80/443 in the EC2 security group, and docker compose logs --tail=80 caddy. The installer has not declared this domain live. ${lastError?.message || ''}`);
}
