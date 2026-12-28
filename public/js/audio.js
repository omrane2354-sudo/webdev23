(() => {
  'use strict';

  const STORAGE_KEY = 'relaydrop_sound_enabled';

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
      masterGain.gain.value = 0.55;

      // Soft limiter/compressor so chords feel silky and never peak harshly
      const comp = audioCtx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 24;
      comp.ratio.value = 3.5;
      comp.attack.value = 0.02;
      comp.release.value = 0.25;

      masterGain.connect(comp);
      comp.connect(audioCtx.destination);
    }
    return audioCtx;
  }

  /**
   * Generates a lush, soft synthetic studio-hall impulse response
   * for genuine ConvolverNode warmth (like Windows 11's rounded tail).
   */
  function getReverbBuffer(ctx) {
    if (reverbBuffer && reverbBuffer.sampleRate === ctx.sampleRate) {
      return reverbBuffer;
    }
    const duration = 2.4;
    const length = Math.floor(ctx.sampleRate * duration);
    const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch += 1) {
      const data = impulse.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < length; i += 1) {
        const decay = Math.pow(1 - i / length, 2.8);
        // Very smooth damped tail (gentle, zero metallic hiss)
        const white = (Math.random() * 2 - 1) * decay;
        lp = lp * 0.82 + white * 0.18;
        data[i] = lp * 2.2;
      }
    }
    reverbBuffer = impulse;
    return impulse;
  }

  function track(node) {
    activeNodes.push(node);
    return node;
  }

  function stopAll(fadeMs = 220) {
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
          // already ended
        }
      });
    }, fadeMs + 50);
  }

  /**
   * Soft felt-piano / glassy Rhodes-style single voice helper.
   */
  function playSoftTone(ctx, dest, reverbDest, {
    freq,
    start,
    attack = 0.04,
    decay = 2.0,
    gain = 0.12,
    pan = 0,
    type = 'sine',
    warmth = 0.18,
    cutoff = 1500,
    detune = 0,
  }) {
    const osc = track(ctx.createOscillator());
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (detune) osc.detune.value = detune;

    // Gentle second harmonic for soft electric-piano body
    const overtone = track(ctx.createOscillator());
    overtone.type = 'sine';
    overtone.frequency.setValueAtTime(freq * 2, start);
    const overGain = ctx.createGain();
    overGain.gain.setValueAtTime(warmth, start);
    overGain.gain.exponentialRampToValueAtTime(0.001, start + Math.min(decay * 0.55, 1.1));

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(cutoff, start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(380, cutoff * 0.42), start + decay);
    filter.Q.value = 0.6;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, start);
    env.gain.linearRampToValueAtTime(gain, start + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, start + decay);

    osc.connect(filter);
    overtone.connect(overGain);
    overGain.connect(filter);
    filter.connect(env);

    let out = env;
    if (ctx.createStereoPanner) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = pan;
      env.connect(panner);
      out = panner;
    }

    out.connect(dest);
    if (reverbDest) out.connect(reverbDest);

    osc.start(start);
    overtone.start(start);
    osc.stop(start + decay + 0.08);
    overtone.stop(start + decay + 0.08);
  }

  /**
   * Soft, warm, glassy studio startup chime:
   *  - 0.14s: gentle low felt pickup note ("tu-")
   *  - 0.48s: rounded warm sub + lush glassy Abmaj9 chord bloom ("-dummmm")
   *  - 0.78s: single airy high bell whisper as the underline beam expands
   */
  async function playIntroSound() {
    if (!soundEnabled) return false;
    const ctx = ensureContext();
    if (!ctx) return false;

    stopAll(80);

    try {
      if (ctx.state === 'suspended') await ctx.resume();
    } catch {
      // autoplay blocked
    }
    if (ctx.state !== 'running') return false;

    const now = ctx.currentTime + 0.02;
    masterGain.gain.cancelScheduledValues(now);
    masterGain.gain.setValueAtTime(0.0001, now);
    masterGain.gain.linearRampToValueAtTime(0.55, now + 0.06);

    // Convolver reverb hall bus
    const reverb = ctx.createConvolver();
    reverb.buffer = getReverbBuffer(ctx);
    const wetGain = ctx.createGain();
    wetGain.gain.value = 0.48;
    const dryGain = ctx.createGain();
    dryGain.gain.value = 0.85;
    reverb.connect(wetGain);
    wetGain.connect(masterGain);
    dryGain.connect(masterGain);

    // Beat 1 (0.14s): Soft felt pickup ("tu-") — warm fifth interval
    playSoftTone(ctx, dryGain, reverb, {
      freq: 207.65, // Ab3
      start: now + 0.14,
      attack: 0.035,
      decay: 0.55,
      gain: 0.14,
      pan: -0.15,
      warmth: 0.16,
      cutoff: 950,
    });
    playSoftTone(ctx, dryGain, reverb, {
      freq: 311.13, // Eb4
      start: now + 0.16,
      attack: 0.04,
      decay: 0.62,
      gain: 0.085,
      pan: 0.15,
      warmth: 0.14,
      cutoff: 1100,
    });

    // Beat 2 (0.48s): Soft resonant deep warmth + airy Abmaj9 chord bloom
    // Sub warmth (pure soft sine, zero click)
    playSoftTone(ctx, dryGain, null, {
      freq: 103.83, // Ab2
      start: now + 0.46,
      attack: 0.055,
      decay: 1.9,
      gain: 0.24,
      pan: 0,
      warmth: 0.08,
      cutoff: 360,
    });

    // Warm velvety chord voices (slightly staggered 20ms apart like gentle piano hands)
    const chord = [
      { freq: 155.56, t: 0.48, gain: 0.13, pan: -0.25, cutoff: 820, detune: -2 },  // Eb3
      { freq: 233.08, t: 0.50, gain: 0.105, pan: -0.1, cutoff: 1050, detune: 1.5 }, // Bb3
      { freq: 261.63, t: 0.52, gain: 0.105, pan: 0.1, cutoff: 1200, detune: -1 },  // C4
      { freq: 392.00, t: 0.54, gain: 0.085, pan: 0.28, cutoff: 1450, detune: 2 },   // G4
    ];

    chord.forEach((v) => {
      playSoftTone(ctx, dryGain, reverb, {
        freq: v.freq,
        start: now + v.t,
        attack: 0.05,
        decay: 2.35,
        gain: v.gain,
        pan: v.pan,
        warmth: 0.16,
        cutoff: v.cutoff,
        detune: v.detune,
      });
    });

    // Single crystalline soft bell whisper synced to the glowing beam (0.78s)
    playSoftTone(ctx, dryGain, reverb, {
      freq: 622.25, // Eb5
      start: now + 0.78,
      attack: 0.045,
      decay: 1.85,
      gain: 0.055,
      pan: 0.18,
      warmth: 0.06,
      cutoff: 1650,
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
    if (!soundEnabled) stopAll(140);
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
