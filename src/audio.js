// Sound for the jump drive, synthesised with the Web Audio API (no sound files).
//
// The shape follows a classic "frame shift" build-up:
//   charge     - a deep, throbbing engine drone that swells and tightens,
//                with rising pips counting up to the jump
//   jump       - a heavy thump, a tone that slides down, a burst of noise
//   cruise     - the drone carries on with a low rumble
//   hyperspace - a bright rushing band, a faint steady tone, stray rising chirps
//   drop-out / arrival - a second, softer thump and the drone dies away
//
// Everything is built by buildVoices() on whichever audio context it is given,
// so the same code can run live or be rendered offline for testing.

const MASTER_VOLUME = 0.5;
const PIP_FREQS = [480, 640, 860, 1150];
const ENGINE_HZ = 110; // fundamental of the engine drone

function makeNoise(ctx, brown) {
  const buffer = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let last = 0;
  for (let i = 0; i < data.length; i++) {
    const white = Math.random() * 2 - 1;
    if (brown) { last = (last + 0.02 * white) / 1.02; data[i] = last * 3.5; } else data[i] = white;
  }
  return buffer;
}

function loop(ctx, buffer) {
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.loop = true;
  src.start();
  return src;
}

/** Builds every sound layer on `ctx` and returns functions that take explicit times. */
export function buildVoices(ctx) {
  const master = ctx.createGain();
  master.gain.value = MASTER_VOLUME;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -9;
  limiter.ratio.value = 6;
  master.connect(limiter).connect(ctx.destination);

  const white = makeNoise(ctx, false);
  const brown = makeNoise(ctx, true);

  // --- engine drone: stacked low oscillators through a filter, with a throb ---
  const engFilter = ctx.createBiquadFilter();
  engFilter.type = 'lowpass';
  engFilter.frequency.value = 320;
  engFilter.Q.value = 0.9;
  const engThrob = ctx.createGain();
  const engGain = ctx.createGain();
  engGain.gain.value = 0;
  const engOscs = [
    { type: 'sawtooth', ratio: 1, level: 0.5 },
    { type: 'sawtooth', ratio: 1.007, level: 0.5 },
    { type: 'square', ratio: 1.994, level: 0.3 },
    { type: 'sawtooth', ratio: 3.01, level: 0.16 },
    { type: 'sine', ratio: 0.5, level: 0.28 },
  ].map((o) => {
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = o.type;
    osc.frequency.value = ENGINE_HZ * o.ratio;
    g.gain.value = o.level;
    osc.connect(g).connect(engFilter);
    osc.start();
    return { osc, ratio: o.ratio };
  });
  const throbLfo = ctx.createOscillator();
  const throbDepth = ctx.createGain();
  throbLfo.frequency.value = 6;
  throbDepth.gain.value = 0.2;
  throbLfo.connect(throbDepth).connect(engThrob.gain); // gain wobbles around 1
  throbLfo.start();
  engFilter.connect(engThrob).connect(engGain).connect(master);

  // --- rumble: brown noise, very low ---
  const rumbleFilter = ctx.createBiquadFilter();
  rumbleFilter.type = 'lowpass';
  rumbleFilter.frequency.value = 220;
  const rumbleGain = ctx.createGain();
  rumbleGain.gain.value = 0;
  loop(ctx, brown).connect(rumbleFilter).connect(rumbleGain).connect(master);

  // --- rush: a bright band of noise that flutters ---
  const rushFilter = ctx.createBiquadFilter();
  rushFilter.type = 'bandpass';
  rushFilter.frequency.value = 1600;
  rushFilter.Q.value = 1.7;
  const rushTop = ctx.createBiquadFilter(); // keeps the rush from turning into hiss
  rushTop.type = 'lowpass';
  rushTop.frequency.value = 3000;
  const rushFlutter = ctx.createGain();
  const rushGain = ctx.createGain();
  rushGain.gain.value = 0;
  for (const f of [11, 17.3]) {
    const lfo = ctx.createOscillator();
    const depth = ctx.createGain();
    lfo.frequency.value = f;
    depth.gain.value = 0.22;
    lfo.connect(depth).connect(rushFlutter.gain);
    lfo.start();
  }
  loop(ctx, white).connect(rushFilter).connect(rushTop).connect(rushFlutter).connect(rushGain).connect(master);

  // --- tunnel tone: two close sines beating slowly ---
  const toneGain = ctx.createGain();
  toneGain.gain.value = 0;
  for (const f of [680, 684.5]) {
    const osc = ctx.createOscillator();
    osc.frequency.value = f;
    osc.connect(toneGain);
    osc.start();
  }
  toneGain.connect(master);

  // --- one-shots ---
  function tone(t, type, f0, f1, duration, volume, attack = 0.005) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    osc.frequency.exponentialRampToValueAtTime(f1, t + duration);
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(volume, t + attack);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    osc.connect(gain).connect(master);
    osc.start(t);
    osc.stop(t + duration + 0.05);
  }
  function burst(t, f0, f1, duration, volume) {
    const src = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();
    src.buffer = white;
    src.loop = true;
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(f0, t);
    filter.frequency.exponentialRampToValueAtTime(f1, t + duration);
    gain.gain.setValueAtTime(volume, t);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    src.connect(filter).connect(gain).connect(master);
    src.start(t);
    src.stop(t + duration + 0.05);
  }

  return {
    master,
    /** Continuous layers. charge, warp, tunnel are 0..1; idle is a floor while the trip lasts. */
    setLevels(t, charge, warp, tunnel, idle = 0) {
      const drive = Math.max(Math.pow(charge, 1.3), 0.75 * warp, idle);
      engGain.gain.setTargetAtTime(0.5 * drive, t, 0.12);
      engFilter.frequency.setTargetAtTime(300 + 520 * drive, t, 0.15);
      const pitch = ENGINE_HZ * (1 + 0.3 * charge + 0.12 * warp);
      for (const o of engOscs) o.osc.frequency.setTargetAtTime(pitch * o.ratio, t, 0.2);
      throbLfo.frequency.setTargetAtTime(5 + 6 * charge + 2 * warp, t, 0.2);
      throbDepth.gain.setTargetAtTime(0.18 + 0.4 * charge + 0.15 * warp, t, 0.2);
      rumbleGain.gain.setTargetAtTime(0.3 * Math.max(charge * 0.6, warp), t, 0.15);
      rushGain.gain.setTargetAtTime(0.1 * warp + 0.85 * tunnel, t, 0.2);
      rushFilter.frequency.setTargetAtTime(1300 + 500 * tunnel, t, 0.3);
      toneGain.gain.setTargetAtTime(0.07 * tunnel, t, 0.3);
    },
    /** Count-up pip number 0..3 during the charge. */
    pip(t, index) {
      tone(t, 'sine', PIP_FREQS[index], PIP_FREQS[index], 0.22, 0.09);
    },
    jump(t) {
      tone(t, 'sine', 180, 40, 1.8, 0.8); // the thump
      tone(t, 'sawtooth', 820, 190, 1.7, 0.3, 0.02); // the note that slides down
      burst(t, 3800, 300, 1.5, 0.75);
    },
    chirp(t) {
      const f = 3200 + Math.random() * 1500;
      tone(t, 'sine', f, f * 2, 0.9, 0.018, 0.05);
    },
    dropOut(t) {
      tone(t, 'sine', 230, 42, 1.1, 0.6);
      burst(t, 3500, 260, 0.9, 0.5);
    },
    arrive(t) {
      tone(t, 'sine', 85, 36, 0.9, 0.4);
      burst(t, 900, 110, 0.7, 0.18);
    },
  };
}

