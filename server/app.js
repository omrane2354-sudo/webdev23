'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { URL } = require('node:url');

const { withTransaction } = require('./db');
const {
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
} = require('./security');
const { generateUniqueShareCode, normalizeCode, formatCode } = require('./codes');
const {
  ensureStorageDirs,
  getChunkPath,
  getObjectPath,
  writeChunkAtomically,
  assembleChunksAtomically,
  removeUploadParts,
  removeObjectFile,
  sweepExpired,
} = require('./storage');

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

class HttpError extends Error {
  constructor(statusCode, code, message, extra = undefined) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.extra = extra;
  }
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        return reject(new HttpError(413, 'BODY_TOO_LARGE', 'Request body too large'));
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new HttpError(400, 'INVALID_JSON', 'JSON body must be an object'));
        }
        resolve(parsed);
      } catch {
        reject(new HttpError(400, 'INVALID_JSON', 'Malformed JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function computeFileEffectiveStatus(file, now = Date.now()) {
  if (file.status === 'deleted') return 'deleted';
  if (file.status === 'revoked') return 'revoked';
  if (file.expires_at <= now) return 'expired';
  if (file.max_downloads !== null && file.download_count >= file.max_downloads) return 'limit_reached';
  return 'active';
}

function serializeFile(file, now = Date.now()) {
  const effectiveStatus = computeFileEffectiveStatus(file, now);
  return {
    id: file.id,
    shareCode: file.share_code,
    originalName: file.original_name,
    mimeType: file.mime_type,
    sizeBytes: file.size_bytes,
    sha256: file.sha256,
    maxDownloads: file.max_downloads,
    downloadCount: file.download_count,
    remainingDownloads:
      file.max_downloads === null ? null : Math.max(0, file.max_downloads - file.download_count),
    status: effectiveStatus,
    rawStatus: file.status,
    revokedAt: file.revoked_at,
    createdAt: file.created_at,
    expiresAt: file.expires_at,
  };
}

function serializeUpload(db, upload) {
  const chunks = db
    .prepare('SELECT chunk_index, size_bytes, sha256, uploaded_at FROM upload_chunks WHERE upload_id = ? ORDER BY chunk_index ASC')
    .all(upload.id);
  const bytesUploaded = chunks.reduce((sum, c) => sum + c.size_bytes, 0);
  return {
    id: upload.id,
    originalName: upload.original_name,
    mimeType: upload.mime_type,
    totalSize: upload.total_size,
    chunkSize: upload.chunk_size,
    totalChunks: upload.total_chunks,
    fileFingerprint: upload.file_fingerprint,
    shareTtlSeconds: upload.share_ttl_seconds,
    maxDownloads: upload.max_downloads,
    status: upload.status,
    fileId: upload.file_id,
    bytesUploaded,
    uploadedChunks: chunks.map((c) => ({
      index: c.chunk_index,
      size: c.size_bytes,
      sha256: c.sha256,
      uploadedAt: c.uploaded_at,
    })),
    createdAt: upload.created_at,
    updatedAt: upload.updated_at,
    expiresAt: upload.expires_at,
  };
}

function logEvent(db, { userId = null, fileId = null, uploadId = null, eventType, fileName = null, shareCode = null, bytesCount = 0, ipAddress = null, details = null }) {
  db.prepare(`
    INSERT INTO transfer_events (id, user_id, file_id, upload_id, event_type, file_name, share_code, bytes_count, ip_address, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    userId,
    fileId,
    uploadId,
    eventType,
    fileName,
    shareCode,
    bytesCount,
    ipAddress,
    details ? JSON.stringify(details) : null,
    Date.now()
  );
}

function parseRangeHeader(header, totalSize) {
  if (!header || typeof header !== 'string') return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return { invalid: true };

  const startStr = match[1];
  const endStr = match[2];

  if (startStr === '' && endStr === '') return { invalid: true };

  let start;
  let end;
  if (startStr === '') {
    const suffixLength = Number(endStr);
    if (!Number.isInteger(suffixLength) || suffixLength <= 0) return { invalid: true };
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr === '' ? totalSize - 1 : Number(endStr);
  }

  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end < start ||
    start >= totalSize
  ) {
    return { invalid: true };
  }

  return { invalid: false, start, end: Math.min(end, totalSize - 1) };
}

function createApp(db, config) {
  ensureStorageDirs(config);

  const authLimiter = createRateLimiter(config.RATE_LIMITS.auth);
  const shareLimiter = createRateLimiter(config.RATE_LIMITS.shareLookup);
  const apiLimiter = createRateLimiter(config.RATE_LIMITS.api);

  // In-process lock map to deduplicate concurrent complete() calls for the same uploadId
  const assemblyLocks = new Map();

  function getAuthUser(req) {
    const cookies = parseCookies(req.headers.cookie);
    const token = cookies[config.SESSION_COOKIE];
    if (!token) return null;
    const tokenHash = sha256Hex(token);
    const row = db
      .prepare(`
        SELECT u.id, u.name, u.email, u.created_at, s.token_hash, s.expires_at
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ?
      `)
      .get(tokenHash);
    if (!row) return null;
    if (row.expires_at <= Date.now()) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      createdAt: row.created_at,
      sessionTokenHash: row.token_hash,
    };
  }

  function requireAuth(req) {
    const user = getAuthUser(req);
    if (!user) throw new HttpError(401, 'UNAUTHORIZED', 'Please sign in to continue.');
    return user;
  }

  function createSessionForUser(userId, req) {
    const token = generateToken(32);
    const tokenHash = sha256Hex(token);
    const now = Date.now();
    const expiresAt = now + config.SESSION_TTL_MS;
    const ua = String(req.headers['user-agent'] || '').slice(0, 240);
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?, ?)').run(
      tokenHash,
      userId,
      now,
      expiresAt,
      ua
    );
    return { token, expiresAt };
  }

  function assertCsrfSafe(req) {
    const method = req.method;
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return;
    if (req.headers['x-requested-with'] === 'RelayDrop') return;

    // Fallback: verify Origin matches Host if Origin header is present
    const origin = req.headers.origin;
    if (origin) {
      try {
        const originUrl = new URL(origin);
        if (originUrl.host === req.headers.host) return;
      } catch {
        // fall through to throw
      }
    }
    throw new HttpError(403, 'CSRF_REJECTED', 'Missing required security header (X-Requested-With).');
  }

  function assertRateLimit(limiter, key) {
    const result = limiter.check(key);
    if (!result.allowed) {
      throw new HttpError(429, 'RATE_LIMITED', `Too many requests. Try again in ${result.retryAfterSeconds}s.`, {
        retryAfterSeconds: result.retryAfterSeconds,
      });
    }
  }

  function resolveUploadForOwner(uploadId, userId) {
    const upload = db.prepare('SELECT * FROM uploads WHERE id = ?').get(uploadId);
    if (!upload) throw new HttpError(404, 'UPLOAD_NOT_FOUND', 'Upload session not found.');
    if (upload.owner_id !== userId) {
      throw new HttpError(403, 'FORBIDDEN', 'You do not have access to this upload session.');
    }
    return upload;
  }

  function resolveFileForOwner(fileId, userId) {
    const file = db.prepare('SELECT * FROM files WHERE id = ?').get(fileId);
    if (!file || file.status === 'deleted') {
      throw new HttpError(404, 'FILE_NOT_FOUND', 'Shared file not found.');
    }
    if (file.owner_id !== userId) {
      throw new HttpError(403, 'FORBIDDEN', 'You do not have permission to manage this file.');
    }
    return file;
  }

  function findFileByCode(rawCode) {
    const normalized = normalizeCode(rawCode);
    if (normalized.length < 4) return null;
    const formatted = formatCode(normalized);
    return (
      db
        .prepare(`
          SELECT f.*, u.name AS owner_name
          FROM files f
          JOIN users u ON u.id = f.owner_id
          WHERE (f.share_code = ? OR REPLACE(f.share_code, '-', '') = ?)
            AND f.status != 'deleted'
        `)
        .get(formatted, normalized) || null
    );
  }

  function clampTtlSeconds(raw) {
    if (raw === undefined || raw === null || raw === '') return config.DEFAULT_SHARE_TTL_SECONDS;
    const num = Number(raw);
    if (!Number.isFinite(num)) return config.DEFAULT_SHARE_TTL_SECONDS;
    return Math.min(config.MAX_SHARE_TTL_SECONDS, Math.max(config.MIN_SHARE_TTL_SECONDS, Math.floor(num)));
  }

  function normalizeMaxDownloads(raw) {
    if (raw === undefined || raw === null || raw === '' || raw === 0 || raw === '0') return null;
    const num = Number(raw);
    if (!Number.isInteger(num) || num < 1 || num > 10000) {
      throw new HttpError(400, 'INVALID_MAX_DOWNLOADS', 'Max downloads must be between 1 and 10,000 (or empty for unlimited).');
    }
    return num;
  }

  async function finalizeUpload(uploadId, userId, ip) {
    // Check if an assembly is already running in this process for the same uploadId
    if (assemblyLocks.has(uploadId)) {
      const result = await assemblyLocks.get(uploadId);
      // Still verify ownership before returning
      resolveUploadForOwner(uploadId, userId);
      return result;
    }

    const work = (async () => {
      const upload = resolveUploadForOwner(uploadId, userId);

      if (upload.status === 'completed' && upload.file_id) {
        const existingFile = db.prepare('SELECT * FROM files WHERE id = ?').get(upload.file_id);
        if (existingFile) {
          return { alreadyCompleted: true, file: serializeFile(existingFile) };
        }
      }
      if (upload.status === 'aborted') {
        throw new HttpError(409, 'UPLOAD_ABORTED', 'This upload was aborted and cannot be completed.');
      }
      if (upload.status === 'expired' || upload.expires_at <= Date.now()) {
        throw new HttpError(410, 'UPLOAD_EXPIRED', 'This upload session has expired. Please start a new upload.');
      }

      const chunks = db
        .prepare('SELECT chunk_index, size_bytes, sha256, storage_path FROM upload_chunks WHERE upload_id = ? ORDER BY chunk_index ASC')
        .all(upload.id);

      const presentSet = new Set(chunks.map((c) => c.chunk_index));
      const missingChunks = [];
      for (let i = 0; i < upload.total_chunks; i += 1) {
        if (!presentSet.has(i)) missingChunks.push(i);
      }
      if (missingChunks.length > 0) {
        throw new HttpError(
          409,
          'INCOMPLETE_UPLOAD',
          `Upload is missing ${missingChunks.length} chunk(s).`,
          { missingChunks }
        );
      }

      // Atomically transition to assembling
      const transition = db
        .prepare("UPDATE uploads SET status = 'assembling', updated_at = ? WHERE id = ? AND status = 'active'")
        .run(Date.now(), upload.id);

      if (transition.changes === 0) {
        const latest = db.prepare('SELECT * FROM uploads WHERE id = ?').get(upload.id);
        if (latest && latest.status === 'completed' && latest.file_id) {
          const existingFile = db.prepare('SELECT * FROM files WHERE id = ?').get(latest.file_id);
          if (existingFile) return { alreadyCompleted: true, file: serializeFile(existingFile) };
        }
        throw new HttpError(409, 'UPLOAD_BUSY', 'Upload is currently being finalized. Please wait.');
      }

      const fileId = crypto.randomUUID();
      const storageKey = `${fileId}.bin`;

      try {
        const assembled = await assembleChunksAtomically(config, upload.id, chunks, storageKey);
        if (assembled.size !== upload.total_size) {
          await removeObjectFile(config, storageKey);
          throw new HttpError(500, 'ASSEMBLY_SIZE_MISMATCH', 'Assembled file size did not match declared upload size.');
        }

        const now = Date.now();
        const expiresAt = now + upload.share_ttl_seconds * 1000;
        let savedFile;

        withTransaction(db, () => {
          const shareCode = generateUniqueShareCode(db);
          db.prepare(`
            INSERT INTO files (
              id, owner_id, share_code, original_name, mime_type, size_bytes,
              sha256, storage_key, max_downloads, download_count, status, revoked_at, created_at, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'active', NULL, ?, ?)
          `).run(
            fileId,
            upload.owner_id,
            shareCode,
            upload.original_name,
            upload.mime_type,
            assembled.size,
            assembled.sha256,
            storageKey,
            upload.max_downloads,
            now,
            expiresAt
          );

          db.prepare("UPDATE uploads SET status = 'completed', file_id = ?, updated_at = ? WHERE id = ?").run(
            fileId,
            now,
            upload.id
          );

          logEvent(db, {
            userId: upload.owner_id,
            fileId,
            uploadId: upload.id,
            eventType: 'upload_completed',
            fileName: upload.original_name,
            shareCode,
            bytesCount: assembled.size,
            ipAddress: ip,
            details: { chunks: upload.total_chunks, sha256: assembled.sha256 },
          });

          savedFile = db.prepare('SELECT * FROM files WHERE id = ?').get(fileId);
        });

        // Clean up temporary part files after DB commit
        await removeUploadParts(config, upload.id);

        return { alreadyCompleted: false, file: serializeFile(savedFile) };
      } catch (err) {
        // Revert to active so client can safely retry completion without losing uploaded chunks
        db.prepare("UPDATE uploads SET status = 'active', updated_at = ? WHERE id = ? AND status = 'assembling'").run(
          Date.now(),
          upload.id
        );
        throw err;
      }
    })();

    assemblyLocks.set(uploadId, work);
    try {
      return await work;
    } finally {
      assemblyLocks.delete(uploadId);
    }
  }

  async function handleApi(req, res, url) {
    const pathname = url.pathname;
    const method = req.method;
    const ip = getClientIp(req);

    assertRateLimit(apiLimiter, ip);
    assertCsrfSafe(req);

    // Health check
    if (pathname === '/api/health' && method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        service: 'RelayDrop',
        maxFileSize: config.MAX_FILE_SIZE,
        defaultChunkSize: config.DEFAULT_CHUNK_SIZE,
        time: Date.now(),
      });
    }

    // ---------------- AUTH ----------------
    if (pathname === '/api/auth/register' && method === 'POST') {
      assertRateLimit(authLimiter, `auth:${ip}`);
      const body = await readJsonBody(req, config.MAX_JSON_BODY);
      const name = String(body.name || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (name.length < 2 || name.length > 80) {
        throw new HttpError(400, 'INVALID_NAME', 'Name must be between 2 and 80 characters.');
      }
      if (!isValidEmail(email)) {
        throw new HttpError(400, 'INVALID_EMAIL', 'Please enter a valid email address.');
      }
      if (password.length < 8 || password.length > 128) {
        throw new HttpError(400, 'WEAK_PASSWORD', 'Password must be at least 8 characters long.');
      }

      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
      if (existing) {
        throw new HttpError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
      }

      const userId = crypto.randomUUID();
      const passwordHash = await hashPassword(password);
      const now = Date.now();

      try {
        db.prepare('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(
          userId,
          name,
          email,
          passwordHash,
          now
        );
      } catch (err) {
        if (String(err.message).includes('UNIQUE')) {
          throw new HttpError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
        }
        throw err;
      }

      const session = createSessionForUser(userId, req);
      res.setHeader('Set-Cookie', buildSessionCookie(session.token, config.SESSION_TTL_MS / 1000));
      return sendJson(res, 201, {
        user: { id: userId, name, email, createdAt: now },
      });
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      assertRateLimit(authLimiter, `auth:${ip}`);
      const body = await readJsonBody(req, config.MAX_JSON_BODY);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');

      if (!email || !password) {
        throw new HttpError(400, 'MISSING_CREDENTIALS', 'Email and password are required.');
      }

      const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
      const valid = user ? await verifyPassword(password, user.password_hash) : false;
      if (!user || !valid) {
        throw new HttpError(401, 'INVALID_CREDENTIALS', 'Incorrect email or password.');
      }

      const session = createSessionForUser(user.id, req);
      res.setHeader('Set-Cookie', buildSessionCookie(session.token, config.SESSION_TTL_MS / 1000));
      return sendJson(res, 200, {
        user: { id: user.id, name: user.name, email: user.email, createdAt: user.created_at },
      });
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      const user = getAuthUser(req);
      if (user) {
        db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(user.sessionTokenHash);
      }
      res.setHeader('Set-Cookie', clearSessionCookie());
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/auth/me' && method === 'GET') {
      const user = getAuthUser(req);
      if (!user) return sendJson(res, 200, { user: null });
      return sendJson(res, 200, {
        user: { id: user.id, name: user.name, email: user.email, createdAt: user.createdAt },
      });
    }

    // ---------------- MULTIPART UPLOADS ----------------
    if (pathname === '/api/uploads/init' && method === 'POST') {
      const user = requireAuth(req);
      const body = await readJsonBody(req, config.MAX_JSON_BODY);

      const originalName = sanitizeFilename(body.filename);
      const mimeType = sanitizeMimeType(body.mimeType);
      const totalSize = Number(body.size);
      const shareTtlSeconds = clampTtlSeconds(body.expiresInSeconds);
      const maxDownloads = normalizeMaxDownloads(body.maxDownloads);
      const fileFingerprint = body.fileFingerprint ? String(body.fileFingerprint).slice(0, 200) : null;
      const idempotencyKey = body.idempotencyKey ? String(body.idempotencyKey).slice(0, 128) : null;
      const forceNew = Boolean(body.forceNew);

      if (!Number.isInteger(totalSize) || totalSize <= 0) {
        throw new HttpError(400, 'EMPTY_FILE', 'File must be larger than 0 bytes.');
      }
      if (totalSize > config.MAX_FILE_SIZE) {
        throw new HttpError(
          413,
          'FILE_TOO_LARGE',
          `File exceeds maximum allowed size of ${Math.round(config.MAX_FILE_SIZE / (1024 * 1024))} MB.`
        );
      }

      // Check idempotency key first
      if (idempotencyKey) {
        const existingByKey = db
          .prepare('SELECT * FROM uploads WHERE owner_id = ? AND idempotency_key = ?')
          .get(user.id, idempotencyKey);
        if (existingByKey) {
          const payload = { resumed: true, upload: serializeUpload(db, existingByKey) };
          if (existingByKey.status === 'completed' && existingByKey.file_id) {
            const f = db.prepare('SELECT * FROM files WHERE id = ?').get(existingByKey.file_id);
            if (f) payload.file = serializeFile(f);
          }
          return sendJson(res, 200, payload);
        }
      }

      // Resume active session matching same file fingerprint so completed chunks are not repeated
      if (fileFingerprint && !forceNew) {
        const activeMatch = db
          .prepare(`
            SELECT * FROM uploads
            WHERE owner_id = ? AND file_fingerprint = ? AND total_size = ? AND original_name = ?
              AND status = 'active' AND expires_at > ?
            ORDER BY updated_at DESC
            LIMIT 1
          `)
          .get(user.id, fileFingerprint, totalSize, originalName, Date.now());

        if (activeMatch) {
          // Verify existing chunk files actually still exist on disk before telling client to skip them
          const storedChunks = db
            .prepare('SELECT chunk_index FROM upload_chunks WHERE upload_id = ?')
            .all(activeMatch.id);
          for (const c of storedChunks) {
            if (!fs.existsSync(getChunkPath(config, activeMatch.id, c.chunk_index))) {
              db.prepare('DELETE FROM upload_chunks WHERE upload_id = ? AND chunk_index = ?').run(
                activeMatch.id,
                c.chunk_index
              );
            }
          }

          db.prepare('UPDATE uploads SET updated_at = ?, share_ttl_seconds = ?, max_downloads = ? WHERE id = ?').run(
            Date.now(),
            shareTtlSeconds,
            maxDownloads,
            activeMatch.id
          );

          logEvent(db, {
            userId: user.id,
            uploadId: activeMatch.id,
            eventType: 'upload_resumed',
            fileName: originalName,
            bytesCount: totalSize,
            ipAddress: ip,
          });

          const refreshed = db.prepare('SELECT * FROM uploads WHERE id = ?').get(activeMatch.id);
          return sendJson(res, 200, { resumed: true, upload: serializeUpload(db, refreshed) });
        }
      }

      const requestedChunkSize = Number(body.chunkSize || config.DEFAULT_CHUNK_SIZE);
      const chunkSize = Number.isInteger(requestedChunkSize)
        ? Math.min(config.MAX_CHUNK_SIZE, Math.max(config.HARD_MIN_CHUNK_SIZE, requestedChunkSize))
        : config.DEFAULT_CHUNK_SIZE;
      const totalChunks = Math.ceil(totalSize / chunkSize);

      const uploadId = crypto.randomUUID();
      const now = Date.now();
      const expiresAt = now + config.UPLOAD_SESSION_TTL_MS;

      db.prepare(`
        INSERT INTO uploads (
          id, owner_id, original_name, mime_type, total_size, chunk_size, total_chunks,
          file_fingerprint, idempotency_key, share_ttl_seconds, max_downloads, status,
          file_id, created_at, updated_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?)
      `).run(
        uploadId,
        user.id,
        originalName,
        mimeType,
        totalSize,
        chunkSize,
        totalChunks,
        fileFingerprint,
        idempotencyKey,
        shareTtlSeconds,
        maxDownloads,
        now,
        now,
        expiresAt
      );

      logEvent(db, {
        userId: user.id,
        uploadId,
        eventType: 'upload_started',
        fileName: originalName,
        bytesCount: totalSize,
        ipAddress: ip,
        details: { totalChunks, chunkSize },
      });

      const created = db.prepare('SELECT * FROM uploads WHERE id = ?').get(uploadId);
      return sendJson(res, 201, { resumed: false, upload: serializeUpload(db, created) });
    }

    if (pathname === '/api/uploads' && method === 'GET') {
      const user = requireAuth(req);
      const rows = db
        .prepare(`
          SELECT * FROM uploads
          WHERE owner_id = ? AND status = 'active' AND expires_at > ?
          ORDER BY updated_at DESC
          LIMIT 25
        `)
        .all(user.id, Date.now());
      return sendJson(res, 200, { uploads: rows.map((u) => serializeUpload(db, u)) });
    }

    const chunkMatch = /^\/api\/uploads\/([^/]+)\/chunks\/(\d+)$/.exec(pathname);
    if (chunkMatch && method === 'PUT') {
      const user = requireAuth(req);
      const uploadId = chunkMatch[1];
      const chunkIndex = Number(chunkMatch[2]);

      const upload = resolveUploadForOwner(uploadId, user.id);
      if (upload.status !== 'active') {
        throw new HttpError(409, 'UPLOAD_NOT_ACTIVE', `Upload session is ${upload.status}.`);
      }
      if (upload.expires_at <= Date.now()) {
        throw new HttpError(410, 'UPLOAD_EXPIRED', 'Upload session has expired.');
      }
      if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= upload.total_chunks) {
        throw new HttpError(400, 'INVALID_CHUNK_INDEX', `Chunk index must be between 0 and ${upload.total_chunks - 1}.`);
      }

      const expectedSize =
        chunkIndex === upload.total_chunks - 1
          ? upload.total_size - chunkIndex * upload.chunk_size
          : upload.chunk_size;

      const rawExpectedSha = req.headers['x-chunk-sha256'];
      const expectedSha =
        typeof rawExpectedSha === 'string' && /^[a-fA-F0-9]{64}$/.test(rawExpectedSha.trim())
          ? rawExpectedSha.trim().toLowerCase()
          : null;

      // Avoid repeating already verified completed chunks
      const existing = db
        .prepare('SELECT size_bytes, sha256 FROM upload_chunks WHERE upload_id = ? AND chunk_index = ?')
        .get(uploadId, chunkIndex);

      if (existing && fs.existsSync(getChunkPath(config, uploadId, chunkIndex))) {
        const sizeMatches = existing.size_bytes === expectedSize;
        const hashMatches = !expectedSha || existing.sha256 === expectedSha;
        if (sizeMatches && hashMatches) {
          req.resume(); // drain body gracefully
          return sendJson(res, 200, {
            skipped: true,
            status: 'already_uploaded',
            chunk: { index: chunkIndex, size: existing.size_bytes, sha256: existing.sha256 },
          });
        }
      }

      const written = await writeChunkAtomically(req, config, uploadId, chunkIndex, expectedSize, expectedSha);
      const now = Date.now();

      db.prepare(`
        INSERT INTO upload_chunks (upload_id, chunk_index, size_bytes, sha256, storage_path, uploaded_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(upload_id, chunk_index) DO UPDATE SET
          size_bytes = excluded.size_bytes,
          sha256 = excluded.sha256,
          storage_path = excluded.storage_path,
          uploaded_at = excluded.uploaded_at
      `).run(uploadId, chunkIndex, written.size, written.sha256, written.storagePath, now);

      db.prepare('UPDATE uploads SET updated_at = ? WHERE id = ?').run(now, uploadId);

      return sendJson(res, 200, {
        skipped: false,
        status: 'uploaded',
        chunk: { index: chunkIndex, size: written.size, sha256: written.sha256 },
      });
    }

    const uploadStatusMatch = /^\/api\/uploads\/([^/]+)\/status$/.exec(pathname);
    if (uploadStatusMatch && method === 'GET') {
      const user = requireAuth(req);
      const upload = resolveUploadForOwner(uploadStatusMatch[1], user.id);
      return sendJson(res, 200, { upload: serializeUpload(db, upload) });
    }

    const uploadCompleteMatch = /^\/api\/uploads\/([^/]+)\/complete$/.exec(pathname);
    if (uploadCompleteMatch && method === 'POST') {
      const user = requireAuth(req);
      const result = await finalizeUpload(uploadCompleteMatch[1], user.id, ip);
      return sendJson(res, result.alreadyCompleted ? 200 : 201, result);
    }

    const uploadDeleteMatch = /^\/api\/uploads\/([^/]+)$/.exec(pathname);
    if (uploadDeleteMatch && method === 'DELETE') {
      const user = requireAuth(req);
      const upload = resolveUploadForOwner(uploadDeleteMatch[1], user.id);
      if (upload.status === 'completed') {
        throw new HttpError(409, 'ALREADY_COMPLETED', 'Upload is already completed. Delete the shared file instead.');
      }
      if (upload.status === 'assembling') {
        throw new HttpError(409, 'UPLOAD_BUSY', 'Upload is currently assembling.');
      }
      await removeUploadParts(config, upload.id);
      db.prepare("UPDATE uploads SET status = 'aborted', updated_at = ? WHERE id = ?").run(Date.now(), upload.id);
      logEvent(db, {
        userId: user.id,
        uploadId: upload.id,
        eventType: 'upload_aborted',
        fileName: upload.original_name,
        bytesCount: upload.total_size,
        ipAddress: ip,
      });
      return sendJson(res, 200, { ok: true });
    }

    // ---------------- PUBLIC SHARE RETRIEVAL ----------------
    const shareMetaMatch = /^\/api\/share\/([^/]+)$/.exec(pathname);
    if (shareMetaMatch && method === 'GET') {
      assertRateLimit(shareLimiter, `share:${ip}`);
      const file = findFileByCode(decodeURIComponent(shareMetaMatch[1]));
      if (!file) {
        throw new HttpError(404, 'CODE_NOT_FOUND', 'No file matches this sharing code. Double-check the characters and try again.');
      }

      const effectiveStatus = computeFileEffectiveStatus(file);
      if (effectiveStatus === 'revoked') {
        throw new HttpError(410, 'SHARE_REVOKED', 'Access to this file has been revoked by the sender.');
      }
      if (effectiveStatus === 'expired') {
        throw new HttpError(410, 'SHARE_EXPIRED', 'This sharing code has expired.');
      }
      if (effectiveStatus === 'limit_reached') {
        throw new HttpError(410, 'DOWNLOAD_LIMIT_REACHED', 'This file has reached its maximum download limit.');
      }

      return sendJson(res, 200, {
        file: {
          ...serializeFile(file),
          senderName: file.owner_name,
        },
      });
    }

    const shareDownloadMatch = /^\/api\/share\/([^/]+)\/download$/.exec(pathname);
    if (shareDownloadMatch && (method === 'GET' || method === 'HEAD')) {
      assertRateLimit(shareLimiter, `share-dl:${ip}`);
      const file = findFileByCode(decodeURIComponent(shareDownloadMatch[1]));
      if (!file) {
        throw new HttpError(404, 'CODE_NOT_FOUND', 'No file matches this sharing code.');
      }

      const filePath = getObjectPath(config, file.storage_key);
      if (!fs.existsSync(filePath)) {
        throw new HttpError(410, 'FILE_UNAVAILABLE', 'This file is no longer available on disk.');
      }

      const rangeHeader = req.headers.range;
      const parsedRange = parseRangeHeader(rangeHeader, file.size_bytes);
      if (parsedRange && parsedRange.invalid) {
        res.writeHead(416, {
          'Content-Range': `bytes */${file.size_bytes}`,
        });
        res.end();
        return;
      }

      const isInitialSlice = !parsedRange || parsedRange.start === 0;
      const now = Date.now();

      if (file.status === 'revoked') {
        throw new HttpError(410, 'SHARE_REVOKED', 'Access to this file has been revoked by the sender.');
      }
      if (file.expires_at <= now) {
        throw new HttpError(410, 'SHARE_EXPIRED', 'This sharing code has expired.');
      }

      if (method === 'GET' && isInitialSlice) {
        // Atomically enforce max_downloads inside a transaction to handle simultaneous downloaders
        withTransaction(db, () => {
          const fresh = db.prepare('SELECT * FROM files WHERE id = ?').get(file.id);
          const status = computeFileEffectiveStatus(fresh, now);
          if (status === 'revoked') {
            throw new HttpError(410, 'SHARE_REVOKED', 'Access to this file has been revoked by the sender.');
          }
          if (status === 'expired') {
            throw new HttpError(410, 'SHARE_EXPIRED', 'This sharing code has expired.');
          }
          if (status === 'limit_reached') {
            throw new HttpError(410, 'DOWNLOAD_LIMIT_REACHED', 'This file has reached its maximum download limit.');
          }
          db.prepare('UPDATE files SET download_count = download_count + 1 WHERE id = ?').run(file.id);
          logEvent(db, {
            userId: fresh.owner_id,
            fileId: fresh.id,
            eventType: 'file_downloaded',
            fileName: fresh.original_name,
            shareCode: fresh.share_code,
            bytesCount: fresh.size_bytes,
            ipAddress: ip,
            details: parsedRange ? { range: `${parsedRange.start}-${parsedRange.end}` } : { full: true },
          });
        });
      }

      const commonHeaders = {
        'Content-Type': file.mime_type || 'application/octet-stream',
        'Content-Disposition': contentDispositionAttachment(file.original_name),
        'Accept-Ranges': 'bytes',
        'X-File-SHA256': file.sha256,
        'ETag': `"${file.sha256}"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      };

      if (parsedRange) {
        const chunkLength = parsedRange.end - parsedRange.start + 1;
        res.writeHead(206, {
          ...commonHeaders,
          'Content-Range': `bytes ${parsedRange.start}-${parsedRange.end}/${file.size_bytes}`,
          'Content-Length': chunkLength,
        });
        if (method === 'HEAD') return res.end();
        const stream = fs.createReadStream(filePath, { start: parsedRange.start, end: parsedRange.end });
        stream.on('error', () => res.destroy());
        req.on('close', () => stream.destroy());
        stream.pipe(res);
        return;
      }

      res.writeHead(200, {
        ...commonHeaders,
        'Content-Length': file.size_bytes,
      });
      if (method === 'HEAD') return res.end();
      const stream = fs.createReadStream(filePath);
      stream.on('error', () => res.destroy());
      req.on('close', () => stream.destroy());
      stream.pipe(res);
      return;
    }

    // ---------------- SENDER FILE MANAGEMENT ----------------
    if (pathname === '/api/files' && method === 'GET') {
      const user = requireAuth(req);
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase();
      const statusFilter = String(url.searchParams.get('status') || 'all').toLowerCase();

      const rows = db
        .prepare("SELECT * FROM files WHERE owner_id = ? AND status != 'deleted' ORDER BY created_at DESC")
        .all(user.id);

      const now = Date.now();
      let serialized = rows.map((row) => serializeFile(row, now));
      const stats = {
        total: serialized.length,
        active: serialized.filter((f) => f.status === 'active').length,
        revoked: serialized.filter((f) => f.status === 'revoked').length,
        expired: serialized.filter((f) => f.status === 'expired' || f.status === 'limit_reached').length,
        totalBytes: serialized.reduce((sum, f) => sum + f.sizeBytes, 0),
        totalDownloads: serialized.reduce((sum, f) => sum + f.downloadCount, 0),
      };

      if (q) {
        serialized = serialized.filter(
          (f) => f.originalName.toLowerCase().includes(q) || f.shareCode.toLowerCase().includes(q)
        );
      }
      if (statusFilter !== 'all') {
        serialized = serialized.filter((f) => f.status === statusFilter);
      }

      return sendJson(res, 200, { files: serialized, stats });
    }

    const fileActionMatch = /^\/api\/files\/([^/]+)\/(revoke|restore|regenerate|extend)$/.exec(pathname);
    if (fileActionMatch && method === 'POST') {
      const user = requireAuth(req);
      const file = resolveFileForOwner(fileActionMatch[1], user.id);
      const action = fileActionMatch[2];
      const now = Date.now();

      if (action === 'revoke') {
        db.prepare("UPDATE files SET status = 'revoked', revoked_at = ? WHERE id = ?").run(now, file.id);
        logEvent(db, {
          userId: user.id,
          fileId: file.id,
          eventType: 'access_revoked',
          fileName: file.original_name,
          shareCode: file.share_code,
          ipAddress: ip,
        });
      } else if (action === 'restore') {
        if (file.expires_at <= now) {
          throw new HttpError(409, 'SHARE_EXPIRED', 'Extend the expiration time before restoring access.');
        }
        db.prepare("UPDATE files SET status = 'active', revoked_at = NULL WHERE id = ?").run(file.id);
        logEvent(db, {
          userId: user.id,
          fileId: file.id,
          eventType: 'access_restored',
          fileName: file.original_name,
          shareCode: file.share_code,
          ipAddress: ip,
        });
      } else if (action === 'regenerate') {
        withTransaction(db, () => {
          const newCode = generateUniqueShareCode(db);
          db.prepare('UPDATE files SET share_code = ? WHERE id = ?').run(newCode, file.id);
          logEvent(db, {
            userId: user.id,
            fileId: file.id,
            eventType: 'code_regenerated',
            fileName: file.original_name,
            shareCode: newCode,
            ipAddress: ip,
            details: { previousCode: file.share_code },
          });
        });
      } else if (action === 'extend') {
        const body = await readJsonBody(req, config.MAX_JSON_BODY);
        const addSeconds = clampTtlSeconds(body.addSeconds || 86400);
        const base = Math.max(file.expires_at, now);
        const newExpiresAt = Math.min(now + config.MAX_SHARE_TTL_SECONDS * 1000, base + addSeconds * 1000);
        db.prepare('UPDATE files SET expires_at = ? WHERE id = ?').run(newExpiresAt, file.id);
        logEvent(db, {
          userId: user.id,
          fileId: file.id,
          eventType: 'expiry_extended',
          fileName: file.original_name,
          shareCode: file.share_code,
          ipAddress: ip,
          details: { addSeconds, newExpiresAt },
        });
      }

      const updated = db.prepare('SELECT * FROM files WHERE id = ?').get(file.id);
      return sendJson(res, 200, { file: serializeFile(updated, now) });
    }

    const fileDeleteMatch = /^\/api\/files\/([^/]+)$/.exec(pathname);
    if (fileDeleteMatch && method === 'DELETE') {
      const user = requireAuth(req);
      const file = resolveFileForOwner(fileDeleteMatch[1], user.id);
      await removeObjectFile(config, file.storage_key);
      db.prepare("UPDATE files SET status = 'deleted', revoked_at = ? WHERE id = ?").run(Date.now(), file.id);
      logEvent(db, {
        userId: user.id,
        fileId: file.id,
        eventType: 'file_deleted',
        fileName: file.original_name,
        shareCode: file.share_code,
        bytesCount: file.size_bytes,
        ipAddress: ip,
      });
      return sendJson(res, 200, { ok: true });
    }

    // ---------------- TRANSFER HISTORY ----------------
    if (pathname === '/api/history' && method === 'GET') {
      const user = requireAuth(req);
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 50)));
      const eventType = String(url.searchParams.get('type') || 'all');

      let rows;
      if (eventType && eventType !== 'all') {
        rows = db
          .prepare('SELECT * FROM transfer_events WHERE user_id = ? AND event_type = ? ORDER BY created_at DESC LIMIT ?')
          .all(user.id, eventType, limit);
      } else {
        rows = db
          .prepare('SELECT * FROM transfer_events WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
          .all(user.id, limit);
      }

      return sendJson(res, 200, {
        events: rows.map((e) => ({
          id: e.id,
          eventType: e.event_type,
          fileId: e.file_id,
          uploadId: e.upload_id,
          fileName: e.file_name,
          shareCode: e.share_code,
          bytesCount: e.bytes_count,
          ipAddress: e.ip_address,
          details: e.details ? JSON.parse(e.details) : null,
          createdAt: e.created_at,
        })),
      });
    }

    throw new HttpError(404, 'NOT_FOUND', `Endpoint ${method} ${pathname} not found.`);
  }

  async function serveStatic(req, res, pathname) {
    let safeRel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
    const publicRoot = path.resolve(config.PUBLIC_DIR);
    let targetPath = path.resolve(publicRoot, safeRel);

    if (targetPath !== publicRoot && !targetPath.startsWith(publicRoot + path.sep)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    try {
      const stat = await fsp.stat(targetPath);
      if (stat.isDirectory()) {
        targetPath = path.join(targetPath, 'index.html');
      }
    } catch {
      // SPA fallback only for non-asset routes
      if (path.extname(safeRel)) {
        res.writeHead(404);
        return res.end('Not found');
      }
      targetPath = path.join(publicRoot, 'index.html');
    }

    try {
      const ext = path.extname(targetPath).toLowerCase();
      const content = await fsp.readFile(targetPath);
      res.writeHead(200, {
        'Content-Type': STATIC_MIME[ext] || 'application/octet-stream',
        'Content-Length': content.length,
        'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch {
      res.writeHead(404);
      res.end('Not found');
    }
  }

  const server = http.createServer(async (req, res) => {
    setSecurityHeaders(res);
    try {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      if (url.pathname.startsWith('/api/')) {
        await handleApi(req, res, url);
      } else {
        await serveStatic(req, res, url.pathname);
      }
    } catch (err) {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const status = err.statusCode || 500;
      const code = err.code || (status >= 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR');
      const message = status >= 500 && !err.statusCode ? 'An unexpected server error occurred.' : err.message;
      if (status >= 500 && !err.statusCode) {
        console.error('[RelayDrop Error]', err);
      }
      sendJson(res, status, {
        error: {
          code,
          message,
          ...(err.extra ? err.extra : {}),
        },
      });
    }
  });

  // Allow long-running 500MB chunked streams without premature socket timeout
  server.requestTimeout = 0;
  server.headersTimeout = 60_000;

  return {
    server,
    runSweep: () => sweepExpired(db, config),
    close: () => {
      authLimiter.destroy();
      shareLimiter.destroy();
      apiLimiter.destroy();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

module.exports = { createApp };
