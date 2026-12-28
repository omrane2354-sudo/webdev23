(() => {
  'use strict';

  const STORAGE_KEY = 'relaydrop_sound_enabled';

  let audioCtx = null;
  let masterGain = null;
  let activeNodes = [];
  let soundEnabled = true;

  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'false') soundEnabled = false;
  } catch {
    soundEnabled = true;
  }

  function ensureContext() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) {
      audioCtx = new Ctx();
      masterGain = audioCtx.createGain();
      masterGain.gain.value = 0.65;
      masterGain.connect(audioCtx.destination);
    }
    return audioCtx;
  }

  function createNoiseBuffer(ctx, durationSec) {
    const sampleRate = ctx.sampleRate;
    const length = Math.floor(sampleRate * durationSec);
    const buffer = ctx.createBuffer(1, length, sampleRate);
    const data = buffer.getChannelData(0);
    // Pink-ish warm filtered noise
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    for (let i = 0; i < length; i += 1) {
      const white = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + white * 0.029;
      b1 = 0.985 * b1 + white * 0.032;
      b2 = 0.95 * b2 + white * 0.048;
      data[i] = (b0 + b1 + b2 + white * 0.06) * 1.4;
    }
    return buffer;
  }

  function stopAll(fadeMs = 180) {
    if (!audioCtx || !masterGain) return;
    const now = audioCtx.currentTime;
    try {
      masterGain.gain.cancelScheduledValues(now);
      masterGain.gain.setValueAtTime(Math.max(0.0001, masterGain.gain.value), now);
      masterGain.gain.exponentialRampToValueAtTime(0.0001, now + fadeMs / 1000);
    } catch {
      // ignore
    }

    const toStop = activeNodes;
    activeNodes = [];
    setTimeout(() => {
      toStop.forEach((n) => {
        try {
          if (n.stop) n.stop();
          if (n.disconnect) n.disconnect();
        } catch {
          // already stopped
        }
      });
    }, fadeMs + 40);
  }

  function track(node) {
    activeNodes.push(node);
    return node;
  }

  /**
   * Plays a synthesized luxury cinematic sonic logo synced to the OM RANE intro:
   *  - 0.00s: velvety rising sub + warm air whoosh
   *  - 0.18s–0.70s: delicate gold-chime sparkles synced to each letter rising
   *  - 0.78s: resonant warm impact boom + major-9th champagne chord swell
   * Returns true if AudioContext is running and playing, false if blocked/muted.
   */
  async function playIntroSound() {
    if (!soundEnabled) return false;
    const ctx = ensureContext();
    if (!ctx) return false;

    stopAll(80);

    try {
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
    } catch {
      // autoplay blocked
    }

    if (ctx.state !== 'running') {
      return false;
    }

    const now = ctx.currentTime + 0.02;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setValueAtTime(0.0001, now);
    masterGain.gain.linearRampToValueAtTime(0.68, now + 0.08);

    // 1. Subtle stereo reverb-like delay bus for spaciousness
    const delay = ctx.createDelay(0.5);
    delay.delayTime.value = 0.24;
    const feedback = ctx.createGain();
    feedback.gain.value = 0.28;
    const wetFilter = ctx.createBiquadFilter();
    wetFilter.type = 'lowpass';
    wetFilter.frequency.value = 2600;
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.34;
    delay.connect(wetFilter);
    wetFilter.connect(feedback);
    feedback.connect(delay);
    wetFilter.connect(wetGain);
    wetGain.connect(masterGain);

    // 2. Warm filtered whoosh riser (0.0s -> 0.85s)
    const noise = track(ctx.createBufferSource());
    noise.buffer = createNoiseBuffer(ctx, 1.4);
    const noiseFilter = ctx.createBiquadFilter();
    noiseFilter.type = 'bandpass';
    noiseFilter.Q.value = 1.6;
    noiseFilter.frequency.setValueAtTime(180, now);
    noiseFilter.frequency.exponentialRampToValueAtTime(1900, now + 0.78);
    noiseFilter.frequency.exponentialRampToValueAtTime(420, now + 1.35);
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.0001, now);
    noiseGain.gain.exponentialRampToValueAtTime(0.24, now + 0.68);
    noiseGain.gain.exponentialRampToValueAtTime(0.0001, now + 1.32);
    noise.connect(noiseFilter);
    noiseFilter.connect(noiseGain);
    noiseGain.connect(masterGain);
    noiseGain.connect(delay);
    noise.start(now);
    noise.stop(now + 1.38);

    // 3. Delicate crystalline letter chimes (synced to "O M  R A N E" staggered rise)
    const chimeNotes = [
      { freq: 587.33, t: 0.18, pan: -0.55 }, // D5
      { freq: 739.99, t: 0.27, pan: -0.25 }, // F#5
      { freq: 880.0, t: 0.36, pan: 0.05 },   // A5
      { freq: 1108.73, t: 0.45, pan: 0.28 }, // C#6
      { freq: 1174.66, t: 0.54, pan: 0.48 }, // D6
      { freq: 1318.51, t: 0.63, pan: 0.62 }, // E6
    ];

    chimeNotes.forEach(({ freq, t, pan }) => {
      const osc = track(ctx.createOscillator());
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + t);

      const harmonic = track(ctx.createOscillator());
      harmonic.type = 'triangle';
      harmonic.frequency.setValueAtTime(freq * 2, now + t);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now + t);
      gain.gain.linearRampToValueAtTime(0.085, now + t + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + t + 0.72);

      const hGain = ctx.createGain();
      hGain.gain.value = 0.22;

      osc.connect(gain);
      harmonic.connect(hGain);
      hGain.connect(gain);

      if (ctx.createStereoPanner) {
        const panner = ctx.createStereoPanner();
        panner.pan.value = pan;
        gain.connect(panner);
        panner.connect(masterGain);
        panner.connect(delay);
      } else {
        gain.connect(masterGain);
        gain.connect(delay);
      }

      osc.start(now + t);
      harmonic.start(now + t);
      osc.stop(now + t + 0.78);
      harmonic.stop(now + t + 0.78);
    });

    // 4. Beam impact velvet bass drop (0.76s)
    const sub = track(ctx.createOscillator());
    sub.type = 'sine';
    sub.frequency.setValueAtTime(124, now + 0.74);
    sub.frequency.exponentialRampToValueAtTime(46, now + 1.15);
    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.0001, now + 0.73);
    subGain.gain.linearRampToValueAtTime(0.46, now + 0.78);
    subGain.gain.exponentialRampToValueAtTime(0.0001, now + 2.35);
    sub.connect(subGain);
    subGain.connect(masterGain);
    sub.start(now + 0.72);
    sub.stop(now + 2.42);

    // 5. Lush warm Dmaj9 pad chord bloom (0.76s -> 2.65s)
    const padNotes = [146.83, 220.0, 277.18, 329.63, 369.99]; // D3, A3, C#4, E4, F#4
    const padFilter = ctx.createBiquadFilter();
    padFilter.type = 'lowpass';
    padFilter.frequency.setValueAtTime(420, now + 0.75);
    padFilter.frequency.exponentialRampToValueAtTime(1650, now + 1.15);
    padFilter.frequency.exponentialRampToValueAtTime(520, now + 2.6);

    const padMaster = ctx.createGain();
    padMaster.gain.setValueAtTime(0.0001, now + 0.74);
    padMaster.gain.linearRampToValueAtTime(0.18, now + 1.05);
    padMaster.gain.exponentialRampToValueAtTime(0.0001, now + 2.7);
    padFilter.connect(padMaster);
    padMaster.connect(masterGain);
    padMaster.connect(delay);

    padNotes.forEach((freq, idx) => {
      const osc = track(ctx.createOscillator());
      osc.type = idx % 2 === 0 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now + 0.74);
      osc.detune.value = (idx - 2) * 3.5; // gentle analog warmth
      osc.connect(padFilter);
      osc.start(now + 0.74);
      osc.stop(now + 2.75);
    });

    return true;
  }

  function isEnabled() {
    return soundEnabled;
  }

  function setEnabled(val) {
    soundEnabled = Boolean(val);
    try {
      localStorage.setItem(STORAGE_KEY, String(soundEnabled));
    } catch {
      // ignore
    }
    if (!soundEnabled) stopAll(120);
    window.dispatchEvent(new CustomEvent('relaydrop:sound-change', { detail: { enabled: soundEnabled } }));
    return soundEnabled;
  }

  function toggle() {
    return setEnabled(!soundEnabled);
  }

  window.RelayAudio = {
    playIntroSound,
    stopAll,
    isEnabled,
    setEnabled,
    toggle,
  };
})();
