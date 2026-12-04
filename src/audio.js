// Sound for the jump drive.
//
// The main sounds are recordings (public-domain effects, see
// public/audio/CREDITS.txt): a rumble that rises while the drive charges, a
// whoosh-and-boom at the jump, an engine hum while cruising, a rushing wind
// in hyperspace, a whoosh on dropping out and a thud on arrival. Under them
// sits a quiet synthesised layer (a throbbing drone, a faint tone and stray
// chirps in hyperspace) that gives the deep recordings some body on small
// speakers. If a recording cannot be loaded, the synthesiser covers its part.
//
// Everything is built by buildVoices() on whichever audio context it is given,
// so the same code can run live or be rendered offline for testing.
import { CHARGE_TIME, DROP_OUT_AT } from './drive.js';

const MASTER_VOLUME = 0.5;
const ENGINE_HZ = 110; // fundamental of the engine drone

const AUDIO_BASE = `${import.meta.env.BASE_URL}audio/`;
const SOUND_FILES = {
  charge: 'charge_loop.wav',
  cruise: 'cruise_loop.wav',
  hyperspace: 'hyperspace_loop.wav',
  jump: 'jump.mp3',
  dropOut: 'dropout.mp3',
  arrive: 'arrive.mp3',
  // The ship computer's two lines.
  voiceEngaged: 'voice_target_engaged.mp3',
  voiceReady: 'voice_warp_initialized.mp3',
};
// In jump.mp3 a quiet whoosh leads up to the boom; this is how far in the boom lands.
const JUMP_BOOM_AT = 0.65;

/** Fetches and decodes the recordings; a file that fails is simply left out. */
export async function loadSamples(ctx) {
  const out = {};
  await Promise.all(Object.entries(SOUND_FILES).map(async ([role, file]) => {
    try {
      const res = await fetch(AUDIO_BASE + file);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      out[role] = await ctx.decodeAudioData(await res.arrayBuffer());
    } catch (err) {
      console.warn(`Sound "${file}" not loaded, using the synthesiser instead:`, err);
    }
  }));
  return out;
}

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

  // --- recordings (attached once they have loaded) ---
  let samples = {};
  const loops = {};
  function attach(buffers) {
    samples = buffers;
    for (const role of ['charge', 'cruise', 'hyperspace']) {
      if (!buffers[role] || loops[role]) continue;
      const src = ctx.createBufferSource();
      const gain = ctx.createGain();
      src.buffer = buffers[role];
      src.loop = true;
      gain.gain.value = 0;
      src.connect(gain).connect(master);
      src.start();
      loops[role] = { src, gain };
    }
  }
  function shot(t, buffer, volume, rate = 1) {
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    gain.gain.value = volume;
    src.connect(gain).connect(master);
    src.start(t);
  }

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
    attach,
    /** Seconds before the jump at which jump() should be called (the recording has a lead-in). */
    get jumpLead() { return samples.jump ? JUMP_BOOM_AT : 0; },
    /** Continuous layers. charge, warp, tunnel are 0..1; idle is a floor while the trip lasts. */
    setLevels(t, charge, warp, tunnel, idle = 0) {
      const drive = Math.max(Math.pow(charge, 1.3), 0.75 * warp, idle);
      // The recordings are very deep (mostly below 100 Hz); they are played
      // faster, which lifts their pitch, and the charge one speeds up as it builds.
      if (loops.charge) {
        loops.charge.gain.gain.setTargetAtTime(0.95 * Math.pow(charge, 1.2), t, 0.1);
        loops.charge.src.playbackRate.setTargetAtTime(1.5 + 2.2 * charge, t, 0.1);
      }
      if (loops.cruise) {
        loops.cruise.gain.gain.setTargetAtTime(0.9 * Math.max(warp, idle * 1.5), t, 0.2);
        loops.cruise.src.playbackRate.setTargetAtTime(2.1 + 0.7 * warp, t, 0.3);
      }
      if (loops.hyperspace) {
        loops.hyperspace.gain.gain.setTargetAtTime(0.8 * tunnel, t, 0.25);
        loops.hyperspace.src.playbackRate.setTargetAtTime(1.35, t, 0.3);
      }
      // With recordings in place the synthesiser only supports them.
      const support = loops.charge || loops.cruise ? 0.4 : 1;
      engGain.gain.setTargetAtTime(0.5 * drive * support, t, 0.12);
      engFilter.frequency.setTargetAtTime(300 + 520 * drive, t, 0.15);
      const pitch = ENGINE_HZ * (1 + 0.3 * charge + 0.12 * warp);
      for (const o of engOscs) o.osc.frequency.setTargetAtTime(pitch * o.ratio, t, 0.2);
      throbLfo.frequency.setTargetAtTime(5 + 6 * charge + 2 * warp, t, 0.2);
      throbDepth.gain.setTargetAtTime(0.18 + 0.4 * charge + 0.15 * warp, t, 0.2);
      rumbleGain.gain.setTargetAtTime(loops.cruise ? 0 : 0.3 * Math.max(charge * 0.6, warp), t, 0.15);
      rushGain.gain.setTargetAtTime(0.1 * warp + (loops.hyperspace ? 0.12 : 0.85) * tunnel, t, 0.2);
      rushFilter.frequency.setTargetAtTime(1300 + 500 * tunnel, t, 0.3);
      toneGain.gain.setTargetAtTime(0.07 * tunnel, t, 0.3);
    },
    jump(t) {
      if (samples.jump) { shot(t, samples.jump, 1.0); return; }
      tone(t, 'sine', 180, 40, 1.8, 0.8); // the thump
      tone(t, 'sawtooth', 820, 190, 1.7, 0.3, 0.02); // the note that slides down
      burst(t, 3800, 300, 1.5, 0.75);
    },
    chirp(t) {
      const f = 3200 + Math.random() * 1500;
      tone(t, 'sine', f, f * 2, 0.9, 0.018, 0.05);
    },
    dropOut(t) {
      if (samples.dropOut) { shot(t, samples.dropOut, 0.7); tone(t, 'sine', 150, 42, 0.9, 0.35); return; }
      tone(t, 'sine', 230, 42, 1.1, 0.6);
      burst(t, 3500, 260, 0.9, 0.5);
    },
    arrive(t) {
      if (samples.arrive) { shot(t, samples.arrive, 0.8, 1.5); return; }
      tone(t, 'sine', 85, 36, 0.9, 0.4);
      burst(t, 900, 110, 0.7, 0.18);
    },
  };
}

