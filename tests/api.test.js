'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase } = require('../server/db');
const { createApp } = require('../server/app');

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function makeConfig(tmpDir) {
  return {
    PORT: 0,
    HOST: '127.0.0.1',
    DATA_DIR: tmpDir,
    DB_PATH: path.join(tmpDir, 'test.sqlite'),
    UPLOAD_PARTS_DIR: path.join(tmpDir, 'uploads'),
    OBJECTS_DIR: path.join(tmpDir, 'objects'),
    PUBLIC_DIR: path.resolve(__dirname, '..', 'public'),
    MAX_FILE_SIZE: 500 * 1024 * 1024,
    DEFAULT_CHUNK_SIZE: 64 * 1024,
    MIN_CHUNK_SIZE: 64 * 1024,
    HARD_MIN_CHUNK_SIZE: 64 * 1024,
    MAX_CHUNK_SIZE: 16 * 1024 * 1024,
    MAX_JSON_BODY: 64 * 1024,
    SESSION_TTL_MS: 3600_000,
    UPLOAD_SESSION_TTL_MS: 3600_000,
    DEFAULT_SHARE_TTL_SECONDS: 3600,
    MIN_SHARE_TTL_SECONDS: 1,
    MAX_SHARE_TTL_SECONDS: 30 * 86400,
    SWEEP_INTERVAL_MS: 600_000,
    SESSION_COOKIE: 'rd_session',
    COOKIE_SECURE: false,
    RATE_LIMITS: {
      auth: { windowMs: 60_000, max: 1000 },
      shareLookup: { windowMs: 60_000, max: 1000 },
      api: { windowMs: 60_000, max: 2000 },
    },
  };
}

