(() => {
  'use strict';

  const overlay = document.getElementById('intro-overlay');
  const nameEl = document.getElementById('intro-name');
  const skipBtn = document.getElementById('intro-skip');
  const soundBtn = document.getElementById('intro-sound-btn');
  const soundLabel = document.getElementById('intro-sound-label');
  const barFill = document.getElementById('intro-bar-fill');
  const particlesEl = document.getElementById('intro-particles');

  const INTRO_DURATION_MS = 2850;
  let exitTimer = null;
  let progressRaf = null;
  let startTime = 0;
  let dismissed = false;
  let audioBlockedByBrowser = false;

  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function syncSoundButton(needsGesture = false) {
    if (!soundBtn || !window.RelayAudio) return;
    const enabled = window.RelayAudio.isEnabled();
    const onIco = soundBtn.querySelector('.snd-on-ico');
    const offIco = soundBtn.querySelector('.snd-off-ico');

    if (needsGesture && enabled) {
      soundBtn.classList.add('needs-gesture');
      if (soundLabel) soundLabel.textContent = 'Tap for Sound';
      if (onIco) onIco.classList.remove('hidden');
      if (offIco) offIco.classList.add('hidden');
      return;
    }

    soundBtn.classList.remove('needs-gesture');
    if (soundLabel) soundLabel.textContent = enabled ? 'Sound On' : 'Muted';
    if (onIco) onIco.classList.toggle('hidden', !enabled);
    if (offIco) offIco.classList.toggle('hidden', enabled);
  }

  function buildSplitLetters() {
    if (!nameEl) return;
    const words = nameEl.querySelectorAll('.name-word');
    let globalIdx = 0;

    words.forEach((wordEl) => {
      const text = wordEl.dataset.word || wordEl.textContent.trim();
      wordEl.textContent = '';
      for (const ch of text) {
        const mask = document.createElement('span');
        mask.className = 'intro-char-mask';
        const inner = document.createElement('span');
        inner.className = 'intro-char';
        inner.textContent = ch;
        const delay = (0.18 + globalIdx * 0.085).toFixed(3);
        inner.style.setProperty('--d', `${delay}s`);
        mask.appendChild(inner);
        wordEl.appendChild(mask);
        globalIdx += 1;
      }
    });
  }

  function spawnSparks() {
    if (!particlesEl) return;
    particlesEl.textContent = '';
    const count = 26;
    for (let i = 0; i < count; i += 1) {
      const spark = document.createElement('span');
      spark.className = 'intro-spark';
      spark.style.left = `${12 + Math.random() * 76}%`;
      spark.style.top = `${25 + Math.random() * 55}%`;
      spark.style.animationDelay = `${(Math.random() * 1.1).toFixed(2)}s`;
      spark.style.animationDuration = `${(1.8 + Math.random() * 1.4).toFixed(2)}s`;
      const size = Math.random() * 2.5 + 1.5;
      spark.style.width = `${size}px`;
      spark.style.height = `${size}px`;
      particlesEl.appendChild(spark);
    }
  }

  function animateBar(now) {
    if (dismissed || !barFill) return;
    const elapsed = now - startTime;
    const pct = Math.min(100, (elapsed / INTRO_DURATION_MS) * 100);
    barFill.style.width = `${pct.toFixed(1)}%`;
    if (elapsed < INTRO_DURATION_MS) {
      progressRaf = window.requestAnimationFrame(animateBar);
    }
  }

  function dismissIntro() {
    if (dismissed || !overlay) return;
    dismissed = true;
    clearTimeout(exitTimer);
    if (progressRaf) window.cancelAnimationFrame(progressRaf);
    if (window.RelayAudio) window.RelayAudio.stopAll(260);
    overlay.classList.add('is-exit');
    document.body.classList.remove('intro-active');
    window.dispatchEvent(new CustomEvent('relaydrop:intro-done'));
  }

  function triggerAudio() {
    if (!window.RelayAudio) return;
    if (!window.RelayAudio.isEnabled()) {
      syncSoundButton(false);
      return;
    }
    window.RelayAudio.playIntroSound().then((played) => {
      audioBlockedByBrowser = !played;
      syncSoundButton(audioBlockedByBrowser);
    });
  }

  function playIntro() {
    if (!overlay) return;
    dismissed = false;
    clearTimeout(exitTimer);
    if (progressRaf) window.cancelAnimationFrame(progressRaf);

    if (reducedMotion) {
      dismissIntro();
      return;
    }

    overlay.classList.remove('is-exit');
    document.body.classList.add('intro-active');

    buildSplitLetters();
    spawnSparks();

    const animTargets = overlay.querySelectorAll('.intro-eyebrow, .intro-beam, .intro-sub, .intro-ring');
    animTargets.forEach((el) => {
      el.style.animation = 'none';
      void el.offsetHeight;
      el.style.animation = '';
    });

    if (barFill) barFill.style.width = '0%';
    startTime = performance.now();
    progressRaf = window.requestAnimationFrame(animateBar);
    exitTimer = setTimeout(dismissIntro, INTRO_DURATION_MS);

    triggerAudio();
  }

  if (soundBtn) {
    soundBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!window.RelayAudio) return;
      // If autoplay blocked sound, tapping unlocks & plays sound immediately instead of muting
      if (audioBlockedByBrowser && window.RelayAudio.isEnabled()) {
        audioBlockedByBrowser = false;
        window.RelayAudio.playIntroSound().then((played) => {
          syncSoundButton(!played);
        });
        return;
      }
      const nowEnabled = window.RelayAudio.toggle();
      syncSoundButton(false);
      if (nowEnabled && !dismissed) {
        triggerAudio();
      }
    });
  }

  if (skipBtn) {
    skipBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      dismissIntro();
    });
  }

  if (overlay) {
    overlay.addEventListener('click', () => {
      if (performance.now() - startTime > 350) dismissIntro();
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !dismissed) dismissIntro();
  });

  window.RelayIntro = { replay: playIntro, dismiss: dismissIntro };
  syncSoundButton(false);
  playIntro();
})();