/** Turns the drive's state, frame by frame, into calls on the voices. */
export function createSequencer(voices, chargeTime = CHARGE_TIME) {
  let lastState = 'idle';
  let jumpPlayed = false;
  let lastDropped = false;
  let nextChirp = 0;
  return function step(drive, t) {
    const charging = drive.state === 'charging';
    if (drive.state !== lastState) {
      if (charging) jumpPlayed = false;
      if (drive.state === 'jump' && lastState === 'charging' && !jumpPlayed) voices.jump(t);
      if (drive.state === 'idle' && lastState === 'jump') voices.arrive(t);
      lastState = drive.state;
    }
    if (charging) {
      // The recording's boom comes a little after its start: begin it early
      // so the boom lands exactly on the jump.
      if (!jumpPlayed && voices.jumpLead > 0 && drive.charge >= 1 - voices.jumpLead / chargeTime) {
        voices.jump(t);
        jumpPlayed = true;
      }
    }
    const dropped = drive.state === 'jump' && drive.interstellar && drive.phase > DROP_OUT_AT;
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

const READY_LINE_SECONDS = 1.7; // how long "Warp drive initialized" takes to say (until its recording has loaded)

/**
 * The ship computer's two lines: recordings made with the Piper speech
 * synthesiser (the public-domain "Kristin" voice) and given a robotic sound by
 * tools/voice_fx.py, so they sound the same on every device. Where a recording
 * has not loaded (yet), the browser's own speech synthesiser reads the line.
 */
function createComputerVoice() {
  const fallback = createShipVoice();
  let ctx = null;
  let lines = {};
  let out = null;
  let playing = null;
  return {
    attach(context, buffers) {
      ctx = context;
      lines = buffers;
      out = ctx.createGain();
      out.gain.value = 0.8;
      out.connect(ctx.destination);
    },
    /** How long a line lasts, in seconds. */
    duration(key, guess) {
      return lines[key]?.duration ?? guess;
    },
    say(key, text) {
      const buffer = lines[key];
      if (!ctx || !buffer || ctx.state !== 'running') { fallback.say(text); return; }
      this.hush();
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(out);
      src.start();
      playing = src;
      src.onended = () => { if (playing === src) playing = null; };
    },
    hush() {
      fallback.hush();
      try { playing?.stop(); } catch { /* already over */ }
      playing = null;
    },
  };
}

/**
 * The ship computer's voice, using the speech synthesiser built into the
 * browser. No sound files: the voice is whichever English voice the player's
 * system offers, so it differs from one device to another.
 */
function createShipVoice() {
  const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
  // Soft female English voices, best first.
  const PREFERRED = [
    /Microsoft (Sonia|Libby|Maisie).*Natural/i, /Microsoft (Aria|Jenny|Ava|Emma|Michelle).*Natural/i,
    /Google UK English Female/i, /Microsoft (Sonia|Libby|Hazel|Susan)/i, /Serena|Kate|Martha|Stephanie/i,
    /Samantha|Karen|Moira|Tessa|Fiona/i, /Microsoft (Aria|Jenny|Zira)/i, /female/i,
  ];
  const MALE = /\b(male|David|Mark|George|Ryan|Guy|Daniel|Thomas|Oliver|James|Richard|Alex|Fred|Arthur|Gordon)\b/i;
  function pickVoice() {
    // Only ever an English voice: another language's voice reading English
    // sounds wrong (an Italian voice was mistaken for a Russian accent).
    const english = synth.getVoices().filter((v) => /^en[-_]/i.test(v.lang));
    for (const pattern of PREFERRED) {
      const found = english.find((v) => pattern.test(v.name));
      if (found) return found;
    }
    return english.find((v) => !MALE.test(v.name)) ?? null;
  }
  if (synth) synth.getVoices(); // some browsers only start loading the list when first asked
  return {
    say(text) {
      if (!synth) return;
      const voice = pickVoice();
      if (!voice) return; // no suitable English voice on this device: stay silent
      synth.cancel(); // never let lines queue up behind each other
      const line = new SpeechSynthesisUtterance(text);
      line.voice = voice;
      line.lang = voice.lang;
      line.rate = 0.92;
      line.pitch = 1.0;
      line.volume = 0.85;
      synth.speak(line);
    },
    hush() {
      synth?.cancel();
    },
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
      loadSamples(ctx).then((buffers) => {
        voices.attach(buffers);
        computer.attach(ctx, buffers);
      });
    }
    if (ctx.state === 'suspended') ctx.resume();
  }

  const computer = createComputerVoice();
  let voiceState = 'idle';
  let announcedReady = false;

  function update(drive) {
    // The ship's computer calls out the two key moments.
    if (drive.state !== voiceState) {
      if (drive.state === 'aligning' && enabled) computer.say('voiceEngaged', 'Target engaged');
      if (drive.state === 'charging') announcedReady = false;
      if (drive.state === 'idle' && voiceState !== 'jump') computer.hush(); // drive aborted
      voiceState = drive.state;
    }
    // Spoken a moment early, so the sentence ends as the ship jumps.
    if (drive.state === 'charging' && !announcedReady && enabled
        && drive.charge >= 1 - computer.duration('voiceReady', READY_LINE_SECONDS) / CHARGE_TIME) {
      computer.say('voiceReady', 'Warp drive initialized');
      announcedReady = true;
    }

    if (!ctx || !enabled || ctx.state !== 'running') return;
    step(drive, ctx.currentTime);
  }

  function setEnabled(on) {
    enabled = on;
    if (!on) computer.hush();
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
  const voices = buildVoices(ctx);
  voices.attach(await loadSamples(ctx));
  const step = createSequencer(voices);
  for (const f of frames) step(f.drive, f.t);
  const buffer = await ctx.startRendering();
  return buffer.getChannelData(0);
}
