// How an apparent magnitude turns into an on-screen point of light.
// The same curve is used on the CPU (planets, Sun) and in the star shader,
// so everything in the sky is on one consistent brightness scale.

export const MAG_LIMIT = 6.5; // faintest magnitude drawn at "full" visibility
export const MAX_POINT_PX = 14;

export function magToSizePx(m) {
  const s = 1.6 + 1.15 * Math.pow(Math.max(0, MAG_LIMIT - m), 0.9);
  return Math.min(s, MAX_POINT_PX);
}

export function magToAlpha(m) {
  const b = Math.pow(10, 0.4 * (MAG_LIMIT - m));
  return Math.min(1, 0.38 * Math.sqrt(b));
}

/** GLSL version of the two functions above. */
export const MAG_GLSL = /* glsl */ `
float magToSizePx(float m) {
  return min(1.6 + 1.15 * pow(max(0.0001, ${MAG_LIMIT.toFixed(1)} - m), 0.9), ${MAX_POINT_PX.toFixed(1)});
}
float magToAlpha(float m) {
  float b = pow(10.0, 0.4 * (${MAG_LIMIT.toFixed(1)} - m));
  return min(1.0, 0.38 * sqrt(b));
}`;

/** B-V colour index -> approximate RGB of the star. */
export function bvToRgb(bv) {
  bv = Math.max(-0.4, Math.min(2.0, bv));
  let r, g, b, t;
  if (bv < 0.0) { t = (bv + 0.4) / 0.4; r = 0.61 + 0.11 * t + 0.1 * t * t; }
  else if (bv < 0.4) { t = bv / 0.4; r = 0.83 + 0.17 * t; }
  else r = 1.0;

  if (bv < 0.0) { t = (bv + 0.4) / 0.4; g = 0.7 + 0.07 * t + 0.1 * t * t; }
  else if (bv < 0.4) { t = bv / 0.4; g = 0.87 + 0.11 * t; }
  else if (bv < 1.6) { t = (bv - 0.4) / 1.2; g = 0.98 - 0.16 * t; }
  else { t = (bv - 1.6) / 0.4; g = 0.82 - 0.5 * t * t; }

  if (bv < 0.4) b = 1.0;
  else if (bv < 1.5) { t = (bv - 0.4) / 1.1; b = 1.0 - 0.47 * t + 0.1 * t * t; }
  else if (bv < 1.94) { t = (bv - 1.5) / 0.44; b = 0.63 - 0.6 * t * t; }
  else b = 0.03;

  return [r, g, b];
}
