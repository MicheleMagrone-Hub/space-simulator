// Developer tool: renders a whole jump's audio offline and prints, second by
// second, loudness and how the energy is spread over frequency bands. Lets the
// drive sound be tuned by measurement. In the dev server's page console:
//   (await import('/tools/audio_probe.js')).probe()
import { renderOffline } from '/src/audio.js';

const smooth = (x, a, b) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Drive state over time for: 1 s idle, charge, an interstellar jump, 3 s idle. */
export function timeline(chargeTime = 5, travelTime = 20, interstellar = true) {
  const total = 1 + chargeTime + travelTime + 3;
  const frames = [];
  for (let i = 0; i < total * 60; i++) {
    const t = i / 60;
    let drive = { state: 'idle', charge: 0, warp: 0, tunnel: 0, progress: 0, interstellar };
    if (t >= 1 && t < 1 + chargeTime) {
      const c = (t - 1) / chargeTime;
      drive = { state: 'charging', charge: c, warp: c * c * 0.22, tunnel: 0, progress: 0, interstellar };
    } else if (t >= 1 + chargeTime && t < 1 + chargeTime + travelTime) {
      const tau = (t - 1 - chargeTime) / travelTime;
      drive = {
        state: 'jump', charge: 1, progress: tau, interstellar,
        warp: smooth(tau, 0, 0.1) * (1 - smooth(tau, 0.5, 0.78)),
        tunnel: interstellar ? smooth(tau, 0.05, 0.14) * (1 - smooth(tau, 0.5, 0.55)) : 0,
      };
    }
    frames.push({ t, drive });
  }
  return { total, frames };
}

const N = 4096;
function spectrumPower(x, start, sampleRate) {
  const re = new Float64Array(N);
  const im = new Float64Array(N);
  const power = new Float64Array(N / 2);
  for (let o = start; o + N <= start + sampleRate; o += N / 2) {
    for (let i = 0; i < N; i++) { re[i] = x[o + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); im[i] = 0; }
    for (let i = 1, j = 0; i < N; i++) {
      let bit = N >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= N; len <<= 1) {
      const ang = (-2 * Math.PI) / len;
      for (let i = 0; i < N; i += len) {
        for (let k = 0; k < len / 2; k++) {
          const wr = Math.cos(ang * k), wi = Math.sin(ang * k);
          const a = i + k, b = a + len / 2;
          const xr = re[b] * wr - im[b] * wi, xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
        }
      }
    }
    for (let i = 0; i < N / 2; i++) power[i] += re[i] * re[i] + im[i] * im[i];
  }
  return power;
}

const BANDS = [[20, 60], [60, 150], [150, 400], [400, 1200], [1200, 4000], [4000, 12000]];

export async function probe(chargeTime = 5, travelTime = 20, interstellar = true) {
  const sampleRate = 44100;
  const { total, frames } = timeline(chargeTime, travelTime, interstellar);
  const x = await renderOffline(total, frames, sampleRate);
  let peak = 0;
  for (const v of x) peak = Math.max(peak, Math.abs(v));
  const rows = [`peak ${peak.toFixed(2)}`, 'sec\trms\t20-60\t60-150\t150-400\t400-1.2k\t1.2-4k\t4-12k\tcentroid\tpeakHz'];
  for (let s = 0; s < total; s++) {
    const p = spectrumPower(x, s * sampleRate, sampleRate);
    let tot = 1e-20, cen = 0, pk = 0, pkv = 0;
    const be = BANDS.map(() => 0);
    for (let i = 1; i < N / 2; i++) {
      const f = (i * sampleRate) / N;
      tot += p[i];
      cen += f * p[i];
      if (p[i] > pkv && f > 25 && f < 6000) { pkv = p[i]; pk = f; }
      BANDS.forEach((b, k) => { if (f >= b[0] && f < b[1]) be[k] += p[i]; });
    }
    let sq = 0;
    for (let i = s * sampleRate; i < (s + 1) * sampleRate; i++) sq += x[i] * x[i];
    rows.push([s, (10 * Math.log10(sq / sampleRate + 1e-12)).toFixed(1),
      ...be.map((v) => (10 * Math.log10(v / tot + 1e-12)).toFixed(1)), Math.round(cen / tot), Math.round(pk)].join('\t'));
  }
  return rows.join('\n');
}
