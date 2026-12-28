(() => {
  'use strict';

  const canvas = document.getElementById('bg-canvas');
  const progressBar = document.getElementById('scroll-progress');
  const scrollPctLabel = document.getElementById('scroll-percent');
  const navbar = document.getElementById('navbar');
  const auroras = [
    { el: document.getElementById('aurora-1'), mx: 0.09, my: 0.08 },
    { el: document.getElementById('aurora-2'), mx: -0.07, my: -0.06 },
    { el: document.getElementById('aurora-3'), mx: 0.06, my: -0.1 },
    { el: document.getElementById('aurora-4'), mx: -0.05, my: 0.07 },
  ];

  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let scrollY = window.scrollY || 0;
  let scrollProgress = 0;
  let scrollTicking = false;

  function updateScrollChrome() {
    scrollY = window.scrollY || 0;
    const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
    scrollProgress = Math.min(1, Math.max(0, scrollY / maxScroll));
    const pct = scrollProgress * 100;

    if (progressBar) progressBar.style.width = `${pct.toFixed(2)}%`;
    if (scrollPctLabel) {
      scrollPctLabel.textContent = `${String(Math.round(pct)).padStart(2, '0')}%`;
      scrollPctLabel.classList.toggle('visible', scrollY > 140);
    }
    if (navbar) navbar.classList.toggle('scrolled', scrollY > 18);

    if (!reducedMotion) {
      for (const orb of auroras) {
        if (!orb.el) continue;
        const tx = Math.sin(scrollProgress * Math.PI * 2) * 80 * orb.mx * 10;
        const ty = scrollY * orb.my;
        orb.el.style.marginLeft = `${tx.toFixed(1)}px`;
        orb.el.style.marginTop = `${ty.toFixed(1)}px`;
      }
    }
    scrollTicking = false;
  }

  window.addEventListener(
    'scroll',
    () => {
      if (!scrollTicking) {
        window.requestAnimationFrame(updateScrollChrome);
        scrollTicking = true;
      }
    },
    { passive: true }
  );
  updateScrollChrome();

  // Warm luxury gold / amber / rose constellation + drifting bokeh embers
  if (!canvas || reducedMotion) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let width = 0;
  let height = 0;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let particles = [];
  let embers = [];
  const pointer = { x: -9999, y: -9999, active: false };

  const PALETTE = ['220, 193, 149', '212, 140, 116', '199, 139, 151', '241, 228, 206'];

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const pCount = Math.min(76, Math.max(28, Math.floor((width * height) / 22000)));
    particles = Array.from({ length: pCount }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.26,
      vy: (Math.random() - 0.5) * 0.26,
      r: Math.random() * 1.9 + 0.6,
      hue: PALETTE[Math.floor(Math.random() * PALETTE.length)],
      alpha: Math.random() * 0.24 + 0.09,
    }));

    const eCount = Math.min(24, Math.max(10, Math.floor(width / 70)));
    embers = Array.from({ length: eCount }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vy: -(Math.random() * 0.35 + 0.14),
      drift: Math.random() * Math.PI * 2,
      r: Math.random() * 3.8 + 1.8,
      alpha: Math.random() * 0.075 + 0.025,
      hue: Math.random() > 0.4 ? '220, 193, 149' : '199, 139, 151',
    }));
  }

  window.addEventListener('resize', resize, { passive: true });
  window.addEventListener(
    'pointermove',
    (e) => {
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
    },
    { passive: true }
  );
  window.addEventListener('pointerleave', () => {
    pointer.active = false;
  });

  resize();

  let t = 0;
  function frame() {
    t += 0.008;
    ctx.clearRect(0, 0, width, height);

    // Floating warm bokeh embers
    for (const e of embers) {
      e.y += e.vy - scrollProgress * 0.12;
      e.x += Math.sin(t + e.drift) * 0.22;
      if (e.y < -20) {
        e.y = height + 20;
        e.x = Math.random() * width;
      }
      const grad = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, e.r * 3.2);
      grad.addColorStop(0, `rgba(${e.hue}, ${e.alpha})`);
      grad.addColorStop(1, `rgba(${e.hue}, 0)`);
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.r * 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Golden-rose constellation mesh
    for (let i = 0; i < particles.length; i += 1) {
      const p = particles[i];
      p.x += p.vx;
      p.y += p.vy;

      if (p.x < -10) p.x = width + 10;
      if (p.x > width + 10) p.x = -10;
      if (p.y < -10) p.y = height + 10;
      if (p.y > height + 10) p.y = -10;

      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${p.hue}, ${p.alpha})`;
      ctx.fill();

      for (let j = i + 1; j < particles.length; j += 1) {
        const q = particles[j];
        const dist = Math.hypot(p.x - q.x, p.y - q.y);
        if (dist < 130) {
          const lineAlpha = (1 - dist / 130) * 0.07;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(q.x, q.y);
          ctx.strokeStyle = `rgba(220, 193, 149, ${lineAlpha.toFixed(3)})`;
          ctx.lineWidth = 0.6;
          ctx.stroke();
        }
      }

      if (pointer.active) {
        const dist = Math.hypot(p.x - pointer.x, p.y - pointer.y);
        if (dist < 155) {
          const lineAlpha = (1 - dist / 155) * 0.14;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(pointer.x, pointer.y);
          ctx.strokeStyle = `rgba(241, 228, 206, ${lineAlpha.toFixed(3)})`;
          ctx.lineWidth = 0.7;
          ctx.stroke();
        }
      }
    }

    window.requestAnimationFrame(frame);
  }

  window.requestAnimationFrame(frame);
})();
