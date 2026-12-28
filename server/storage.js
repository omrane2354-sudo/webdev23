'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');

function ensureStorageDirs(config) {
  fs.mkdirSync(config.UPLOAD_PARTS_DIR, { recursive: true });
  fs.mkdirSync(config.OBJECTS_DIR, { recursive: true });
}

function resolveSafe(baseDir, ...segments) {
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, ...segments);
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error('Path traversal attempt blocked');
  }
  return resolvedTarget;
}

function getUploadDir(config, uploadId) {
  return resolveSafe(config.UPLOAD_PARTS_DIR, uploadId);
}

function getChunkPath(config, uploadId, chunkIndex) {
  return resolveSafe(config.UPLOAD_PARTS_DIR, uploadId, `part-${String(chunkIndex).padStart(6, '0')}`);
}

function getObjectPath(config, storageKey) {
  return resolveSafe(config.OBJECTS_DIR, storageKey);
}

/**
 * Streams an HTTP request body directly into a temporary part file while computing
 * SHA-256 and enforcing exact byte limits. On success, atomically renames to target.
 */
async function writeChunkAtomically(req, config, uploadId, chunkIndex, expectedSize, expectedSha256) {
  const uploadDir = getUploadDir(config, uploadId);
  await fsp.mkdir(uploadDir, { recursive: true });

  const targetPath = getChunkPath(config, uploadId, chunkIndex);
  const tmpPath = `${targetPath}.tmp-${crypto.randomUUID()}`;
  const hash = crypto.createHash('sha256');
  let bytesWritten = 0;

  const writeStream = fs.createWriteStream(tmpPath, { flags: 'wx' });

  try {
    await new Promise((resolve, reject) => {
      let aborted = false;

      const fail = (err) => {
        if (aborted) return;
        aborted = true;
        req.destroy();
        writeStream.destroy();
        reject(err);
      };

      req.on('data', (chunk) => {
        if (aborted) return;
        bytesWritten += chunk.length;
        if (bytesWritten > expectedSize) {
          const err = new Error(`Chunk exceeds expected size (${expectedSize} bytes)`);
          err.statusCode = 400;
          err.code = 'CHUNK_TOO_LARGE';
          fail(err);
          return;
        }
        hash.update(chunk);
        const ok = writeStream.write(chunk);
        if (!ok) {
          req.pause();
          writeStream.once('drain', () => {
            if (!aborted) req.resume();
          });
        }
      });

      req.on('end', () => {
        if (aborted) return;
        writeStream.end();
      });

      req.on('aborted', () => {
        const err = new Error('Chunk upload stream aborted by client');
        err.statusCode = 499;
        err.code = 'CLIENT_ABORTED';
        fail(err);
      });

      req.on('error', fail);
      writeStream.on('error', fail);
      writeStream.on('finish', () => {
        if (!aborted) resolve();
      });
    });

    if (bytesWritten !== expectedSize) {
      const err = new Error(`Chunk size mismatch: received ${bytesWritten} bytes, expected ${expectedSize} bytes`);
      err.statusCode = 400;
      err.code = 'CHUNK_SIZE_MISMATCH';
      throw err;
    }

    const actualSha256 = hash.digest('hex');
    if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
      const err = new Error('Chunk integrity check failed (SHA-256 mismatch)');
      err.statusCode = 400;
      err.code = 'CHECKSUM_MISMATCH';
      throw err;
    }

    await fsp.rename(tmpPath, targetPath);
    return { size: bytesWritten, sha256: actualSha256, storagePath: path.relative(config.DATA_DIR, targetPath) };
  } catch (err) {
    try {
      await fsp.unlink(tmpPath);
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
}

/**
 * Sequentially concatenates all verified chunk files into a single object file,
 * computes the final whole-file SHA-256, fsyncs, and atomically renames into place.
 */
async function assembleChunksAtomically(config, uploadId, chunks, storageKey) {
  const finalPath = getObjectPath(config, storageKey);
  const tmpPath = `${finalPath}.assembling-${crypto.randomUUID()}`;
  const hash = crypto.createHash('sha256');
  let totalBytes = 0;

  const outStream = fs.createWriteStream(tmpPath, { flags: 'wx' });

  try {
    for (const chunk of chunks) {
      const partPath = getChunkPath(config, uploadId, chunk.chunk_index);
      const readStream = fs.createReadStream(partPath);
      const partHash = crypto.createHash('sha256');

      readStream.on('data', (buf) => {
        totalBytes += buf.length;
        hash.update(buf);
        partHash.update(buf);
      });

      await pipeline(readStream, outStream, { end: false });

      const actualPartSha = partHash.digest('hex');
      if (actualPartSha !== chunk.sha256) {
        const err = new Error(`Stored chunk #${chunk.chunk_index} failed integrity verification`);
        err.statusCode = 500;
        err.code = 'STORED_CHUNK_CORRUPT';
        throw err;
      }
    }

    await new Promise((resolve, reject) => {
      outStream.end((err) => (err ? reject(err) : resolve()));
    });

    // Ensure bytes hit disk before atomic rename
    const handle = await fsp.open(tmpPath, 'r+');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }

    await fsp.rename(tmpPath, finalPath);
    return { size: totalBytes, sha256: hash.digest('hex'), finalPath };
  } catch (err) {
    outStream.destroy();
    try {
      await fsp.unlink(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  }
}

async function removeUploadParts(config, uploadId) {
  try {
    const dir = getUploadDir(config, uploadId);
    await fsp.rm(dir, { recursive: true, force: true });
  } catch {
    // ignore cleanup failures
  }
}

async function removeObjectFile(config, storageKey) {
  try {
    const target = getObjectPath(config, storageKey);
    await fsp.unlink(target);
  } catch {
    // ignore if already removed
  }
}

/**
 * Cleans up expired incomplete upload sessions and orphaned session rows.
 */
async function sweepExpired(db, config) {
  const now = Date.now();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);

  const expiredUploads = db
    .prepare("SELECT id FROM uploads WHERE status = 'active' AND expires_at <= ?")
    .all(now);

  for (const row of expiredUploads) {
    await removeUploadParts(config, row.id);
    db.prepare("UPDATE uploads SET status = 'expired', updated_at = ? WHERE id = ? AND status = 'active'").run(
      now,
      row.id
    );
  }

  return { expiredUploadsCleaned: expiredUploads.length };
}

module.exports = {
  ensureStorageDirs,
  getUploadDir,
  getChunkPath,
  getObjectPath,
  writeChunkAtomically,
  assembleChunksAtomically,
  removeUploadParts,
  removeObjectFile,
  sweepExpired,
};
