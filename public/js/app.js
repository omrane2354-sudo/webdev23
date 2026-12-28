(() => {
  'use strict';

  const { MultipartUploader, buildFingerprint, apiJson } = window.RelayUploader;
  const MAX_FILE_BYTES = 500 * 1024 * 1024;
  const TAB_ORDER = ['send', 'receive', 'files', 'history'];

  const state = {
    user: null,
    activeTab: 'send',
    selectedFile: null,
    uploader: null,
    lastUploadedFile: null,
    currentFilter: 'all',
    currentSearch: '',
    currentHistoryFilter: 'all',
    pendingResumeUpload: null,
    authMode: 'login',
    filesCache: [],
  };

  // ---------------- DOM Helpers ----------------
  const $ = (id) => document.getElementById(id);

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    const val = bytes / Math.pow(1024, i);
    return `${val >= 100 || i === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[i]}`;
  }

  function formatEta(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '—';
    if (seconds < 60) return `${Math.ceil(seconds)}s`;
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}m ${s}s`;
  }

  function formatRemainingTime(expiresAt) {
    const diff = expiresAt - Date.now();
    if (diff <= 0) return 'Expired';
    const mins = Math.floor(diff / 60000);
    if (mins < 60) return `${Math.max(1, mins)}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 48) return `${hrs}h ${mins % 60}m`;
    return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
  }

  function formatTimeAgo(ts) {
    const diff = Math.max(0, Date.now() - ts);
    const s = Math.floor(diff / 1000);
    if (s < 60) return 'Just now';
    if (s < 3600) return `${Math.floor(s / 60)}m ago`;
    if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
    return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function fileExt(name) {
    const idx = String(name || '').lastIndexOf('.');
    if (idx <= 0 || idx === name.length - 1) return 'BIN';
    return name.slice(idx + 1).slice(0, 4).toUpperCase();
  }

  function normalizeCodeInput(value) {
    // Support pasting full URL containing #code=XXXX-XXXX
    const urlMatch = /code=([A-Za-z0-9-]+)/.exec(value);
    const raw = (urlMatch ? urlMatch[1] : value).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
    if (raw.length <= 4) return raw;
    const chunks = [];
    for (let i = 0; i < raw.length; i += 4) chunks.push(raw.slice(i, i + 4));
    return chunks.join('-');
  }

  function shareUrlFor(code) {
    return `${window.location.origin}/#code=${encodeURIComponent(code)}`;
  }

  // ---------------- Toast & Confirm ----------------
  function showToast(message, type = 'info') {
    const stack = $('toast-stack');
    const toast = el('div', `toast ${type}`, message);
    stack.appendChild(toast);
    setTimeout(() => {
      toast.classList.add('out');
      setTimeout(() => toast.remove(), 260);
    }, 3400);
  }

  async function copyText(text, label = 'Copied to clipboard') {
    try {
      await navigator.clipboard.writeText(text);
      showToast(label, 'success');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      showToast(label, 'success');
    }
  }

  let confirmResolve = null;
  function confirmDialog({ title, message, confirmText = 'Confirm' }) {
    $('confirm-title').textContent = title;
    $('confirm-msg').textContent = message;
    $('confirm-ok').textContent = confirmText;
    $('confirm-modal').classList.remove('hidden');
    return new Promise((resolve) => {
      confirmResolve = resolve;
    });
  }

  function closeConfirm(result) {
    $('confirm-modal').classList.add('hidden');
    if (confirmResolve) {
      confirmResolve(result);
      confirmResolve = null;
    }
  }

  $('confirm-cancel').addEventListener('click', () => closeConfirm(false));
  $('confirm-ok').addEventListener('click', () => closeConfirm(true));
  $('confirm-modal').addEventListener('click', (e) => {
    if (e.target === $('confirm-modal')) closeConfirm(false);
  });

  // ---------------- Tabs ----------------
  function switchTab(tab, scrollIntoView = false) {
    if (!TAB_ORDER.includes(tab)) return;
    state.activeTab = tab;

    const idx = TAB_ORDER.indexOf(tab);
    $('tab-indicator').style.transform = `translateX(${idx * 100}%)`;

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `panel-${tab}`);
    });

    if (scrollIntoView) {
      document.getElementById('workspace').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }

    if (state.user) {
      if (tab === 'send') loadRecoverableUploads();
      if (tab === 'files') loadFiles();
      if (tab === 'history') loadHistory();
    }
  }

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('hero-send-btn').addEventListener('click', () => switchTab('send', true));
  $('hero-receive-btn').addEventListener('click', () => switchTab('receive', true));
  $('btn-empty-send').addEventListener('click', () => switchTab('send'));
  $('btn-manage-uploaded').addEventListener('click', () => switchTab('files'));

  // Replay intro buttons
  const replay = () => window.RelayIntro && window.RelayIntro.replay();
  $('btn-replay-intro').addEventListener('click', replay);
  $('footer-replay-intro').addEventListener('click', replay);
  const creatorReplayBtn = $('creator-replay-btn');
  if (creatorReplayBtn) creatorReplayBtn.addEventListener('click', replay);

  // ---------------- Connectivity Monitor ----------------
  function syncNetworkBanner() {
    const online = navigator.onLine;
    $('net-banner').classList.toggle('hidden', online);
    if (online && state.uploader && state.uploader.paused) {
      $('net-banner-text').textContent = 'Connection restored.';
    }
  }
  window.addEventListener('offline', () => {
    syncNetworkBanner();
    showToast('You are offline. Active uploads will retry automatically when back online.', 'info');
  });
  window.addEventListener('online', () => {
    syncNetworkBanner();
    showToast('Connection restored!', 'success');
  });
  syncNetworkBanner();

  // ---------------- Auth Modal & State ----------------
  function setAuthMode(mode) {
    state.authMode = mode;
    const isReg = mode === 'register';
    document.querySelectorAll('.modal-tab').forEach((t) => t.classList.toggle('active', t.dataset.authTab === mode));
    $('auth-name-field').classList.toggle('hidden', !isReg);
    $('auth-modal-title').textContent = isReg ? 'Create your account' : 'Welcome back';
    $('auth-modal-sub').textContent = isReg
      ? 'Start uploading up to 500 MB with resumable sharing codes.'
      : 'Sign in to upload files and manage sharing codes.';
    $('auth-submit-btn').textContent = isReg ? 'Create Account' : 'Sign In';
    $('auth-password').setAttribute('autocomplete', isReg ? 'new-password' : 'current-password');
    $('auth-error').classList.add('hidden');
  }

  function openAuthModal(mode = 'login') {
    setAuthMode(mode);
    $('auth-modal').classList.remove('hidden');
    setTimeout(() => (mode === 'register' ? $('auth-name') : $('auth-email')).focus(), 50);
  }

  function closeAuthModal() {
    $('auth-modal').classList.add('hidden');
  }

  $('btn-open-login').addEventListener('click', () => openAuthModal('login'));
  $('btn-open-register').addEventListener('click', () => openAuthModal('register'));
  $('gate-login-btn').addEventListener('click', () => openAuthModal('login'));
  $('gate-register-btn').addEventListener('click', () => openAuthModal('register'));
  document.querySelectorAll('[data-open-auth]').forEach((b) => {
    b.addEventListener('click', () => openAuthModal(b.dataset.openAuth));
  });
  $('auth-modal-close').addEventListener('click', closeAuthModal);
  $('auth-modal').addEventListener('click', (e) => {
    if (e.target === $('auth-modal')) closeAuthModal();
  });
  document.querySelectorAll('.modal-tab').forEach((t) => {
    t.addEventListener('click', () => setAuthMode(t.dataset.authTab));
  });

  function updateAuthUI() {
    const loggedIn = Boolean(state.user);
    $('nav-auth-out').classList.toggle('hidden', loggedIn);
    $('nav-auth-in').classList.toggle('hidden', !loggedIn);

    $('send-auth-gate').classList.toggle('hidden', loggedIn);
    $('send-content').classList.toggle('hidden', !loggedIn);

    $('files-auth-gate').classList.toggle('hidden', loggedIn);
    $('files-content').classList.toggle('hidden', !loggedIn);

    $('history-auth-gate').classList.toggle('hidden', loggedIn);
    $('history-content').classList.toggle('hidden', !loggedIn);

    if (loggedIn) {
      $('nav-user-name').textContent = state.user.name;
      $('nav-user-avatar').textContent = state.user.name.trim().charAt(0).toUpperCase() || 'U';
      loadRecoverableUploads();
      loadFiles();
      if (state.activeTab === 'history') loadHistory();
    } else {
      $('tab-files-count').classList.add('hidden');
      $('recovery-box').classList.add('hidden');
    }
  }

  $('auth-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errorEl = $('auth-error');
    errorEl.classList.add('hidden');
    const submitBtn = $('auth-submit-btn');
    submitBtn.disabled = true;

    const email = $('auth-email').value.trim();
    const password = $('auth-password').value;
    const name = $('auth-name').value.trim();

    try {
      const endpoint = state.authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const payload = state.authMode === 'register' ? { name, email, password } : { email, password };
      const res = await apiJson(endpoint, { method: 'POST', body: JSON.stringify(payload) });
      state.user = res.user;
      $('auth-form').reset();
      closeAuthModal();
      updateAuthUI();
      showToast(state.authMode === 'register' ? `Welcome, ${res.user.name}!` : `Signed in as ${res.user.name}.`, 'success');
    } catch (err) {
      errorEl.textContent = err.message;
      errorEl.classList.remove('hidden');
    } finally {
      submitBtn.disabled = false;
    }
  });

  $('btn-logout').addEventListener('click', async () => {
    if (state.uploader) {
      const ok = await confirmDialog({
        title: 'Sign out?',
        message: 'An upload is in progress. Verified chunks stay saved and can be resumed after signing back in.',
        confirmText: 'Sign Out',
      });
      if (!ok) return;
      state.uploader.pause();
      state.uploader = null;
    }
    try {
      await apiJson('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore
    }
    state.user = null;
    updateAuthUI();
    showToast('Signed out.', 'info');
  });

  async function hydrateSession() {
    try {
      const res = await apiJson('/api/auth/me');
      state.user = res.user;
    } catch {
      state.user = null;
    }
    updateAuthUI();
  }

  // ---------------- Send / Multipart Upload ----------------
  const dropzone = $('dropzone');
  const fileInput = $('file-input');
  const resumeInput = $('resume-file-input');

  function setSelectedFile(file) {
    if (!file) {
      state.selectedFile = null;
      $('dropzone-idle').classList.remove('hidden');
      $('selected-file-view').classList.add('hidden');
      $('btn-start-upload').disabled = true;
      return;
    }
    if (file.size <= 0) {
      showToast('Empty (0 byte) files cannot be uploaded.', 'error');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      showToast('File exceeds the 500 MB limit.', 'error');
      return;
    }
    state.selectedFile = file;
    const chunkSize = Number($('opt-chunk-size').value);
    const totalChunks = Math.ceil(file.size / chunkSize);

    $('selected-file-ext').textContent = fileExt(file.name);
    $('selected-file-name').textContent = file.name;
    $('selected-file-meta').textContent = `${formatBytes(file.size)} · ${totalChunks} chunk${totalChunks === 1 ? '' : 's'} of ${formatBytes(chunkSize)}`;
    $('dropzone-idle').classList.add('hidden');
    $('selected-file-view').classList.remove('hidden');
    $('btn-start-upload').disabled = false;
    $('share-ticket').classList.add('hidden');
  }

  dropzone.addEventListener('click', (e) => {
    if (e.target.closest('#btn-clear-file')) return;
    fileInput.click();
  });
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      fileInput.click();
    }
  });
  fileInput.addEventListener('change', () => {
    if (fileInput.files && fileInput.files[0]) setSelectedFile(fileInput.files[0]);
  });
  $('btn-clear-file').addEventListener('click', (e) => {
    e.stopPropagation();
    fileInput.value = '';
    setSelectedFile(null);
  });
  $('opt-chunk-size').addEventListener('change', () => {
    if (state.selectedFile) setSelectedFile(state.selectedFile);
  });

  ['dragenter', 'dragover'].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach((evt) => {
    dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      dropzone.classList.remove('dragover');
    });
  });
  dropzone.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) setSelectedFile(file);
  });

  let chunkCellEls = [];
  function renderChunkGrid(totalChunks) {
    const grid = $('chunk-grid');
    grid.textContent = '';
    chunkCellEls = [];
    // Cap visual cell elements at 256 for silky 60fps even on huge 500MB/1MB files
    const displayCount = Math.min(totalChunks, 256);
    for (let i = 0; i < displayCount; i += 1) {
      const cell = el('div', 'chunk-cell');
      cell.title = totalChunks > displayCount ? `Chunk bucket ${i + 1}` : `Chunk #${i + 1}`;
      grid.appendChild(cell);
      chunkCellEls.push(cell);
    }
  }

  function updateChunkGrid(chunkStates) {
    const total = chunkStates.length;
    const displayCount = chunkCellEls.length;
    if (!displayCount || !total) return;

    if (total === displayCount) {
      for (let i = 0; i < total; i += 1) {
        chunkCellEls[i].className = `chunk-cell ${chunkStates[i]}`;
      }
      return;
    }

    const bucketSize = total / displayCount;
    for (let i = 0; i < displayCount; i += 1) {
      const start = Math.floor(i * bucketSize);
      const end = Math.min(total, Math.ceil((i + 1) * bucketSize));
      let cls = 'done';
      let hasSkipped = false;
      for (let j = start; j < end; j += 1) {
        const s = chunkStates[j];
        if (s === 'error') { cls = 'error'; break; }
        if (s === 'uploading') { cls = 'uploading'; break; }
        if (s === 'pending') { cls = 'pending'; }
        if (s === 'skipped') { hasSkipped = true; }
      }
      if (cls === 'done' && hasSkipped) cls = 'skipped';
      chunkCellEls[i].className = `chunk-cell ${cls}`;
    }
  }

  async function launchUpload(file, forceChunkSize = null) {
    if (!state.user) return openAuthModal('login');

    const chunkSize = forceChunkSize || Number($('opt-chunk-size').value);
    const expiresInSeconds = Number($('opt-expiry').value);
    const maxDownloads = $('opt-max-dl').value;
    const simulateDrop = $('opt-simulate-drop').checked;

    $('btn-start-upload').disabled = true;
    $('share-ticket').classList.add('hidden');
    $('transfer-card').classList.remove('hidden');
    $('transfer-filename').textContent = file.name;
    $('transfer-stage-label').textContent = 'INITIALIZING MULTIPART SESSION';
    $('transfer-pct').textContent = '0%';
    $('transfer-bar').style.width = '0%';
    $('btn-pause-upload').classList.remove('hidden');
    $('btn-resume-upload').classList.add('hidden');

    const uploader = new MultipartUploader(
      file,
      { chunkSize, expiresInSeconds, maxDownloads, simulateDrop },
      {
        onInit(upload) {
          renderChunkGrid(upload.totalChunks);
        },
        onNotice(msg) {
          showToast(msg, 'info');
        },
        onProgress(p) {
          $('transfer-stage-label').textContent = p.stage;
          $('transfer-pct').textContent = `${Math.round(p.pct)}%`;
          $('transfer-bar').style.width = `${p.pct.toFixed(1)}%`;
          $('stat-bytes').textContent = `${formatBytes(p.completedBytes)} / ${formatBytes(p.totalBytes)}`;
          $('stat-speed').textContent = p.speedBps > 0 ? `${formatBytes(p.speedBps)}/s` : '—';
          $('stat-eta').textContent = formatEta(p.etaSeconds);
          $('stat-chunks').textContent = `${p.doneChunks} / ${p.totalChunks}`;
          $('stat-skipped').textContent = String(p.skippedChunks);
          updateChunkGrid(p.chunkStates);
        },
        onComplete(savedFile) {
          state.uploader = null;
          state.lastUploadedFile = savedFile;
          $('transfer-card').classList.add('hidden');
          $('btn-start-upload').disabled = false;
          setSelectedFile(null);
          fileInput.value = '';
          renderShareTicket(savedFile);
          showToast(`Upload complete! Code: ${savedFile.shareCode}`, 'success');
          loadRecoverableUploads();
          loadFiles();
        },
        onError(err) {
          $('transfer-stage-label').textContent = 'INTERRUPTED — PROGRESS SAVED';
          $('btn-pause-upload').classList.add('hidden');
          $('btn-resume-upload').classList.remove('hidden');
          showToast(err.message, 'error');
          loadRecoverableUploads();
        },
      }
    );

    state.uploader = uploader;
    try {
      await uploader.start();
    } catch (err) {
      $('transfer-stage-label').textContent = 'FAILED TO INITIALIZE';
      $('btn-start-upload').disabled = false;
      showToast(err.message, 'error');
    }
  }

  function renderShareTicket(file) {
    $('ticket-file-name').textContent = `${file.originalName} (${formatBytes(file.sizeBytes)})`;
    $('ticket-code').textContent = file.shareCode;
    $('ticket-expires').textContent = formatRemainingTime(file.expiresAt);
    $('ticket-limit').textContent = file.maxDownloads === null ? 'Unlimited' : `${file.maxDownloads} download(s)`;
    $('ticket-hash').textContent = file.sha256;
    $('ticket-hash').title = file.sha256;
    $('share-ticket').classList.remove('hidden');
  }

  $('btn-start-upload').addEventListener('click', () => {
    if (state.selectedFile) launchUpload(state.selectedFile);
  });

  $('btn-pause-upload').addEventListener('click', () => {
    if (!state.uploader) return;
    state.uploader.pause();
    $('btn-pause-upload').classList.add('hidden');
    $('btn-resume-upload').classList.remove('hidden');
  });

  $('btn-resume-upload').addEventListener('click', () => {
    if (!state.uploader) return;
    $('btn-resume-upload').classList.add('hidden');
    $('btn-pause-upload').classList.remove('hidden');
    state.uploader.resume();
  });

  $('btn-cancel-upload').addEventListener('click', async () => {
    if (!state.uploader) return;
    const ok = await confirmDialog({
      title: 'Abort upload?',
      message: 'This will discard all uploaded chunks for this transfer session.',
      confirmText: 'Abort Upload',
    });
    if (!ok) return;
    await state.uploader.abort();
    state.uploader = null;
    $('transfer-card').classList.add('hidden');
    $('btn-start-upload').disabled = !state.selectedFile;
    showToast('Upload aborted.', 'info');
    loadRecoverableUploads();
  });

  $('btn-copy-code').addEventListener('click', () => {
    if (state.lastUploadedFile) copyText(state.lastUploadedFile.shareCode, 'Sharing code copied!');
  });
  $('btn-copy-link').addEventListener('click', () => {
    if (state.lastUploadedFile) copyText(shareUrlFor(state.lastUploadedFile.shareCode), 'Direct share link copied!');
  });
  $('btn-send-another').addEventListener('click', () => {
    $('share-ticket').classList.add('hidden');
    fileInput.click();
  });

  // ---------------- Recoverable Interrupted Uploads ----------------
  async function loadRecoverableUploads() {
    if (!state.user) return;
    try {
      const res = await apiJson('/api/uploads');
      const active = (res.uploads || []).filter((u) => !state.uploader || u.id !== state.uploader.uploadId);
      const box = $('recovery-box');
      const list = $('recovery-list');
      list.textContent = '';

      if (active.length === 0) {
        box.classList.add('hidden');
        return;
      }

      box.classList.remove('hidden');
      for (const up of active) {
        const row = el('div', 'recovery-item');
        const meta = el('div', 'recovery-meta');
        meta.appendChild(el('strong', '', up.originalName));
        const pct = up.totalSize ? Math.round((up.bytesUploaded / up.totalSize) * 100) : 0;
        meta.appendChild(
          el('span', '', `${up.uploadedChunks.length}/${up.totalChunks} chunks saved (${pct}%) · ${formatBytes(up.totalSize)}`)
        );

        const actions = el('div', 'recovery-actions');
        const resumeBtn = el('button', 'btn btn-primary btn-sm', 'Resume');
        resumeBtn.type = 'button';
        resumeBtn.addEventListener('click', () => {
          state.pendingResumeUpload = up;
          resumeInput.value = '';
          resumeInput.click();
        });

        const dropBtn = el('button', 'btn btn-danger-ghost btn-sm', 'Discard');
        dropBtn.type = 'button';
        dropBtn.addEventListener('click', async () => {
          const ok = await confirmDialog({
            title: 'Discard partial upload?',
            message: `Saved chunks for "${up.originalName}" will be permanently removed.`,
            confirmText: 'Discard',
          });
          if (!ok) return;
          await apiJson(`/api/uploads/${up.id}`, { method: 'DELETE' });
          showToast('Partial upload discarded.', 'info');
          loadRecoverableUploads();
        });

        actions.append(resumeBtn, dropBtn);
        row.append(meta, actions);
        list.appendChild(row);
      }
    } catch {
      // ignore transient failures
    }
  }

  resumeInput.addEventListener('change', () => {
    const file = resumeInput.files?.[0];
    const target = state.pendingResumeUpload;
    state.pendingResumeUpload = null;
    if (!file || !target) return;

    const fp = buildFingerprint(file);
    if (file.size !== target.totalSize || (target.fileFingerprint && fp !== target.fileFingerprint && file.name !== target.originalName)) {
      showToast(`Please select the exact original file "${target.originalName}" (${formatBytes(target.totalSize)}).`, 'error');
      return;
    }

    setSelectedFile(file);
    launchUpload(file, target.chunkSize);
  });

  // ---------------- Receive / Retrieve by Code ----------------
  const codeInput = $('receive-code-input');
  codeInput.addEventListener('input', () => {
    const formatted = normalizeCodeInput(codeInput.value);
    if (codeInput.value !== formatted) codeInput.value = formatted;
  });

  async function lookupShareCode(raw) {
    const formatted = normalizeCodeInput(raw);
    codeInput.value = formatted;
    $('receive-error').classList.add('hidden');
    $('receive-result').classList.add('hidden');

    if (formatted.replace(/-/g, '').length < 4) {
      $('receive-error-title').textContent = 'Invalid sharing code';
      $('receive-error-msg').textContent = 'Please enter a valid temporary sharing code (e.g. R8KM-4V9X).';
      $('receive-error').classList.remove('hidden');
      return;
    }

    const btn = $('btn-lookup-code');
    btn.disabled = true;

    try {
      const res = await apiJson(`/api/share/${encodeURIComponent(formatted)}`);
      const f = res.file;
      $('recv-ext').textContent = fileExt(f.originalName);
      $('recv-filename').textContent = f.originalName;
      $('recv-sender').textContent = `Shared by ${f.senderName || 'Verified Sender'}`;
      $('recv-size').textContent = formatBytes(f.sizeBytes);
      $('recv-expiry').textContent = formatRemainingTime(f.expiresAt);
      $('recv-remaining').textContent = f.remainingDownloads === null ? 'Unlimited' : String(f.remainingDownloads);
      $('recv-code').textContent = f.shareCode;
      $('recv-sha').textContent = f.sha256;
      $('btn-download-file').href = `/api/share/${encodeURIComponent(f.shareCode)}/download`;
      $('btn-download-file').setAttribute('download', f.originalName);
      $('receive-result').classList.remove('hidden');
    } catch (err) {
      const titles = {
        CODE_NOT_FOUND: 'Code not found',
        SHARE_REVOKED: 'Access revoked',
        SHARE_EXPIRED: 'Code expired',
        DOWNLOAD_LIMIT_REACHED: 'Download limit reached',
      };
      $('receive-error-title').textContent = titles[err.code] || 'Unavailable';
      $('receive-error-msg').textContent = err.message;
      $('receive-error').classList.remove('hidden');
    } finally {
      btn.disabled = false;
    }
  }

  $('receive-form').addEventListener('submit', (e) => {
    e.preventDefault();
    lookupShareCode(codeInput.value);
  });

  $('btn-copy-sha').addEventListener('click', () => {
    copyText($('recv-sha').textContent, 'SHA-256 checksum copied!');
  });

  $('btn-download-file').addEventListener('click', () => {
    showToast('Download started (supports HTTP 206 resume).', 'info');
    setTimeout(() => {
      if (state.user) loadFiles();
    }, 900);
  });

  // Deep link support: /#code=ABCD-EFGH
  function checkHashDeepLink() {
    const match = /code=([A-Za-z0-9-]+)/.exec(window.location.hash || '');
    if (match) {
      switchTab('receive', true);
      lookupShareCode(match[1]);
    }
  }
  window.addEventListener('hashchange', checkHashDeepLink);

  // ---------------- My Files Management ----------------
  async function loadFiles() {
    if (!state.user) return;
    try {
      const params = new URLSearchParams();
      if (state.currentSearch) params.set('q', state.currentSearch);
      if (state.currentFilter !== 'all') params.set('status', state.currentFilter);

      const res = await apiJson(`/api/files?${params.toString()}`);
      state.filesCache = res.files || [];

      const s = res.stats || {};
      $('kpi-total').textContent = String(s.total || 0);
      $('kpi-active').textContent = String(s.active || 0);
      $('kpi-downloads').textContent = String(s.totalDownloads || 0);
      $('kpi-bytes').textContent = formatBytes(s.totalBytes || 0);

      const badge = $('tab-files-count');
      if ((s.active || 0) > 0) {
        badge.textContent = String(s.active);
        badge.classList.remove('hidden');
      } else {
        badge.classList.add('hidden');
      }

      renderFilesList(state.filesCache);
    } catch {
      // ignore
    }
  }

  function renderFilesList(files) {
    const list = $('files-list');
    const empty = $('files-empty');
    list.textContent = '';

    if (!files.length) {
      empty.classList.remove('hidden');
      return;
    }
    empty.classList.add('hidden');

    const statusLabels = {
      active: 'Active',
      revoked: 'Revoked',
      expired: 'Expired',
      limit_reached: 'Limit Hit',
    };

    for (const f of files) {
      const row = el('div', 'file-row');

      const main = el('div', 'fr-main');
      main.appendChild(el('strong', '', f.originalName));
      main.appendChild(el('span', '', `${formatBytes(f.sizeBytes)} · Uploaded ${formatTimeAgo(f.createdAt)}`));

      const codeWrap = el('div');
      const codeBtn = el('button', 'code-pill-btn', f.shareCode);
      codeBtn.type = 'button';
      codeBtn.title = 'Click to copy code';
      codeBtn.addEventListener('click', () => copyText(f.shareCode, `Copied ${f.shareCode}`));
      codeWrap.appendChild(codeBtn);

      const dlText = f.maxDownloads === null ? `${f.downloadCount} / ∞` : `${f.downloadCount} / ${f.maxDownloads}`;
      const dlCell = el('div', 'fr-cell mono', dlText);
      const expCell = el('div', 'fr-cell', f.status === 'revoked' ? '—' : formatRemainingTime(f.expiresAt));

      const statusWrap = el('div');
      statusWrap.appendChild(el('span', `status-chip chip-${f.status}`, statusLabels[f.status] || f.status));

      const actions = el('div', 'fr-actions');
      const linkBtn = el('button', 'icon-action', 'Link');
      linkBtn.type = 'button';
      linkBtn.addEventListener('click', () => copyText(shareUrlFor(f.shareCode), 'Share link copied!'));

      const extBtn = el('button', 'icon-action', '+24h');
      extBtn.type = 'button';
      extBtn.title = 'Extend expiration by 24 hours';
      extBtn.addEventListener('click', () => fileAction(f.id, 'extend', { addSeconds: 86400 }, 'Expiry extended by 24 hours.'));

      const regenBtn = el('button', 'icon-action', 'New Code');
      regenBtn.type = 'button';
      regenBtn.title = 'Rotate sharing code (invalidates previous code)';
      regenBtn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Regenerate sharing code?',
          message: `The old code "${f.shareCode}" will immediately stop working and a fresh code will be issued.`,
          confirmText: 'Generate New Code',
        });
        if (ok) fileAction(f.id, 'regenerate', null, 'New sharing code generated!');
      });

      let toggleBtn;
      if (f.rawStatus === 'revoked') {
        toggleBtn = el('button', 'icon-action ok', 'Restore');
        toggleBtn.type = 'button';
        toggleBtn.addEventListener('click', () => fileAction(f.id, 'restore', null, 'Access restored.'));
      } else {
        toggleBtn = el('button', 'icon-action warn', 'Revoke');
        toggleBtn.type = 'button';
        toggleBtn.addEventListener('click', async () => {
          const ok = await confirmDialog({
            title: 'Revoke access?',
            message: `Recipients using "${f.shareCode}" will immediately be blocked from downloading.`,
            confirmText: 'Revoke Access',
          });
          if (ok) fileAction(f.id, 'revoke', null, 'Access revoked immediately.');
        });
      }

      const delBtn = el('button', 'icon-action warn', 'Delete');
      delBtn.type = 'button';
      delBtn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: 'Delete file permanently?',
          message: `"${f.originalName}" will be deleted from disk and cannot be recovered.`,
          confirmText: 'Delete File',
        });
        if (!ok) return;
        try {
          await apiJson(`/api/files/${f.id}`, { method: 'DELETE' });
          showToast('File deleted permanently.', 'info');
          loadFiles();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });

      actions.append(linkBtn, extBtn, regenBtn, toggleBtn, delBtn);
      row.append(main, codeWrap, dlCell, expCell, statusWrap, actions);
      list.appendChild(row);
    }
  }

  async function fileAction(fileId, action, body, successMsg) {
    try {
      await apiJson(`/api/files/${fileId}/${action}`, {
        method: 'POST',
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      showToast(successMsg, 'success');
      loadFiles();
      if (state.activeTab === 'history') loadHistory();
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  let searchTimer = null;
  $('files-search').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.currentSearch = e.target.value.trim();
      loadFiles();
    }, 180);
  });

  document.querySelectorAll('#files-filters .chip-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#files-filters .chip-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.currentFilter = btn.dataset.filter;
      loadFiles();
    });
  });

  // ---------------- History Timeline ----------------
  const EVENT_LABELS = {
    upload_started: 'Upload Started',
    upload_resumed: 'Upload Resumed (Saved Chunks Skipped)',
    upload_completed: 'Upload Completed & Code Issued',
    upload_aborted: 'Upload Aborted',
    file_downloaded: 'File Downloaded',
    access_revoked: 'Access Revoked',
    access_restored: 'Access Restored',
    code_regenerated: 'Sharing Code Regenerated',
    expiry_extended: 'Expiration Extended',
    file_deleted: 'File Deleted Permanently',
  };

  async function loadHistory() {
    if (!state.user) return;
    try {
      const params = new URLSearchParams({ limit: '80' });
      if (state.currentHistoryFilter !== 'all') params.set('type', state.currentHistoryFilter);
      const res = await apiJson(`/api/history?${params.toString()}`);
      const events = res.events || [];
      const list = $('history-list');
      const empty = $('history-empty');
      list.textContent = '';

      if (!events.length) {
        empty.classList.remove('hidden');
        return;
      }
      empty.classList.add('hidden');

      for (const ev of events) {
        const item = el('div', 'tl-item');
        item.appendChild(el('span', `tl-dot ${ev.eventType}`));

        const body = el('div', 'tl-body');
        body.appendChild(el('strong', '', EVENT_LABELS[ev.eventType] || ev.eventType));
        const parts = [];
        if (ev.fileName) parts.push(ev.fileName);
        if (ev.shareCode) parts.push(`Code: ${ev.shareCode}`);
        if (ev.bytesCount) parts.push(formatBytes(ev.bytesCount));
        if (ev.ipAddress) parts.push(ev.ipAddress);
        body.appendChild(el('span', '', parts.join(' · ')));

        item.append(body, el('span', 'tl-time', formatTimeAgo(ev.createdAt)));
        list.appendChild(item);
      }
    } catch {
      // ignore
    }
  }

  $('history-filter').addEventListener('change', (e) => {
    state.currentHistoryFilter = e.target.value;
    loadHistory();
  });
  $('btn-refresh-history').addEventListener('click', loadHistory);

  // ---------------- Boot ----------------
  hydrateSession().then(() => {
    checkHashDeepLink();
  });
})();
