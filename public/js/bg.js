(() => {
  'use strict';

  const canvas = document.getElementById('bg-canvas');
  const progressBar = document.getElementById('scroll-progress');
  const scrollPctLabel = document.getElementById('scroll-percent');
  const navbar = document.getElementById('navbar');
  const cursorLamp = document.getElementById('cursor-lamp');
  const astrolabe = document.getElementById('bg-astrolabe');
  const navDots = Array.from(document.querySelectorAll('.side-dot'));
  const auroras = [
    { el: document.getElementById('aurora-1'), mx: 0.08, my: 0.07 },
    { el: document.getElementById('aurora-2'), mx: -0.06, my: -0.05 },
    { el: document.getElementById('aurora-3'), mx: 0.05, my: -0.08 },
    { el: document.getElementById('aurora-4'), mx: -0.04, my: 0.06 },
  ];

  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let scrollY = window.scrollY || 0;
  let scrollProgress = 0;
  let scrollTicking = false;

  const sections = navDots
    .map((dot) => ({ dot, el: document.getElementById(dot.dataset.target || '') }))
    .filter((s) => s.el);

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

    // Side compass active dot
    const probeY = window.innerHeight * 0.42;
    let activeDot = sections[0]?.dot;
    for (const s of sections) {
      const r = s.el.getBoundingClientRect();
      if (r.top <= probeY) activeDot = s.dot;
    }
    navDots.forEach((d) => d.classList.toggle('active', d === activeDot));

    if (!reducedMotion) {
      for (const orb of auroras) {
        if (!orb.el) continue;
        const tx = Math.sin(scrollProgress * Math.PI * 2) * 70 * orb.mx * 9;
        const ty = scrollY * orb.my;
        orb.el.style.marginLeft = `${tx.toFixed(1)}px`;
        orb.el.style.marginTop = `${ty.toFixed(1)}px`;
      }
      if (astrolabe) {
        astrolabe.style.transform = `translate(-50%, -50%) rotate(${(scrollProgress * 95).toFixed(2)}deg) scale(${(1 + scrollProgress * 0.14).toFixed(3)})`;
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

  // Magnetic subtle pull on primary buttons
  if (!reducedMotion) {
    document.querySelectorAll('.btn-primary').forEach((btn) => {
      btn.addEventListener('pointermove', (e) => {
        const rect = btn.getBoundingClientRect();
        const dx = (e.clientX - (rect.left + rect.width / 2)) * 0.16;
        const dy = (e.clientY - (rect.top + rect.height / 2)) * 0.2;
        btn.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
      });
      btn.addEventListener('pointerleave', () => {
        btn.style.transform = '';
      });
    });
  }

  if (!canvas || reducedMotion) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let width = 0;
  let height = 0;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let motes = [];
  let comets = [];
  const pointer = { x: -9999, y: -9999, tx: -9999, ty: -9999, active: false };

  const PALETTE = ['220, 193, 149', '212, 140, 116', '199, 139, 151', '241, 228, 206'];

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const count = Math.min(60, Math.max(24, Math.floor((width * height) / 26000)));
    motes = Array.from({ length: count }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      vx: (Math.random() - 0.5) * 0.18,
      vy: (Math.random() - 0.5) * 0.18 - 0.04,
      r: Math.random() * 1.6 + 0.5,
      hue: PALETTE[Math.floor(Math.random() * PALETTE.length)],
      alpha: Math.random() * 0.22 + 0.08,
      twinkle: Math.random() * Math.PI * 2,
    }));
  }

  function spawnComet() {
    if (comets.length >= 3) return;
    const fromRight = Math.random() > 0.55;
    const fromTop = Math.random() > 0.3;
    const x = fromTop ? Math.random() * width : fromRight ? width + 60 : -60;
    const y = fromTop ? -30 : Math.random() * height * 0.45;
    const speed = 9 + Math.random() * 6;
    const angle = fromRight ? Math.PI - (0.35 + Math.random() * 0.25) : 0.35 + Math.random() * 0.25;
    comets.push({
      x,
      y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      life: 0,
      maxLife: 58 + Math.random() * 34,
      len: 140 + Math.random() * 95,
      size: 1.6 + Math.random() * 1.1,
    });
  }

  window.addEventListener('resize', resize, { passive: true });
  window.addEventListener(
    'pointermove',
    (e) => {
      pointer.tx = e.clientX;
      pointer.ty = e.clientY;
      pointer.active = true;
      if (cursorLamp) {
        cursorLamp.style.transform = `translate3d(${(e.clientX - 280).toFixed(0)}px, ${(e.clientY - 280).toFixed(0)}px, 0)`;
        cursorLamp.style.opacity = '1';
      }
    },
    { passive: true }
  );
  window.addEventListener('pointerleave', () => {
    pointer.active = false;
    if (cursorLamp) cursorLamp.style.opacity = '0';
  });

  resize();
  setInterval(spawnComet, 2200);
  setTimeout(spawnComet, 450);
  setTimeout(spawnComet, 1250);

  let t = 0;

  function drawSilkRibbons() {
    const ribbons = [
      { yBase: 0.3, amp: 34, freq: 0.0028, speed: 0.45, color: 'rgba(220, 193, 149, 0.065)' },
      { yBase: 0.48, amp: 46, freq: 0.0022, speed: -0.32, color: 'rgba(199, 139, 151, 0.055)' },
      { yBase: 0.68, amp: 38, freq: 0.0026, speed: 0.38, color: 'rgba(212, 140, 116, 0.05)' },
      { yBase: 0.82, amp: 28, freq: 0.0032, speed: -0.26, color: 'rgba(241, 228, 206, 0.04)' },
    ];

    ribbons.forEach((r, idx) => {
      ctx.beginPath();
      const step = 28;
      const baseY = height * r.yBase + Math.sin(scrollProgress * Math.PI + idx) * 28;
      for (let x = -step; x <= width + step; x += step) {
        let wave =
          Math.sin(x * r.freq + t * r.speed + idx * 1.4) * r.amp +
          Math.cos(x * r.freq * 0.55 - t * r.speed * 0.6) * (r.amp * 0.42);

        // Gentle ripple deflection around pointer
        if (pointer.active) {
          const dx = x - pointer.x;
          const dy = baseY + wave - pointer.y;
          const d = Math.hypot(dx, dy);
          if (d < 220) {
            const push = (1 - d / 220) * 26;
            wave += dy >= 0 ? push : -push;
          }
        }

        const y = baseY + wave;
        if (x === -step) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = r.color;
      ctx.lineWidth = 1.1;
      ctx.stroke();
    });
  }

  function drawComets() {
    for (let i = comets.length - 1; i >= 0; i -= 1) {
      const c = comets[i];
      c.x += c.vx;
      c.y += c.vy;
      c.life += 1;

      const progress = c.life / c.maxLife;
      const alpha = Math.sin(progress * Math.PI) * 0.85;
      const norm = Math.hypot(c.vx, c.vy) || 1;
      const tailX = c.x - (c.vx / norm) * c.len;
      const tailY = c.y - (c.vy / norm) * c.len;

      const grad = ctx.createLinearGradient(tailX, tailY, c.x, c.y);
      grad.addColorStop(0, 'rgba(220, 193, 149, 0)');
      grad.addColorStop(0.65, `rgba(220, 193, 149, ${(alpha * 0.45).toFixed(3)})`);
      grad.addColorStop(1, `rgba(241, 228, 206, ${alpha.toFixed(3)})`);

      ctx.beginPath();
      ctx.moveTo(tailX, tailY);
      ctx.lineTo(c.x, c.y);
      ctx.strokeStyle = grad;
      ctx.lineWidth = c.size;
      ctx.lineCap = 'round';
      ctx.stroke();

      // Glowing shooting star head
      const glow = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, c.size * 5.5);
      glow.addColorStop(0, `rgba(255, 250, 240, ${alpha.toFixed(3)})`);
      glow.addColorStop(0.35, `rgba(241, 228, 206, ${(alpha * 0.55).toFixed(3)})`);
      glow.addColorStop(1, 'rgba(220, 193, 149, 0)');
      ctx.beginPath();
      ctx.arc(c.x, c.y, c.size * 5.5, 0, Math.PI * 2);
      ctx.fillStyle = glow;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(c.x, c.y, c.size * 0.9, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(255, 252, 245, ${alpha.toFixed(3)})`;
      ctx.fill();

      if (c.life >= c.maxLife || c.x > width + 220 || c.x < -220 || c.y > height + 220) {
        comets.splice(i, 1);
      }
    }
  }

  function frame() {
    t += 0.011;
    // Smooth pointer inertia
    pointer.x += (pointer.tx - pointer.x) * 0.12;
    pointer.y += (pointer.ty - pointer.y) * 0.12;

    ctx.clearRect(0, 0, width, height);

    drawSilkRibbons();
    drawComets();

    // Soft floating gallery dust motes & delicate silk threads
    for (let i = 0; i < motes.length; i += 1) {
      const m = motes[i];
      m.x += m.vx;
      m.y += m.vy;
      if (m.x < -10) m.x = width + 10;
      if (m.x > width + 10) m.x = -10;
      if (m.y < -10) m.y = height + 10;
      if (m.y > height + 10) m.y = -10;

      const glow = m.alpha * (0.72 + Math.sin(t * 1.8 + m.twinkle) * 0.28);
      ctx.beginPath();
      ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${m.hue}, ${glow.toFixed(3)})`;
      ctx.fill();

      for (let j = i + 1; j < motes.length; j += 1) {
        const q = motes[j];
        const dist = Math.hypot(m.x - q.x, m.y - q.y);
        if (dist < 120) {
          ctx.beginPath();
          ctx.moveTo(m.x, m.y);
          ctx.lineTo(q.x, q.y);
          ctx.strokeStyle = `rgba(220, 193, 149, ${((1 - dist / 120) * 0.055).toFixed(3)})`;
          ctx.lineWidth = 0.55;
          ctx.stroke();
        }
      }

      if (pointer.active) {
        const dist = Math.hypot(m.x - pointer.x, m.y - pointer.y);
        if (dist < 145) {
          ctx.beginPath();
          ctx.moveTo(m.x, m.y);
          ctx.lineTo(pointer.x, pointer.y);
          ctx.strokeStyle = `rgba(241, 228, 206, ${((1 - dist / 145) * 0.13).toFixed(3)})`;
          ctx.lineWidth = 0.65;
          ctx.stroke();
        }
      }
    }

    window.requestAnimationFrame(frame);
  }

  window.requestAnimationFrame(frame);
})();
