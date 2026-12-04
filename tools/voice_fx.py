"""Give a synthesised voice line a 'ship computer' sound.

How the game's two lines were made (Piper and the voice live in data-raw/voice/):
  echo "Target engaged!" | piper.exe --model en_US-kristin-medium.onnx --output_file engaged.wav       --noise_scale 0.9 --noise_w 0.9 --length_scale 0.95
  echo "Warp drive initialized!" | piper.exe ... (same settings) --output_file ready.wav
  python -I tools/voice_fx.py --robot=2 engaged.wav line-engaged.wav   (then to mp3 with ffmpeg)


Usage: python -I voice_fx.py <in.wav> <out.wav> [<in2.wav> ...] (inputs are joined with a pause)

Chain: resample to 44.1 kHz, trim, high-pass 140 Hz, presence lift near 3 kHz,
a faint chorus (a slightly synthetic sheen), a short bright room, then peak
normalisation with short fades.
"""
import sys
import numpy as np
from scipy.io import wavfile
from scipy import signal

SR = 44100


def load(path):
    sr, x = wavfile.read(path)
    x = x.astype(np.float64)
    if x.ndim > 1:
        x = x.mean(axis=1)
    x /= 32768.0
    if sr != SR:
        g = np.gcd(sr, SR)
        x = signal.resample_poly(x, SR // g, sr // g)
    # Trim silence at the ends (keep a few milliseconds).
    level = np.abs(x) > 0.01
    if level.any():
        a = max(0, np.argmax(level) - int(0.01 * SR))
        b = min(len(x), len(x) - np.argmax(level[::-1]) + int(0.04 * SR))
        x = x[a:b]
    return x


def peaking(x, f0, gain_db, q):
    a = 10 ** (gain_db / 40)
    w = 2 * np.pi * f0 / SR
    alpha = np.sin(w) / (2 * q)
    b = [1 + alpha * a, -2 * np.cos(w), 1 - alpha * a]
    den = [1 + alpha / a, -2 * np.cos(w), 1 - alpha / a]
    return signal.lfilter(b, den, x)


def chorus(x, depth_ms=0.35, base_ms=(9.0, 13.0), rate_hz=(0.6, 0.9), mix=0.16):
    n = np.arange(len(x))
    out = x.copy()
    for base, rate in zip(base_ms, rate_hz):
        d = (base + depth_ms * np.sin(2 * np.pi * rate * n / SR)) * SR / 1000
        idx = n - d
        i0 = np.floor(idx).astype(int)
        f = idx - i0
        i0 = np.clip(i0, 0, len(x) - 1)
        i1 = np.clip(i0 + 1, 0, len(x) - 1)
        out += mix * (x[i0] * (1 - f) + x[i1] * f)
    return out / (1 + mix * len(base_ms))


def room(x, decay_s=0.32, mix=0.13, seed=7):
    rng = np.random.default_rng(seed)
    n = int(decay_s * 3 * SR)
    t = np.arange(n) / SR
    ir = rng.standard_normal(n) * np.exp(-t / (decay_s / 3))
    # A few early reflections off hard, close walls.
    for ms, g in ((7, 0.5), (13, 0.35), (21, 0.25)):
        ir[int(ms * SR / 1000)] += g * 6
    ir = signal.lfilter(*signal.butter(2, 600 / (SR / 2), 'high'), ir)  # bright, not boomy
    ir /= np.sqrt(np.sum(ir ** 2))
    wet = signal.fftconvolve(x, ir)
    dry = np.concatenate([x, np.zeros(len(wet) - len(x))])
    return (1 - mix) * dry + mix * wet


def metal(x, mix=0.22):
    # A short resonant comb (a hard little cabin) and a faint ring modulation:
    # the sound of a voice coming through the ship's own circuits.
    d = int(0.0045 * SR)
    y = x.copy()
    for i in range(d, len(y)):
        y[i] += 0.42 * y[i - d]
    y /= np.max(np.abs(y)) / max(1e-9, np.max(np.abs(x)))
    t = np.arange(len(x)) / SR
    ring = x * np.sin(2 * np.pi * 70 * t)
    return (1 - mix) * x + mix * 0.7 * y + 0.06 * ring


def robot(x, level):
    """Robot voice in three strengths: a resonant metal comb, ring modulation
    (the classic 'voice through circuits' buzz) and a little digital grit."""
    comb_fb = {1: 0.45, 2: 0.6, 3: 0.72}[level]
    ring_mix = {1: 0.12, 2: 0.25, 3: 0.4}[level]
    grit = {1: 0.0, 2: 0.25, 3: 0.45}[level]
    peak = np.max(np.abs(x))
    # Metal: two combs a little apart, so it rings without one single whistle.
    y = np.zeros_like(x)
    for ms in (3.1, 4.7):
        d = int(ms * SR / 1000)
        a = np.zeros(d + 1); a[0] = 1; a[-1] = -comb_fb
        y += signal.lfilter([1.0], a, x)
    y *= peak / max(1e-9, np.max(np.abs(y)))
    t = np.arange(len(x)) / SR
    ring = y * np.sin(2 * np.pi * 62 * t)
    out = (1 - ring_mix) * (0.45 * x + 0.55 * y) + ring_mix * ring * 1.6
    if grit:
        # Fewer samples and fewer levels, blended in: a digital edge.
        step = 3
        held = np.repeat(out[::step], step)[: len(out)]
        q = np.round(held * 48) / 48
        out = (1 - grit) * out + grit * q
    # Keep it clear: a speech band.
    out = signal.lfilter(*signal.butter(2, [180 / (SR / 2), 7500 / (SR / 2)], 'band'), out)
    return out * peak / max(1e-9, np.max(np.abs(out)))


def pitch(x, semitones):
    # Lower (or raise) the voice by playing it slower (or faster).
    r = 2 ** (semitones / 12)
    up, down = int(round(1000 / r)), 1000
    g = np.gcd(up, down)
    return signal.resample_poly(x, up // g, down // g)


def main():
    args = sys.argv[1:]
    semis = 0.0
    strong = False
    robot_level = 0
    while args and args[0].startswith('--'):
        flag = args.pop(0)
        if flag == '--metal':
            strong = True
        elif flag.startswith('--robot='):
            robot_level = int(flag.split('=')[1])
        elif flag.startswith('--pitch='):
            semis = float(flag.split('=')[1])
    *inputs, out = args
    parts = []
    for p in inputs:
        parts.append(load(p))
        parts.append(np.zeros(int(0.7 * SR)))
    x = np.concatenate(parts[:-1])
    if semis:
        x = pitch(x, semis)
    x = signal.lfilter(*signal.butter(2, 140 / (SR / 2), 'high'), x)
    x = peaking(x, 3000, 3.0, 0.9)
    x = peaking(x, 250, -2.0, 0.8)
    x = chorus(x)
    if strong:
        x = metal(x)
    if robot_level:
        x = robot(x, robot_level)
    x = room(x)
    # Trim the reverb tail where it has died away, then fade the ends.
    level = np.abs(x) > 0.002
    end = len(x) - np.argmax(level[::-1]) + int(0.02 * SR)
    x = x[:end]
    fade = int(0.008 * SR)
    x[:fade] *= np.linspace(0, 1, fade)
    x[-fade * 4:] *= np.linspace(1, 0, fade * 4)
    x *= 0.89 / max(1e-9, np.max(np.abs(x)))  # peak at -1 dBFS
    wavfile.write(out, SR, (x * 32767).astype(np.int16))


if __name__ == '__main__':
    main()
