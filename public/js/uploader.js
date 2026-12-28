(() => {
  'use strict';

  const CONCURRENCY = 3;
  const MAX_RETRIES = 4;

  function buildFingerprint(file) {
    return `${file.name}::${file.size}::${file.lastModified}`;
  }

  async function computeSha256Hex(blob) {
    if (!window.crypto || !window.crypto.subtle) return null;
    try {
      const buffer = await blob.arrayBuffer();
      const digest = await window.crypto.subtle.digest('SHA-256', buffer);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      return null;
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async function apiJson(url, options = {}) {
    const res = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers: {
        'X-Requested-With': 'RelayDrop',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...(options.headers || {}),
      },
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const err = new Error(data?.error?.message || `Request failed (${res.status})`);
      err.status = res.status;
      err.code = data?.error?.code || 'HTTP_ERROR';
      err.data = data?.error || {};
      throw err;
    }
    return data;
  }

  class MultipartUploader {
    constructor(file, options = {}, callbacks = {}) {
      this.file = file;
      this.chunkSize = Number(options.chunkSize || 4 * 1024 * 1024);
      this.expiresInSeconds = Number(options.expiresInSeconds || 86400);
      this.maxDownloads = options.maxDownloads === '' || options.maxDownloads === undefined ? null : Number(options.maxDownloads);
      this.simulateDrop = Boolean(options.simulateDrop);
      this.forceNew = Boolean(options.forceNew);

      this.cb = callbacks;
      this.uploadId = null;
      this.totalChunks = 0;
      this.chunkStates = []; // 'pending' | 'uploading' | 'done' | 'skipped' | 'error'
      this.completedBytes = 0;
      this.skippedCount = 0;
      this.doneCount = 0;

      this.paused = false;
      this.aborted = false;
      this.simulatedDropFired = false;
      this.controllers = new Set();

      this.speedEma = 0;
      this.lastSampleTime = performance.now();
      this.lastSampleBytes = 0;
    }

    emitProgress(stageLabel) {
      if (!this.cb.onProgress) return;
      const now = performance.now();
      const dt = (now - this.lastSampleTime) / 1000;
      if (dt >= 0.35) {
        const deltaBytes = this.completedBytes - this.lastSampleBytes;
        const instant = Math.max(0, deltaBytes / dt);
        this.speedEma = this.speedEma === 0 ? instant : this.speedEma * 0.65 + instant * 0.35;
        this.lastSampleTime = now;
        this.lastSampleBytes = this.completedBytes;
      }

      const remaining = Math.max(0, this.file.size - this.completedBytes);
      const etaSeconds = this.speedEma > 1 ? remaining / this.speedEma : null;

      this.cb.onProgress({
        uploadId: this.uploadId,
        stage: stageLabel,
        totalBytes: this.file.size,
        completedBytes: Math.min(this.file.size, this.completedBytes),
        pct: this.file.size > 0 ? Math.min(100, (this.completedBytes / this.file.size) * 100) : 0,
        speedBps: this.speedEma,
        etaSeconds,
        totalChunks: this.totalChunks,
        doneChunks: this.doneCount,
        skippedChunks: this.skippedCount,
        chunkStates: this.chunkStates,
      });
    }

    pause() {
      this.paused = true;
      for (const ctrl of this.controllers) ctrl.abort();
      this.controllers.clear();
      this.emitProgress('PAUSED — VERIFIED CHUNKS ARE SAVED');
    }

    resume() {
      if (!this.paused || this.aborted) return;
      this.paused = false;
      this.lastSampleTime = performance.now();
      this.lastSampleBytes = this.completedBytes;
      this.runQueue();
    }

    async abort() {
      this.aborted = true;
      this.paused = true;
      for (const ctrl of this.controllers) ctrl.abort();
      this.controllers.clear();
      if (this.uploadId) {
        try {
          await apiJson(`/api/uploads/${this.uploadId}`, { method: 'DELETE' });
        } catch {
          // ignore if already gone
        }
      }
    }

    async start() {
      this.emitProgress('INITIALIZING MULTIPART SESSION');
      const initRes = await apiJson('/api/uploads/init', {
        method: 'POST',
        body: JSON.stringify({
          filename: this.file.name,
          size: this.file.size,
          mimeType: this.file.type || 'application/octet-stream',
          chunkSize: this.chunkSize,
          fileFingerprint: buildFingerprint(this.file),
          expiresInSeconds: this.expiresInSeconds,
          maxDownloads: this.maxDownloads,
          forceNew: this.forceNew,
        }),
      });

      const upload = initRes.upload;
      this.uploadId = upload.id;
      this.chunkSize = upload.chunkSize;
      this.totalChunks = upload.totalChunks;
      this.chunkStates = new Array(this.totalChunks).fill('pending');

      const alreadySet = new Set();
      this.completedBytes = 0;
      this.skippedCount = 0;
      this.doneCount = 0;

      for (const chunk of upload.uploadedChunks || []) {
        if (chunk.index >= 0 && chunk.index < this.totalChunks) {
          alreadySet.add(chunk.index);
          this.chunkStates[chunk.index] = 'skipped';
          this.completedBytes += chunk.size;
          this.skippedCount += 1;
          this.doneCount += 1;
        }
      }

      if (initRes.resumed && this.skippedCount > 0 && this.cb.onNotice) {
        this.cb.onNotice(`Resumed session: skipped ${this.skippedCount} already-verified chunk(s).`);
      }

      this.lastSampleTime = performance.now();
      this.lastSampleBytes = this.completedBytes;

      if (this.cb.onInit) this.cb.onInit(upload);
      this.emitProgress(initRes.resumed ? 'RESUMING MISSING CHUNKS' : 'UPLOADING CHUNKS');

      await this.runQueue();
    }

    async uploadSingleChunk(index) {
      const start = index * this.chunkSize;
      const end = Math.min(this.file.size, start + this.chunkSize);
      const slice = this.file.slice(start, end);
      const expectedSize = end - start;
      const sha256 = await computeSha256Hex(slice);

      let attempt = 0;
      while (attempt <= MAX_RETRIES) {
        if (this.paused || this.aborted) return false;

        if (!navigator.onLine) {
          this.chunkStates[index] = 'error';
          this.emitProgress('OFFLINE — WAITING TO RECONNECT');
          await sleep(1500);
          continue;
        }

        // Built-in demo toggle to demonstrate mid-transfer drop & recovery
        if (
          this.simulateDrop &&
          !this.simulatedDropFired &&
          index >= Math.max(1, Math.floor(this.totalChunks * 0.4))
        ) {
          this.simulatedDropFired = true;
          this.chunkStates[index] = 'error';
          this.emitProgress('NETWORK DROP SIMULATED — AUTO-RETRYING');
          if (this.cb.onNotice) {
            this.cb.onNotice('Simulated network drop triggered! Auto-recovering chunk with exponential backoff...');
          }
          await sleep(1200);
          attempt += 1;
          continue;
        }

        this.chunkStates[index] = 'uploading';
        this.emitProgress('UPLOADING CHUNKS');

        const ctrl = new AbortController();
        this.controllers.add(ctrl);

        try {
          const res = await fetch(`/api/uploads/${this.uploadId}/chunks/${index}`, {
            method: 'PUT',
            credentials: 'same-origin',
            signal: ctrl.signal,
            headers: {
              'X-Requested-With': 'RelayDrop',
              'Content-Type': 'application/octet-stream',
              ...(sha256 ? { 'X-Chunk-SHA256': sha256 } : {}),
            },
            body: slice,
          });
          this.controllers.delete(ctrl);

          if (!res.ok) {
            const errData = await res.json().catch(() => null);
            if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
              const fatal = new Error(errData?.error?.message || `Chunk #${index} rejected (${res.status})`);
              fatal.fatal = true;
              throw fatal;
            }
            throw new Error(errData?.error?.message || `Server error (${res.status})`);
          }

          const payload = await res.json();
          if (payload.skipped) {
            this.chunkStates[index] = 'skipped';
            this.skippedCount += 1;
          } else {
            this.chunkStates[index] = 'done';
          }
          this.completedBytes += expectedSize;
          this.doneCount += 1;
          this.emitProgress('UPLOADING CHUNKS');
          return true;
        } catch (err) {
          this.controllers.delete(ctrl);
          if (this.paused || this.aborted || err.name === 'AbortError') return false;
          if (err.fatal) throw err;

          attempt += 1;
          this.chunkStates[index] = 'error';
          this.emitProgress(`RETRYING CHUNK #${index + 1} (ATTEMPT ${attempt}/${MAX_RETRIES})`);
          if (attempt > MAX_RETRIES) {
            throw new Error(`Chunk #${index + 1} failed after ${MAX_RETRIES} retries. Your progress is saved — click Resume when connected.`);
          }
          const backoff = Math.min(8000, 450 * Math.pow(2, attempt - 1)) + Math.random() * 350;
          await sleep(backoff);
        }
      }
      return false;
    }

    async runQueue() {
      if (this.aborted || this.paused) return;

      const pendingIndices = [];
      for (let i = 0; i < this.totalChunks; i += 1) {
        if (this.chunkStates[i] !== 'done' && this.chunkStates[i] !== 'skipped') {
          pendingIndices.push(i);
        }
      }

      if (pendingIndices.length === 0) {
        await this.finalize();
        return;
      }

      let cursor = 0;
      let firstError = null;

      const worker = async () => {
        while (!this.paused && !this.aborted && !firstError) {
          const idx = cursor;
          cursor += 1;
          if (idx >= pendingIndices.length) break;
          const chunkIndex = pendingIndices[idx];
          try {
            await this.uploadSingleChunk(chunkIndex);
          } catch (err) {
            firstError = err;
            this.paused = true;
            for (const c of this.controllers) c.abort();
            this.controllers.clear();
            break;
          }
        }
      };

      const workers = Array.from({ length: Math.min(CONCURRENCY, pendingIndices.length) }, () => worker());
      await Promise.all(workers);

      if (this.aborted) return;
      if (firstError) {
        if (this.cb.onError) this.cb.onError(firstError);
        return;
      }
      if (this.paused) return;

      // Double-check every chunk is done before finalizing
      const allDone = this.chunkStates.every((s) => s === 'done' || s === 'skipped');
      if (allDone) {
        await this.finalize();
      }
    }

    async finalize() {
      this.emitProgress('VERIFYING SHA-256 & ASSEMBLING FILE');
      const res = await apiJson(`/api/uploads/${this.uploadId}/complete`, {
        method: 'POST',
      });
      if (this.cb.onComplete) this.cb.onComplete(res.file);
    }
  }

  window.RelayUploader = {
    MultipartUploader,
    buildFingerprint,
    apiJson,
  };
})();
