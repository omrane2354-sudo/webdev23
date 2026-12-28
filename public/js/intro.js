(() => {
  'use strict';

  const overlay = document.getElementById('intro-overlay');
  const nameEl = document.getElementById('intro-name');
  const skipBtn = document.getElementById('intro-skip');
  const barFill = document.getElementById('intro-bar-fill');
  const particlesEl = document.getElementById('intro-particles');

  const INTRO_DURATION_MS = 2850;
  let exitTimer = null;
  let progressRaf = null;
  let startTime = 0;
  let dismissed = false;

  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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
    const count = 24;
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
    overlay.classList.add('is-exit');
    document.body.classList.remove('intro-active');
    window.dispatchEvent(new CustomEvent('relaydrop:intro-done'));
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

    // Reset overlay CSS animations cleanly on replay
    overlay.classList.remove('is-exit');
    document.body.classList.add('intro-active');

    buildSplitLetters();
    spawnSparks();

    // Retrigger eyebrow, beam, subtitle animations
    const animTargets = overlay.querySelectorAll('.intro-eyebrow, .intro-beam, .intro-sub');
    animTargets.forEach((el) => {
      el.style.animation = 'none';
      void el.offsetHeight;
      el.style.animation = '';
    });

    if (barFill) barFill.style.width = '0%';
    startTime = performance.now();
    progressRaf = window.requestAnimationFrame(animateBar);
    exitTimer = setTimeout(dismissIntro, INTRO_DURATION_MS);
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
  playIntro();
})();
