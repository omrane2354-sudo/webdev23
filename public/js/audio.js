(() => {
  'use strict';

  const STORAGE_KEY = 'noirsend_sound_enabled';

  let audioCtx = null;
  let masterGain = null;
  let activeNodes = [];
  let reverbBuffer = null;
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
      masterGain.gain.value = 0.48;

      // Gentle master warm shelf & soft limiter for silky playback on all speakers
      const shelf = audioCtx.createBiquadFilter();
      shelf.type = 'lowpass';
      shelf.frequency.value = 3400;
      shelf.Q.value = 0.5;

      const comp = audioCtx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.knee.value = 28;
      comp.ratio.value = 3;
      comp.attack.value = 0.025;
      comp.release.value = 0.3;

      masterGain.connect(shelf);
      shelf.connect(comp);
      comp.connect(audioCtx.destination);
    }
    return audioCtx;
  }

  /**
   * Lush, soft, dreamy hall reverb impulse response (no metallic hiss).
   */
  function getReverbBuffer(ctx) {
    if (reverbBuffer && reverbBuffer.sampleRate === ctx.sampleRate) {
      return reverbBuffer;
    }
    const duration = 3.0;
    const length = Math.floor(ctx.sampleRate * duration);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch += 1) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i += 1) {
        const env = Math.pow(1 - i / length, 2.5);
        // Smooth velvet tail
        const white = (Math.random() * 2 - 1) * env;
        lp = lp * 0.86 + white * 0.14;
        data[i] = lp * 2.4;
      }
    }
    reverbBuffer = impulse;
    return impulse;
  }

  function track(node) {
    activeNodes.push(node);
    return node;
  }

  function stopAll(fadeMs = 240) {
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
          // already finished
        }
      });
    }, fadeMs + 60);
  }

  /**
   * Soft rounded harp / glass-kalimba tone helper.
   */
  function playChimeVoice(ctx, dryDest, reverbDest, {
    freq,
    start,
    attack = 0.032,
    decay = 2.2,
    gain = 0.1,
    pan = 0,
    detune = 0,
    overtoneRatio = 0.14,
  }) {
    const osc = track(ctx.createOscillator());
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, start);
    if (detune) osc.detune.value = detune;

    // Tiny airy second harmonic that vanishes quickly — gives a natural acoustic "glow"
    const ov = track(ctx.createOscillator());
    ov.type = 'sine';
    ov.frequency.setValueAtTime(freq * 2, start);
    const ovGain = ctx.createGain();
    ovGain.gain.setValueAtTime(overtoneRatio, start);
    ovGain.gain.exponentialRampToValueAtTime(0.0008, start + 0.55);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(gain, start + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, start + decay);

    osc.connect(env);
    ov.connect(ovGain);
    ovGain.connect(env);

    let out = env;
    if (ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      env.connect(panner);
      out = panner;
    }

    out.connect(dryDest);
    out.connect(reverbDest);

    osc.start(start);
    ov.start(start);
    osc.stop(start + decay + 0.1);
    ov.stop(start + decay + 0.1);
  }

  /**
   * Ultra-pleasant, serene, warm Fmaj9 ascending welcome motif:
   *  - Warm gentle low-mid cradle (F3 + C4) — zero muddy/boomy bass
   *  - Smiling delicate 4-note harp/kalimba bloom (A4 -> C5 -> E5 -> G5)
   *  - Floating octave sparkle tail (A5) as the OM RANE beam rests
   */
  async function playIntroSound() {
    if (!soundEnabled) return false;
    const ctx = ensureContext();
    if (!ctx) return false;

    stopAll(90);

    try {
      if (ctx.state === 'suspended') await ctx.resume();
    } catch {
      // autoplay blocked
    }
    if (ctx.state !== 'running') return false;

    const now = ctx.currentTime + 0.02;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setValueAtTime(0.0001, now);
    masterGain.gain.linearRampToValueAtTime(0.5, now + 0.08);

    // Spacious stereo hall reverb
    const reverb = ctx.createConvolver();
    reverb.buffer = getReverbBuffer(ctx);
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.56;
    const dryGain = ctx.createGain();
    dryGain.gain.value = 0.78;
    reverb.connect(wetGain);
    wetGain.connect(masterGain);
    dryGain.connect(masterGain);

    // Gentle breathing warm pad cradle (F3 + C4) — comforting, soft, open
    playChimeVoice(ctx, dryGain, reverb, {
      freq: 174.61, // F3
      start: now + 0.12,
      attack: 0.28,
      decay: 2.8,
      gain: 0.10,
      pan: -0.2,
      overtoneRatio: 0.08,
    });
    playChimeVoice(ctx, dryGain, reverb, {
      freq: 261.63, // C4
      start: now + 0.18,
      attack: 0.3,
      decay: 2.75,
      gain: 0.085,
      pan: 0.2,
      overtoneRatio: 0.07,
    });

    // Pleasant ascending airy glass-harp arpeggio (Fmaj9)
    const motif = [
      { freq: 349.23, t: 0.16, gain: 0.11, pan: -0.35, decay: 1.9, ov: 0.14 },  // F4
      { freq: 440.00, t: 0.34, gain: 0.11, pan: -0.12, decay: 2.0, ov: 0.15 },  // A4
      { freq: 523.25, t: 0.52, gain: 0.105, pan: 0.12, decay: 2.15, ov: 0.13 }, // C5
      { freq: 659.25, t: 0.70, gain: 0.095, pan: 0.3, decay: 2.3, ov: 0.12 },   // E5
      { freq: 783.99, t: 0.88, gain: 0.075, pan: 0.42, decay: 2.45, ov: 0.10 }, // G5 (warm 9th bloom)
      { freq: 880.00, t: 1.06, gain: 0.05, pan: -0.05, decay: 2.4, ov: 0.06 },  // A5 whisper tail
    ];

    motif.forEach((note, i) => {
      playChimeVoice(ctx, dryGain, reverb, {
        freq: note.freq,
        start: now + note.t,
        attack: 0.035,
        decay: note.decay,
        gain: note.gain,
        pan: note.pan,
        detune: (i % 2 === 0 ? -1.2 : 1.2),
        overtoneRatio: note.ov,
      });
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
    if (!soundEnabled) stopAll(160);
    window.dispatchEvent(new CustomEvent('noirsend:sound-change', { detail: { enabled: soundEnabled } }));
    return soundEnabled;
  }

  function toggle() {
    return setEnabled(!soundEnabled);
  }

  window.NoirAudio = {
    playIntroSound,
    stopAll,
    isEnabled,
    setEnabled,
    toggle,
  };
})();
