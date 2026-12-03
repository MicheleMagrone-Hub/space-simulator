"""Prepare the jump-drive sound files for the game.

Usage: python -I tools/build_audio.py <raw_dir> <out_dir> <tmp_dir>

The raw files are CC0 sounds (see public/audio/CREDITS.txt). Loops are made
truly seamless (the tail is cross-faded into the head) and written as small
mono WAV files, because MP3 adds padding that would leave a gap at the loop
point. One-shots are trimmed, levelled and written as MP3.
"""
import os
import subprocess
import sys

import numpy as np
from scipy.io import wavfile
from scipy.signal import resample_poly

RAW, OUT, TMP = sys.argv[1:4]
SR = 44100
os.makedirs(OUT, exist_ok=True)
os.makedirs(TMP, exist_ok=True)


def decode(name):
    """Any audio file -> mono float array at 44.1 kHz (via ffmpeg)."""
    wav = os.path.join(TMP, name + '.dec.wav')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', os.path.join(RAW, name + '.mp3'),
                    '-ac', '1', '-ar', str(SR), wav], check=True)
    sr, x = wavfile.read(wav)
    assert sr == SR
    return x.astype(np.float64) / 32768.0


def cut(x, start, end=None):
    return x[int(start * SR):(int(end * SR) if end else None)]


def seamless(x, fade):
    """Cross-fade the last `fade` seconds into the first, so end flows into start."""
    n = int(fade * SR)
    t = np.linspace(0.0, 1.0, n)
    blend = x[-n:] * np.cos(t * np.pi / 2) + x[:n] * np.sin(t * np.pi / 2)
    return np.concatenate([x[n:-n], blend])


def level(x, peak=0.9):
    return x * (peak / max(1e-9, np.abs(x).max()))


def trim_silence(x, threshold=0.01):
    loud = np.nonzero(np.abs(x) > threshold)[0]
    return x[max(0, loud[0] - 200):] if len(loud) else x


def fade_out(x, seconds):
    n = min(len(x), int(seconds * SR))
    y = x.copy()
    y[-n:] *= np.linspace(1.0, 0.0, n)
    return y


def write_wav(name, x, rate):
    y = resample_poly(x, 1, SR // rate)
    path = os.path.join(OUT, name)
    wavfile.write(path, rate, np.clip(y * 32767, -32768, 32767).astype(np.int16))
    print('%-22s %6.2f s  %7d bytes' % (name, len(y) / rate, os.path.getsize(path)))


def write_mp3(name, x):
    tmp = os.path.join(TMP, name + '.wav')
    wavfile.write(tmp, SR, np.clip(x * 32767, -32768, 32767).astype(np.int16))
    path = os.path.join(OUT, name)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', tmp, '-codec:a', 'libmp3lame', '-b:a', '96k', path], check=True)
    print('%-22s %6.2f s  %7d bytes' % (name, len(x) / SR, os.path.getsize(path)))


# Loops. Charge and cruise are deep rumbles (almost nothing above 400 Hz), so a
# low sample rate loses nothing even when the game plays them faster.
write_wav('charge_loop.wav', level(seamless(cut(decode('charge'), 0.6, 5.9), 0.8)), 11025)
write_wav('cruise_loop.wav', level(seamless(cut(decode('cruise'), 0.3, 17.5), 1.5)), 11025)
write_wav('hyperspace_loop.wav', level(seamless(cut(decode('hyperspace'), 0.15, 13.2), 1.2)), 22050)

# One-shots. The jump file is a quiet whoosh then a boom: after trimming, the
# boom lands about 0.65 s in (the game starts it that much before the jump).
write_mp3('jump.mp3', level(fade_out(cut(decode('jump'), 0.25), 0.4)))
write_mp3('dropout.mp3', level(trim_silence(decode('dropout'))))
write_mp3('arrive.mp3', level(trim_silence(decode('arrive'))))
write_mp3('pip.mp3', level(fade_out(trim_silence(decode('pip'))[:int(0.22 * SR)], 0.03), 0.8))
