(() => {
  'use strict';

  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ================= 1. INTERSECTION REVEALS =================
  const revealTargets = document.querySelectorAll('.reveal-up, .reveal-scale, .reveal-left, .reveal-right');
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add('is-visible');
          observer.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12, rootMargin: '0px 0px -40px 0px' }
  );

  function startReveals() {
    revealTargets.forEach((el) => {
      const rect = el.getBoundingClientRect();
      if (rect.top < window.innerHeight * 0.96) el.classList.add('is-visible');
      else observer.observe(el);
    });
  }
  window.addEventListener('relaydrop:intro-done', startReveals, { once: true });
  setTimeout(startReveals, 3200);

  // ================= 2. METRIC COUNT-UP =================
  const metrics = document.querySelectorAll('.metric-val[data-count]');
  const metricObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const el = entry.target;
        const target = Number(el.dataset.count || 0);
        const prefix = el.dataset.prefix || '';
        const suffix = el.dataset.suffix || '';
        const duration = 1200;
        const start = performance.now();

        function tick(now) {
          const progress = Math.min(1, (now - start) / duration);
          const eased = 1 - Math.pow(1 - progress, 3);
          el.textContent = `${prefix}${Math.round(target * eased)}${suffix}`;
          if (progress < 1) window.requestAnimationFrame(tick);
        }
        window.requestAnimationFrame(tick);
        metricObserver.unobserve(el);
      });
    },
    { threshold: 0.4 }
  );
  metrics.forEach((el) => metricObserver.observe(el));

  // ================= 3. HERO ANIMATED CHUNK MATRIX =================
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
        if (i < cursor) c.classList.add(i % 7 === 0 || i % 11 === 0 ? 'skipped' : 'done');
        else if (i === cursor || i === cursor + 1) c.classList.add('active');
      });
      cursor += 1;
      if (cursor > TOTAL + 6) cursor = 0;
    }
    stepMatrix();
    setInterval(stepMatrix, 260);
  }

  // ================= 4. MOUSE-TRACKED SPOTLIGHT & 3D TILT =================
  const spotlights = document.querySelectorAll('.spotlight-card');
  spotlights.forEach((card) => {
    card.addEventListener('pointermove', (e) => {
      const rect = card.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * 100;
      const y = ((e.clientY - rect.top) / rect.height) * 100;
      card.style.setProperty('--mx', `${x.toFixed(1)}%`);
      card.style.setProperty('--my', `${y.toFixed(1)}%`);

      if (!reducedMotion && card.classList.contains('preview-card')) {
        const rx = ((y - 50) / 50) * -6;
        const ry = ((x - 50) / 50) * 6;
        card.style.transform = `rotateX(${rx.toFixed(2)}deg) rotateY(${ry.toFixed(2)}deg) translateY(-4px)`;
      }
    });
    if (card.classList.contains('preview-card')) {
      card.addEventListener('pointerleave', () => {
        card.style.transform = 'rotateY(-5deg) rotateX(3deg)';
      });
    }
  });

  if (reducedMotion) return;

  // ================= 5. SCROLL-VELOCITY KINETIC MARQUEE =================
  const marqueeTrack = document.getElementById('marquee-track');
  let marqueeOffset = 0;
  let lastScrollY = window.scrollY || 0;
  let scrollVelocity = 0;

  // ================= 6. HERO DEPTH, STICKY JOURNEY, HORIZONTAL PARALLAX & WATERMARK =================
  const heroCopy = document.getElementById('hero-copy');
  const heroVisual = document.getElementById('hero-visual');
  const journeySteps = Array.from(document.querySelectorAll('.journey-step'));
  const journeyStage = document.getElementById('journey-stage');
  const journeySpineFill = document.getElementById('journey-spine-fill');
  const stageStatus = document.getElementById('stage-status');
  const stageDots = Array.from(document.querySelectorAll('.stage-dots span'));
  const parallaxRows = Array.from(document.querySelectorAll('.p-row[data-scroll-x]'));
  const creatorWatermark = document.getElementById('creator-watermark');
  const creatorSection = document.getElementById('creator');

  const STAGE_LABELS = [
    '01 / SLICING PAYLOAD',
    '02 / RECOVERY PROTOCOL',
    '03 / MINTING CODE',
    '04 / STREAM & REVOKE',
  ];

  function updateJourney(vh) {
    if (!journeySteps.length || !journeyStage) return;
    const stepsWrap = journeySteps[0].parentElement;
    const wrapRect = stepsWrap.getBoundingClientRect();
    const totalHeight = Math.max(1, wrapRect.height - vh * 0.45);
    const scrolled = Math.min(totalHeight, Math.max(0, vh * 0.55 - wrapRect.top));
    if (journeySpineFill) {
      journeySpineFill.style.height = `${((scrolled / totalHeight) * 100).toFixed(1)}%`;
    }

    const focusY = vh * 0.46;
    let activeIdx = 0;
    let minDist = Infinity;

    journeySteps.forEach((step, idx) => {
      const r = step.getBoundingClientRect();
      const center = r.top + r.height / 2;
      const dist = Math.abs(center - focusY);
      if (dist < minDist) {
        minDist = dist;
        activeIdx = idx;
      }
    });

    journeySteps.forEach((s, i) => s.classList.toggle('is-active', i === activeIdx));
    journeyStage.dataset.activeChapter = String(activeIdx);
    if (stageStatus) stageStatus.textContent = STAGE_LABELS[activeIdx] || '';
    stageDots.forEach((d, i) => d.classList.toggle('active', i === activeIdx));
  }

  function animateLoop() {
    const sy = window.scrollY || 0;
    const vh = window.innerHeight || 1;
    const delta = sy - lastScrollY;
    lastScrollY = sy;
    scrollVelocity = scrollVelocity * 0.86 + delta * 0.35;

    // Velocity-reactive marquee
    if (marqueeTrack) {
      const baseSpeed = 0.65;
      marqueeOffset -= baseSpeed + Math.max(-5.5, Math.min(5.5, scrollVelocity * 0.25));
      const halfWidth = marqueeTrack.scrollWidth / 2;
      if (halfWidth > 0) {
        if (marqueeOffset <= -halfWidth) marqueeOffset += halfWidth;
        if (marqueeOffset > 0) marqueeOffset -= halfWidth;
      }
      marqueeTrack.style.transform = `translate3d(${marqueeOffset.toFixed(1)}px, 0, 0)`;
    }

    // Hero scroll-scrubbed parallax fade & perspective
    if (heroCopy && heroVisual && sy < vh * 1.4) {
      const p = Math.min(1, sy / (vh * 0.9));
      heroCopy.style.transform = `translate3d(0, ${(p * -56).toFixed(1)}px, 0) scale(${(1 - p * 0.04).toFixed(3)})`;
      heroCopy.style.opacity = String(Math.max(0.15, 1 - p * 0.9));
      heroVisual.style.transform = `translate3d(0, ${(p * -82).toFixed(1)}px, 0) scale(${(1 - p * 0.05).toFixed(3)})`;
    }

    // Sticky scrollytelling chapter scrub
    updateJourney(vh);

    // Opposing horizontal scroll parallax rows
    parallaxRows.forEach((row) => {
      const rect = row.getBoundingClientRect();
      const progress = (vh - rect.top) / (vh + rect.height);
      const clamped = Math.max(-0.2, Math.min(1.2, progress));
      const distance = Number(row.dataset.scrollX || 0);
      const baseShift = distance < 0 ? 40 : -220;
      const x = baseShift + clamped * distance;
      row.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`;
    });

    // Editorial giant watermark glide
    if (creatorWatermark && creatorSection) {
      const rect = creatorSection.getBoundingClientRect();
      const progress = (vh - rect.top) / (vh + rect.height);
      const offset = (progress - 0.5) * 240;
      creatorWatermark.style.transform = `translate(-50%, -50%) translate3d(${offset.toFixed(1)}px, 0, 0)`;
    }

    window.requestAnimationFrame(animateLoop);
  }

  window.requestAnimationFrame(animateLoop);
})();