class Client {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookie = '';
  }

  captureCookie(res) {
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) {
      const pair = setCookie.split(';')[0];
      if (pair.endsWith('=')) this.cookie = '';
      else this.cookie = pair;
    }
  }

  async req(urlPath, options = {}) {
    const headers = {
      'X-Requested-With': 'RelayDrop',
      ...(options.headers || {}),
    };
    if (this.cookie) headers.Cookie = this.cookie;
    const res = await fetch(`${this.baseUrl}${urlPath}`, {
      ...options,
      headers,
    });
    this.captureCookie(res);
    return res;
  }

  async json(urlPath, options = {}) {
    const headers = {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    };
    const res = await this.req(urlPath, {
      ...options,
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    const data = await res.json();
    return { status: res.status, data, res };
  }
}

async function createTestServer() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'relaydrop-test-'));
  const config = makeConfig(tmpDir);
  const db = openDatabase(config.DB_PATH);
  const app = createApp(db, config);
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const { port } = app.server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    db,
    config,
    app,
    async cleanup() {
      await app.close();
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

test('RelayDrop full integration & concurrency suite', async (t) => {
  const env = await createTestServer();
  t.after(() => env.cleanup());

  const alice = new Client(env.baseUrl);
  const bob = new Client(env.baseUrl);
  const anon = new Client(env.baseUrl);

  await t.test('1. Health & static index serving', async () => {
    const health = await anon.json('/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.ok, true);
    assert.equal(health.data.maxFileSize, 500 * 1024 * 1024);

    const htmlRes = await fetch(`${env.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('OM') && html.includes('RANE'));
    assert.equal(htmlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(htmlRes.headers.get('x-frame-options'), 'DENY');
  });

  await t.test('2. CSRF check blocks mutating requests without header/origin', async () => {
    const res = await fetch(`${env.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.com', password: 'password123' }),
    });
    assert.equal(res.status, 403);
    const body = await res.json();
    assert.equal(body.error.code, 'CSRF_REJECTED');
  });

  await t.test('3. Auth lifecycle (register, duplicate, bad login, me, logout)', async () => {
    const r1 = await alice.json('/api/auth/register', {
      method: 'POST',
      body: { name: 'Alice Sender', email: 'alice@example.com', password: 'StrongPassword!1' },
    });
    assert.equal(r1.status, 201);
    assert.equal(r1.data.user.email, 'alice@example.com');
    assert.equal(r1.data.user.password_hash, undefined);

    const dup = await bob.json('/api/auth/register', {
      method: 'POST',
      body: { name: 'Dup Alice', email: 'ALICE@example.com', password: 'AnotherPassword!1' },
    });
    assert.equal(dup.status, 409);

    const badLogin = await bob.json('/api/auth/login', {
      method: 'POST',
      body: { email: 'alice@example.com', password: 'wrongpassword' },
    });
    assert.equal(badLogin.status, 401);

    const me = await alice.json('/api/auth/me');
    assert.equal(me.data.user.name, 'Alice Sender');

    const unauth = await anon.json('/api/uploads/init', {
      method: 'POST',
      body: { filename: 'x.bin', size: 100 },
    });
    assert.equal(unauth.status, 401);

    const bobReg = await bob.json('/api/auth/register', {
      method: 'POST',
      body: { name: 'Bob User', email: 'bob@example.com', password: 'BobPassword!123' },
    });
    assert.equal(bobReg.status, 201);
  });

  await t.test('4. Multipart upload with recovery, idempotent duplicate skip, & corrupt chunk rejection', async () => {
    const chunkSize = 64 * 1024;
    const totalSize = chunkSize * 2 + 12345; // 3 chunks
    const payload = crypto.randomBytes(totalSize);
    const fullHash = sha256(payload);
    const parts = [
      payload.subarray(0, chunkSize),
      payload.subarray(chunkSize, chunkSize * 2),
      payload.subarray(chunkSize * 2),
    ];

    const init = await alice.json('/api/uploads/init', {
      method: 'POST',
      body: {
        filename: '../../etc/passwd/secret-report.bin',
        size: totalSize,
        mimeType: 'application/octet-stream',
        chunkSize,
        fileFingerprint: 'secret-report-fp-1',
        expiresInSeconds: 3600,
      },
    });
    assert.equal(init.status, 201);
    assert.equal(init.data.resumed, false);
    assert.equal(init.data.upload.originalName, 'secret-report.bin'); // path traversal stripped
    const uploadId = init.data.upload.id;

    // Upload chunk 0 and chunk 2 (simulate missing chunk 1)
    const c0 = await alice.req(`/api/uploads/${uploadId}/chunks/0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': sha256(parts[0]) },
      body: parts[0],
    });
    assert.equal(c0.status, 200);
    assert.equal((await c0.json()).skipped, false);

    // Re-upload chunk 0 -> idempotent skip
    const c0Dup = await alice.req(`/api/uploads/${uploadId}/chunks/0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': sha256(parts[0]) },
      body: parts[0],
    });
    assert.equal(c0Dup.status, 200);
    assert.equal((await c0Dup.json()).skipped, true);

    // Corrupt chunk 1 (wrong SHA-256)
    const badSha = await alice.req(`/api/uploads/${uploadId}/chunks/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': '0'.repeat(64) },
      body: parts[1],
    });
    assert.equal(badSha.status, 400);
    assert.equal((await badSha.json()).error.code, 'CHECKSUM_MISMATCH');

    // Wrong chunk size
    const badSize = await alice.req(`/api/uploads/${uploadId}/chunks/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: parts[1].subarray(0, 100),
    });
    assert.equal(badSize.status, 400);
    assert.equal((await badSize.json()).error.code, 'CHUNK_SIZE_MISMATCH');

    // Upload chunk 2
    const c2 = await alice.req(`/api/uploads/${uploadId}/chunks/2`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': sha256(parts[2]) },
      body: parts[2],
    });
    assert.equal(c2.status, 200);

    // Try to complete before chunk 1 exists -> 409 with exact missingChunks: [1]
    const earlyComplete = await alice.json(`/api/uploads/${uploadId}/complete`, { method: 'POST' });
    assert.equal(earlyComplete.status, 409);
    assert.deepEqual(earlyComplete.data.error.missingChunks, [1]);

    // Simulate page reload recovery: init with same fingerprint -> returns same upload with [0, 2]
    const resumed = await alice.json('/api/uploads/init', {
      method: 'POST',
      body: {
        filename: 'secret-report.bin',
        size: totalSize,
        chunkSize,
        fileFingerprint: 'secret-report-fp-1',
      },
    });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.data.resumed, true);
    assert.equal(resumed.data.upload.id, uploadId);
    assert.deepEqual(
      resumed.data.upload.uploadedChunks.map((c) => c.index),
      [0, 2]
    );

    // Unauthorized Bob cannot touch Alice's upload
    const bobChunk = await bob.req(`/api/uploads/${uploadId}/chunks/1`, {
      method: 'PUT',
      body: parts[1],
    });
    assert.equal(bobChunk.status, 403);
    const bobComplete = await bob.json(`/api/uploads/${uploadId}/complete`, { method: 'POST' });
    assert.equal(bobComplete.status, 403);
    const bobAbort = await bob.json(`/api/uploads/${uploadId}`, { method: 'DELETE' });
    assert.equal(bobAbort.status, 403);

    // Upload missing chunk 1
    const c1 = await alice.req(`/api/uploads/${uploadId}/chunks/1`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Chunk-SHA256': sha256(parts[1]) },
      body: parts[1],
    });
    assert.equal(c1.status, 200);

    // Race 3 simultaneous complete() requests -> must yield 1 file & 1 sharing code
    const completes = await Promise.all([
      alice.json(`/api/uploads/${uploadId}/complete`, { method: 'POST' }),
      alice.json(`/api/uploads/${uploadId}/complete`, { method: 'POST' }),
      alice.json(`/api/uploads/${uploadId}/complete`, { method: 'POST' }),
    ]);
    for (const c of completes) {
      assert.ok(c.status === 200 || c.status === 201);
      assert.equal(c.data.file.sha256, fullHash);
    }
    const uniqueFileIds = new Set(completes.map((c) => c.data.file.id));
    const uniqueCodes = new Set(completes.map((c) => c.data.file.shareCode));
    assert.equal(uniqueFileIds.size, 1);
    assert.equal(uniqueCodes.size, 1);

    const fileId = completes[0].data.file.id;
    const shareCode = completes[0].data.file.shareCode;

    // Public anonymous metadata lookup (normalized lowercase without dash)
    const lookup = await anon.json(`/api/share/${shareCode.toLowerCase().replace('-', '')}`);
    assert.equal(lookup.status, 200);
    assert.equal(lookup.data.file.originalName, 'secret-report.bin');
    assert.equal(lookup.data.file.sha256, fullHash);

    // Full download integrity check
    const dlFull = await anon.req(`/api/share/${shareCode}/download`);
    assert.equal(dlFull.status, 200);
    const dlBytes = Buffer.from(await dlFull.arrayBuffer());
    assert.equal(sha256(dlBytes), fullHash);

    // HTTP 206 Range download (resumable transfer slice)
    const dlRange = await anon.req(`/api/share/${shareCode}/download`, {
      headers: { Range: 'bytes=1000-2999' },
    });
    assert.equal(dlRange.status, 206);
    assert.equal(dlRange.headers.get('content-range'), `bytes 1000-2999/${totalSize}`);
    const slice = Buffer.from(await dlRange.arrayBuffer());
    assert.ok(slice.equals(payload.subarray(1000, 3000)));

    // Invalid Range -> 416
    const badRange = await anon.req(`/api/share/${shareCode}/download`, {
      headers: { Range: `bytes=${totalSize + 10}-` },
    });
    assert.equal(badRange.status, 416);

    // Authorization check: Bob cannot manage Alice's shared file
    assert.equal((await bob.json(`/api/files/${fileId}/revoke`, { method: 'POST' })).status, 403);
    assert.equal((await bob.json(`/api/files/${fileId}`, { method: 'DELETE' })).status, 403);

    // Revoke -> 410 -> Restore -> 200
    assert.equal((await alice.json(`/api/files/${fileId}/revoke`, { method: 'POST' })).status, 200);
    assert.equal((await anon.json(`/api/share/${shareCode}`)).status, 410);
    assert.equal((await anon.req(`/api/share/${shareCode}/download`)).status, 410);

    assert.equal((await alice.json(`/api/files/${fileId}/restore`, { method: 'POST' })).status, 200);
    assert.equal((await anon.json(`/api/share/${shareCode}`)).status, 200);

    // Regenerate code -> old code stops working, new code works
    const regen = await alice.json(`/api/files/${fileId}/regenerate`, { method: 'POST' });
    assert.equal(regen.status, 200);
    const newCode = regen.data.file.shareCode;
    assert.notEqual(newCode, shareCode);
    assert.equal((await anon.json(`/api/share/${shareCode}`)).status, 404);
    assert.equal((await anon.json(`/api/share/${newCode}`)).status, 200);

    // Delete permanently -> 404
    assert.equal((await alice.json(`/api/files/${fileId}`, { method: 'DELETE' })).status, 200);
    assert.equal((await anon.json(`/api/share/${newCode}`)).status, 404);

    // History audit log captured lifecycle
    const hist = await alice.json('/api/history');
    assert.equal(hist.status, 200);
    const types = new Set(hist.data.events.map((e) => e.eventType));
    assert.ok(types.has('upload_started'));
    assert.ok(types.has('upload_resumed'));
    assert.ok(types.has('upload_completed'));
    assert.ok(types.has('file_downloaded'));
    assert.ok(types.has('access_revoked'));
    assert.ok(types.has('access_restored'));
    assert.ok(types.has('code_regenerated'));
    assert.ok(types.has('file_deleted'));
  });

  await t.test('5. Atomic maxDownloads enforcement & simultaneous multi-user uploads', async () => {
    const dataA = crypto.randomBytes(80_000);
    const dataB = crypto.randomBytes(95_000);

    async function uploadWhole(client, name, buf, opts = {}) {
      const init = await client.json('/api/uploads/init', {
        method: 'POST',
        body: { filename: name, size: buf.length, chunkSize: 64 * 1024, ...opts },
      });
      assert.equal(init.status, 201);
      const id = init.data.upload.id;
      const chunkSize = init.data.upload.chunkSize;
      for (let i = 0; i < init.data.upload.totalChunks; i += 1) {
        const part = buf.subarray(i * chunkSize, Math.min(buf.length, (i + 1) * chunkSize));
        const res = await client.req(`/api/uploads/${id}/chunks/${i}`, {
          method: 'PUT',
          headers: { 'X-Chunk-SHA256': sha256(part) },
          body: part,
        });
        assert.equal(res.status, 200);
      }
      const done = await client.json(`/api/uploads/${id}/complete`, { method: 'POST' });
      assert.equal(done.status, 201);
      return done.data.file;
    }

    const [fileA, fileB] = await Promise.all([
      uploadWhole(alice, 'alice-burn.bin', dataA, { maxDownloads: 1 }),
      uploadWhole(bob, 'bob-concurrent.bin', dataB),
    ]);

    assert.notEqual(fileA.shareCode, fileB.shareCode);
    assert.equal(fileA.sha256, sha256(dataA));
    assert.equal(fileB.sha256, sha256(dataB));

    // 3 simultaneous full downloads against maxDownloads=1 -> exactly ONE succeeds (200), others get 410!
    const dls = await Promise.all([
      anon.req(`/api/share/${fileA.shareCode}/download`),
      anon.req(`/api/share/${fileA.shareCode}/download`),
      anon.req(`/api/share/${fileA.shareCode}/download`),
    ]);
    const statuses = dls.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 410, 410]);

    // Check file size limit rejection (>500 MB) and empty file rejection (0 bytes)
    const emptyRes = await alice.json('/api/uploads/init', {
      method: 'POST',
      body: { filename: 'empty.txt', size: 0 },
    });
    assert.equal(emptyRes.status, 400);

    const tooBig = await alice.json('/api/uploads/init', {
      method: 'POST',
      body: { filename: 'huge.iso', size: 501 * 1024 * 1024 },
    });
    assert.equal(tooBig.status, 413);
  });

  await t.test('6. Expired upload sweeper cleans up abandoned part directories', async () => {
    const init = await alice.json('/api/uploads/init', {
      method: 'POST',
      body: { filename: 'abandoned.bin', size: 70_000, chunkSize: 64 * 1024 },
    });
    const uploadId = init.data.upload.id;
    const partBuf = crypto.randomBytes(64 * 1024);
    await alice.req(`/api/uploads/${uploadId}/chunks/0`, { method: 'PUT', body: partBuf });

    // Force upload expiry in DB and trigger sweeper
    env.db.prepare('UPDATE uploads SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, uploadId);
    const swept = await env.app.runSweep();
    assert.ok(swept.expiredUploadsCleaned >= 1);

    const row = env.db.prepare('SELECT status FROM uploads WHERE id = ?').get(uploadId);
    assert.equal(row.status, 'expired');
    assert.equal(fs.existsSync(path.join(env.config.UPLOAD_PARTS_DIR, uploadId)), false);
  });
});
