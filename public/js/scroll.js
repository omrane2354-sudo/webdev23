(() => {
  'use strict';

  const revealTargets = document.querySelectorAll('.reveal-up, .reveal-scale, .reveal-left, .reveal-right');

  function triggerVisible(el) {
    el.classList.add('is-visible');
  }

  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          triggerVisible(entry.target);
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12, rootMargin: '0px 0px -40px 0px' }
  );

  function startReveals() {
    revealTargets.forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.96) {
        triggerVisible(el);
      } else {
        observer.observe(el);
      }
    });
  }

  window.addEventListener('relaydrop:intro-done', startReveals, { once: true });
  // Fallback if intro already finished or reduced motion skipped it
  setTimeout(startReveals, 3200);

  // Metric count-up animation when scrolled into view
  const metrics = document.querySelectorAll('.metric-val[data-count]');
  const metricObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const el = entry.target;
        const target = Number(el.dataset.count || 0);
        const prefix = el.dataset.prefix || '';
        const suffix = el.dataset.suffix || '';
        const duration = 1100;
        const start = performance.now();

        function tick(now) {
          const progress = Math.min(1, (now - start) / duration);
          const eased = 1 - Math.pow(1 - progress, 3);
          const val = Math.round(target * eased);
          el.textContent = `${prefix}${val}${suffix}`;
          if (progress < 1) window.requestAnimationFrame(tick);
        }
        window.requestAnimationFrame(tick);
        metricObserver.unobserve(el);
      });
    },
    { threshold: 0.4 }
  );
  metrics.forEach((el) => metricObserver.observe(el));

  // Decorative animated chunk matrix on the hero preview card
  const heroMatrix = document.getElementById('hero-preview-matrix');
  if (heroMatrix) {
    const TOTAL = 48;
    const cells = [];
    for (let i = 0; i < TOTAL; i += 1) {
      const cell = document.createElement('div');
      cell.className = 'pm-cell';
      heroMatrix.appendChild(cell);
      cells.push(cell);
    }

    let cursor = 0;
    function stepMatrix() {
      cells.forEach((c, i) => {
        c.className = 'pm-cell';
        if (i < cursor) {
          c.classList.add(i % 7 === 0 || i % 11 === 0 ? 'skipped' : 'done');
        } else if (i === cursor || i === cursor + 1) {
          c.classList.add('active');
        }
      });
      cursor += 1;
      if (cursor > TOTAL + 6) cursor = 0;
    }

    stepMatrix();
    setInterval(stepMatrix, 260);
  }
})();
