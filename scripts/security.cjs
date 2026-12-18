const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SESSION_COOKIE = 'lesswatch_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Local uploaded media must not activate playlist/network demuxers or resolve
// references to unrelated local files through concat/HLS/DASH manifests.
const MEDIA_INPUT_OPTIONS = Object.freeze(['-protocol_whitelist', 'file,pipe', '-format_whitelist',
  'matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,avi,mpeg,mpegts,ogg,mp3,wav,flac,aac,ac3,eac3,ass,srt,webvtt']);

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function resolveContainedPath(root, input = '') {
  if (typeof input !== 'string' || input.length > 4096) throw badRequest('Invalid file path.');
  let value;
  try { value = decodeURIComponent(input); } catch { throw badRequest('Invalid file path encoding.'); }
  value = value.replace(/\\/g, '/');
  if (/[\0-\x1f:]/.test(value) || path.posix.isAbsolute(value) || path.win32.isAbsolute(value) || value.split('/').some(part => part === '..' || part === '.upload_chunks')) {
    throw badRequest('File path must stay inside the media directory.');
  }
  const base = path.resolve(root);
  const target = path.resolve(base, value);
  const inside = (parent, child) => {
    const relative = path.relative(parent, child);
    return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
  };
  if (!inside(base, target)) throw badRequest('File path must stay inside the media directory.');
  // Check the nearest existing ancestor too, so writes through directory
  // symlinks/junctions receive the same protection as reads of existing files.
  if (fs.existsSync(base)) {
    let ancestor = target;
    while (!fs.existsSync(ancestor) && ancestor !== base) ancestor = path.dirname(ancestor);
    if (!inside(fs.realpathSync(base), fs.realpathSync(ancestor))) throw badRequest('File path leaves the media directory through a link.');
  }
  return target;
}

function requestOriginAllowed(req, explicitToken = false) {
  const origin = req.headers?.origin;
  if (!origin) return req.headers?.['sec-fetch-site'] !== 'cross-site' || explicitToken;
  if (explicitToken) return true;
  try {
    const parsed = new URL(origin);
    const protocol = req.socket?.encrypted || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' ? 'https:' : 'http:';
    return parsed.protocol === protocol && parsed.host === req.headers.host;
  } catch { return false; }
}

function readSessionToken(req) {
  const header = req.headers?.authorization || req.headers?.['x-auth-token'];
  if (header) return String(header).replace(/^Bearer\s+/i, '').trim();
  if (!requestOriginAllowed(req)) return '';
  const cookie = String(req.headers?.cookie || '').split(';').find(part => part.trim().startsWith(`${SESSION_COOKIE}=`));
  if (!cookie) return '';
  try { return decodeURIComponent(cookie.trim().slice(SESSION_COOKIE.length + 1)); } catch { return ''; }
}

function readAppSessionToken(req) {
  const route = String(req.originalUrl || req.url || req.path || '').split('?')[0];
  const nekoRequest = /^\/neko(?:\/|$)/.test(route) || /^\/(?:api\/)?ws(?:\/|$)/.test(route) || /^\/api\/(?:session|stats|members)(?:\/|$)/.test(route);
  if (nekoRequest) {
    // Neko owns Authorization inside its viewer. Authenticate the enclosing
    // app session with its same-origin cookie, leaving Neko's header untouched.
    const cookieToken = readSessionToken({ socket: req.socket, headers: { ...req.headers, authorization: undefined, 'x-auth-token': undefined } });
    if (cookieToken) return cookieToken;
  }
  return readSessionToken(req);
}

function setSessionCookie(req, res, token) {
  const secure = !!req.socket?.encrypted || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
  res.cookie(SESSION_COOKIE, token, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: SESSION_TTL_MS });
}

function protectAsyncRoutes(app) {
  // Express 4 does not forward rejected async handlers to error middleware.
  for (const method of ['get', 'post', 'put', 'patch', 'delete', 'all']) {
    const register = app[method].bind(app);
    app[method] = (route, ...handlers) => {
      if (!handlers.length) return register(route);
      const wrap = handler => Array.isArray(handler) ? handler.map(wrap) : typeof handler !== 'function' ? handler : function (req, res, next) {
        try { return Promise.resolve(handler(req, res, next)).catch(next); } catch (error) { return next(error); }
      };
      return register(route, ...handlers.map(wrap));
    };
  }
}

function createAuthRateLimit({ limit = 20, windowMs = 15 * 60 * 1000, maxKeys = 5000, now = Date.now } = {}) {
  const attempts = new Map();
  return (req, res, next) => {
    const account = String(req.body?.email || req.body?.userId || '').trim().toLowerCase().slice(0, 200);
    // Use the actual TCP peer, never a caller-controlled X-Forwarded-For header.
    const peer = req.socket?.remoteAddress || 'unknown';
    const time = now();
    for (const [key, ceiling] of [[`peer:${peer}`, limit * 5], [`account:${peer}:${account}`, limit]]) {
      let bucket = attempts.get(key);
      if (!bucket || bucket.reset <= time) {
        if (attempts.size >= maxKeys) attempts.delete(attempts.keys().next().value);
        bucket = { count: 0, reset: time + windowMs }; attempts.set(key, bucket);
      }
      if (++bucket.count > ceiling) {
        res.setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.reset - time) / 1000))));
        return res.status(429).json({ error: 'Too many sign-in attempts. Try again later.' });
      }
    }
    next();
  };
}

function loadSetupToken(dataDir) {
  const file = path.join(dataDir, '.setup-token');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(file, token, { mode: 0o600, flag: 'wx' });
  return token;
}

function secretMatches(actual, expected) {
  if (typeof actual !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(actual), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { SESSION_COOKIE, SESSION_TTL_MS, MEDIA_INPUT_OPTIONS, badRequest, resolveContainedPath, requestOriginAllowed,
  readSessionToken, readAppSessionToken, setSessionCookie, protectAsyncRoutes, createAuthRateLimit, loadSetupToken, secretMatches };
