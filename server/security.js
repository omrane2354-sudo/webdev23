'use strict';

const crypto = require('node:crypto');
const { SESSION_COOKIE, COOKIE_SECURE } = require('./config');

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 };
const KEY_LEN = 64;

function hashPassword(password) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(password, salt, KEY_LEN, SCRYPT_PARAMS, (err, derivedKey) => {
      if (err) return reject(err);
      resolve(`scrypt$${salt}$${derivedKey.toString('hex')}`);
    });
  });
}

function verifyPassword(password, storedHash) {
  return new Promise((resolve) => {
    if (typeof storedHash !== 'string') return resolve(false);
    const parts = storedHash.split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return resolve(false);
    const [, salt, hexHash] = parts;
    crypto.scrypt(password, salt, KEY_LEN, SCRYPT_PARAMS, (err, derivedKey) => {
      if (err) return resolve(false);
      try {
        const expected = Buffer.from(hexHash, 'hex');
        if (expected.length !== derivedKey.length) return resolve(false);
        resolve(crypto.timingSafeEqual(expected, derivedKey));
      } catch {
        resolve(false);
      }
    });
  });
}

function generateToken(byteLength = 32) {
  return crypto.randomBytes(byteLength).toString('base64url');
}

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function parseCookies(cookieHeader) {
  const cookies = Object.create(null);
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(val);
    } catch {
      cookies[key] = val;
    }
  }
  return cookies;
}

function buildSessionCookie(token, maxAgeSeconds) {
  const attrs = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
  ];
  if (COOKIE_SECURE) attrs.push('Secure');
  return attrs.join('; ');
}

function clearSessionCookie() {
  const attrs = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (COOKIE_SECURE) attrs.push('Secure');
  return attrs.join('; ');
}

function sanitizeFilename(input) {
  if (typeof input !== 'string') return 'file.bin';
  // Drop directory paths (both POSIX and Windows separators), control chars, and null bytes
  let cleaned = input.replace(/\\/g, '/').split('/').pop() || 'file.bin';
  cleaned = cleaned.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '_').trim();
  // Prevent dotfiles like .env or ".."
  cleaned = cleaned.replace(/^\.+/, '');
  if (!cleaned) cleaned = 'file.bin';
  if (cleaned.length > 180) {
    const dot = cleaned.lastIndexOf('.');
    const ext = dot > 0 && cleaned.length - dot <= 16 ? cleaned.slice(dot) : '';
    cleaned = cleaned.slice(0, 180 - ext.length) + ext;
  }
  return cleaned;
}

function contentDispositionAttachment(filename) {
  const safe = sanitizeFilename(filename);
  const asciiFallback = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\;]/g, '_');
  const encoded = encodeURIComponent(safe).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

function sanitizeMimeType(mime) {
  if (typeof mime !== 'string') return 'application/octet-stream';
  const trimmed = mime.trim().toLowerCase();
  if (/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(trimmed)) {
    return trimmed;
  }
  return 'application/octet-stream';
}

function isValidEmail(email) {
  return typeof email === 'string' && email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function createRateLimiter({ windowMs, max }) {
  const buckets = new Map();

  // Periodic pruning so memory stays bounded
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of buckets) {
      if (entry.resetAt <= now) buckets.delete(key);
    }
  }, Math.max(windowMs, 60_000));
  if (timer.unref) timer.unref();

  return {
    check(key) {
      const now = Date.now();
      let entry = buckets.get(key);
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + windowMs };
        buckets.set(key, entry);
      }
      entry.count += 1;
      const remaining = Math.max(0, max - entry.count);
      const retryAfterSeconds = Math.ceil((entry.resetAt - now) / 1000);
      return { allowed: entry.count <= max, remaining, retryAfterSeconds };
    },
    destroy() {
      clearInterval(timer);
      buckets.clear();
    },
  };
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.trim()) {
    return fwd.split(',')[0].trim().slice(0, 64);
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' https://fonts.gstatic.com data:",
      "img-src 'self' data: blob:",
      "connect-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; ')
  );
}

module.exports = {
  hashPassword,
  verifyPassword,
  generateToken,
  sha256Hex,
  parseCookies,
  buildSessionCookie,
  clearSessionCookie,
  sanitizeFilename,
  contentDispositionAttachment,
  sanitizeMimeType,
  isValidEmail,
  createRateLimiter,
  getClientIp,
  setSecurityHeaders,
};
