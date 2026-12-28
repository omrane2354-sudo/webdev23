(() => {
  'use strict';

  const section = document.getElementById('signal-vfx');
  if (!section) return;

  const starsEl = document.getElementById('radar-stars');
  const titleEl = document.getElementById('radar-title');
  const descEl = document.getElementById('radar-desc');
  const arcPath = document.getElementById('signal-arc');
  const arcEcho = document.getElementById('signal-arc-echo');
  const senderSweep = document.getElementById('sender-sweep');
  const recvSweep = document.getElementById('recv-sweep');
  const senderRing1 = document.getElementById('sender-ring-1');
  const senderRing2 = document.getElementById('sender-ring-2');
  const relayPing1 = document.getElementById('relay-ping-1');
  const relayPing2 = document.getElementById('relay-ping-2');
  const relaySatellite = document.getElementById('relay-satellite');
  const relayStatus = document.getElementById('relay-status-text');
  const recvRing1 = document.getElementById('recv-ring-1');
  const recvRing2 = document.getElementById('recv-ring-2');
  const recvCoreDot = document.getElementById('recv-core-dot');
  const recvSub = document.getElementById('recv-sub-text');
  const pktHead = document.getElementById('pkt-head');
  const pktTail1 = document.getElementById('pkt-tail-1');
  const pktTail2 = document.getElementById('pkt-tail-2');
  const pktTail3 = document.getElementById('pkt-tail-3');
  const arrivalPill = document.getElementById('radar-arrival');
  const barFill = document.getElementById('radar-bar-fill');
  const coordsEl = document.getElementById('radar-coords');
  const pctEl = document.getElementById('radar-pct');
  const stateEl = document.getElementById('radar-state');
  const stepEls = Array.from(document.querySelectorAll('.r-step'));

  const reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Populate subtle twinkling starfield
  if (starsEl) {
    const count = 48;
    for (let i = 0; i < count; i += 1) {
      const s = document.createElement('span');
      s.className = 'r-star';
      const size = Math.random() * 2 + 0.8;
      s.style.width = `${size.toFixed(1)}px`;
      s.style.height = `${size.toFixed(1)}px`;
      s.style.left = `${(Math.random() * 100).toFixed(2)}%`;
      s.style.top = `${(Math.random() * 88).toFixed(2)}%`;
      s.style.animationDelay = `${(Math.random() * 4).toFixed(2)}s`;
      s.style.animationDuration = `${(2.8 + Math.random() * 3.4).toFixed(2)}s`;
      starsEl.appendChild(s);
    }
  }

  const arcLen = arcPath ? arcPath.getTotalLength() : 1000;
  const echoLen = arcEcho ? arcEcho.getTotalLength() : 1000;
  if (arcPath) {
    arcPath.style.strokeDasharray = String(arcLen);
    arcPath.style.strokeDashoffset = String(arcLen);
  }
  if (arcEcho) {
    arcEcho.style.strokeDasharray = `2 8`;
    arcEcho.style.opacity = '0';
  }

  const CHAPTERS = [
    {
      title: 'Locking origin radar…',
      desc: 'Hashing chunks with SHA-256 and aligning azimuth.',
      state: 'RADAR LOCK',
    },
    {
      title: 'Launching signal into space.',
      desc: 'Encrypted packets streak along the orbital arc.',
      state: 'IN FLIGHT',
    },
    {
      title: 'Verified by orbital relay.',
      desc: 'Mid-flight integrity check passed with zero rework.',
      state: 'RELAY CHECK OK',
    },
    {
      title: 'Acquiring destination radar.',
      desc: 'Recipient station locks onto the incoming wave.',
      state: 'ACQUIRING',
    },
    {
      title: 'Decoded & ready to retrieve.',
      desc: 'Share code issued. HTTP 206 resumable download ready.',
      state: 'DELIVERED',
    },
  ];

  function clamp01(v) {
    return Math.min(1, Math.max(0, v));
  }

  function setPingRing(el, phase, maxR = 108) {
    if (!el) return;
    if (phase <= 0 || phase >= 1) {
      el.setAttribute('opacity', '0');
      return;
    }
    const eased = 1 - Math.pow(1 - phase, 2.2);
    el.setAttribute('r', (16 + eased * (maxR - 16)).toFixed(1));
    el.setAttribute('opacity', ((1 - phase) * 0.85).toFixed(3));
  }

  function placePacket(el, t, opacityScale = 1) {
    if (!el || !arcPath) return;
    if (t <= 0 || t >= 1) {
      el.setAttribute('opacity', '0');
      return;
    }
    const pt = arcPath.getPointAtLength(arcLen * t);
    if (el.tagName.toLowerCase() === 'g') {
      el.setAttribute('transform', `translate(${pt.x.toFixed(1)}, ${pt.y.toFixed(1)})`);
    } else {
      el.setAttribute('cx', pt.x.toFixed(1));
      el.setAttribute('cy', pt.y.toFixed(1));
    }
    el.setAttribute('opacity', String(opacityScale));
  }

  let currentChapter = -1;
  let sweepAngle = 0;
  let smoothP = reducedMotion ? 1 : 0;

  function renderAt(p) {
    // Determine active step 0..4
    const stepIdx = p < 0.2 ? 0 : p < 0.44 ? 1 : p < 0.68 ? 2 : p < 0.86 ? 3 : 4;
    if (stepIdx !== currentChapter) {
      currentChapter = stepIdx;
      const ch = CHAPTERS[stepIdx];
      if (titleEl) titleEl.textContent = ch.title;
      if (descEl) descEl.textContent = ch.desc;
      if (stateEl) stateEl.textContent = ch.state;
      stepEls.forEach((el, i) => {
        el.classList.toggle('active', i === stepIdx);
        el.classList.toggle('done', i < stepIdx);
      });
    }

    // Signal travel maps cleanly over p: 0.14 -> 0.86
    const travel = clamp01((p - 0.14) / 0.72);

    if (arcPath) {
      arcPath.style.strokeDashoffset = (arcLen * (1 - travel)).toFixed(1);
    }
    if (arcEcho) {
      arcEcho.style.opacity = (travel > 0.05 ? Math.min(0.32, travel * 0.4) : 0).toFixed(2);
      arcEcho.style.strokeDashoffset = String(-(echoLen * travel * 0.4));
    }

    // Traveling comet head & staggered trailing packets
    const headVis = travel > 0 && travel < 0.995 ? 1 : 0;
    placePacket(pktHead, travel, headVis);
    placePacket(pktTail1, travel - 0.032, travel > 0.04 && travel < 1 ? 0.82 : 0);
    placePacket(pktTail2, travel - 0.068, travel > 0.08 && travel < 1 ? 0.56 : 0);
    placePacket(pktTail3, travel - 0.105, travel > 0.12 && travel < 1 ? 0.34 : 0);

    // Sender expanding radar pings during lock & launch
    setPingRing(senderRing1, clamp01(p / 0.28), 112);
    setPingRing(senderRing2, clamp01((p - 0.1) / 0.3), 102);

    // Relay satellite pulse as signal crosses midpoint (travel ≈ 0.5)
    const relayHit = clamp01((travel - 0.44) / 0.3);
    setPingRing(relayPing1, relayHit, 86);
    setPingRing(relayPing2, clamp01((travel - 0.5) / 0.32), 72);
    if (relayStatus) {
      relayStatus.textContent = travel >= 0.48 ? 'PACKET OK · SHA-256' : travel > 0.12 ? 'TRACKING...' : 'STANDBY';
    }
    if (relaySatellite) {
      relaySatellite.setAttribute('transform', `rotate(${(p * 42 - 12).toFixed(1)})`);
    }

    // Receiver dish acquisition rings as signal arrives (travel >= 0.88)
    const recvHit = clamp01((p - 0.78) / 0.22);
    setPingRing(recvRing1, recvHit, 114);
    setPingRing(recvRing2, clamp01((p - 0.84) / 0.18), 96);
    if (recvCoreDot) {
      recvCoreDot.setAttribute('opacity', (0.35 + recvHit * 0.65).toFixed(2));
    }
    if (recvSub) {
      recvSub.textContent = p >= 0.86 ? 'SIGNAL RECEIVED · 100%' : p >= 0.7 ? 'LOCKING BEARING...' : 'AWAITING SIGNAL';
    }

    // Verification pill & telemetry HUD
    if (arrivalPill) {
      arrivalPill.classList.toggle('is-visible', p >= 0.86);
    }
    if (barFill) {
      barFill.style.width = `${(p * 100).toFixed(1)}%`;
    }
    if (pctEl) {
      pctEl.textContent = `SIGNAL ${String(Math.round(travel * 100)).padStart(2, '0')}%`;
    }
    if (coordsEl) {
      const az = (42.8 + travel * 94.6).toFixed(1);
      const el = (14.2 + Math.sin(travel * Math.PI) * 58.4).toFixed(1);
      coordsEl.textContent = `AZ ${az}° · EL +${el}°`;
    }

    // Starfield vertical depth drift
    if (starsEl) {
      starsEl.style.transform = `translate3d(0, ${(p * -38).toFixed(1)}px, 0)`;
    }
  }

  function tick() {
    const rect = section.getBoundingClientRect();
    const scrollable = Math.max(1, section.offsetHeight - window.innerHeight);
    const targetP = reducedMotion ? 1 : clamp01(-rect.top / scrollable);

    // Buttery spring interpolation toward scroll position
    smoothP += (targetP - smoothP) * 0.14;
    if (Math.abs(targetP - smoothP) < 0.0005) smoothP = targetP;

    renderAt(smoothP);

    // Continuous gentle radar sweep rotation
    if (!reducedMotion) {
      sweepAngle = (sweepAngle + 0.85) % 360;
      if (senderSweep) senderSweep.setAttribute('transform', `rotate(${sweepAngle.toFixed(1)})`);
      if (recvSweep) recvSweep.setAttribute('transform', `rotate(${((-sweepAngle * 0.8 + 180) % 360).toFixed(1)})`);
      window.requestAnimationFrame(tick);
    }
  }

  tick();
})();