/** Turns the drive's state, frame by frame, into calls on the voices. */
export function createSequencer(voices) {
  let lastState = 'idle';
  let lastPip = -1;
  let lastDropped = false;
  let nextChirp = 0;
  return function step(drive, t) {
    const charging = drive.state === 'charging';
    if (drive.state !== lastState) {
      if (charging) lastPip = -1;
      if (drive.state === 'jump' && lastState === 'charging') voices.jump(t);
      if (drive.state === 'idle' && lastState === 'jump') voices.arrive(t);
      lastState = drive.state;
    }
    if (charging) {
      // Four pips, evenly spaced, the last one just before the jump.
      const index = Math.min(PIP_FREQS.length - 1, Math.floor(drive.charge * (PIP_FREQS.length + 1)) - 1);
      if (index > lastPip) { voices.pip(t, index); lastPip = index; }
    }
    const dropped = drive.state === 'jump' && drive.interstellar && drive.progress > 0.52;
    if (dropped && !lastDropped) voices.dropOut(t);
    lastDropped = dropped;
    if (drive.tunnel > 0.6 && t >= nextChirp) {
      voices.chirp(t);
      nextChirp = t + 0.7 + Math.random() * 1.6;
    }
    // A low hum stays on for the whole trip, including the quiet final approach.
    voices.setLevels(t, charging ? drive.charge : 0, drive.warp, drive.tunnel, drive.state === 'jump' ? 0.22 : 0);
  };
}

/** Live audio for the game. Starts on the first click or key press (browser rule). */
export function createDriveAudio() {
  let ctx = null;
  let voices = null;
  let step = null;
  let enabled = true;

  function unlock() {
    if (!enabled) return;
    if (!ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) { enabled = false; return; }
      ctx = new AudioCtx();
      voices = buildVoices(ctx);
      step = createSequencer(voices);
    }
    if (ctx.state === 'suspended') ctx.resume();
  }

  function update(drive) {
    if (!ctx || !enabled || ctx.state !== 'running') return;
    step(drive, ctx.currentTime);
  }

  function setEnabled(on) {
    enabled = on;
    if (voices) voices.master.gain.setTargetAtTime(on ? MASTER_VOLUME : 0, ctx.currentTime, 0.05);
    if (on) unlock();
  }

  return { unlock, update, setEnabled, get enabled() { return enabled; } };
}

/**
 * Renders a whole jump to a buffer without playing it (for testing).
 * `frames` yields { t, drive } snapshots, e.g. 60 per second.
 */
export async function renderOffline(duration, frames, sampleRate = 44100) {
  const ctx = new OfflineAudioContext(1, Math.ceil(duration * sampleRate), sampleRate);
  const step = createSequencer(buildVoices(ctx));
  for (const f of frames) step(f.drive, f.t);
  const buffer = await ctx.startRendering();
  return buffer.getChannelData(0);
}
