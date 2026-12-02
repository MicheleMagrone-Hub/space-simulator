// Glare: a bright body in view drowns out the stars around it, the way your
// eyes (or a camera) cannot see faint stars next to the Sun or a sunlit planet.
// Each frame the brightest few bodies are handed to the star-field and
// Milky Way shaders, which fade whatever lies close to them, faintest first.
import * as THREE from 'three';

const MAX_SOURCES = 4;

/** GLSL shared by the shaders that are dimmed by glare. `dir` is a scene-frame unit vector. */
export const GLARE_GLSL = /* glsl */ `
uniform vec3 uGlareDir[${MAX_SOURCES}];
uniform vec3 uGlareParams[${MAX_SOURCES}]; // x: inner angle, y: outer angle (rad), z: magnitudes lost
uniform float uMagPenalty;                 // magnitudes lost everywhere (eyes adapted to brightness)
float glarePenalty(vec3 dir) {
  float pen = uMagPenalty;
  for (int i = 0; i < ${MAX_SOURCES}; i++) {
    float ang = acos(clamp(dot(dir, uGlareDir[i]), -1.0, 1.0));
    pen += uGlareParams[i].z * (1.0 - smoothstep(uGlareParams[i].x, uGlareParams[i].y, ang));
  }
  return pen;
}`;

export function createGlare() {
  const uniforms = {
    uGlareDir: { value: Array.from({ length: MAX_SOURCES }, () => new THREE.Vector3(0, 1, 0)) },
    uGlareParams: { value: Array.from({ length: MAX_SOURCES }, () => new THREE.Vector3(0, 0.001, 0)) },
    uMagPenalty: { value: 0 },
  };
  const sources = [];
  const toCam = new THREE.Vector3();
  const toSun = new THREE.Vector3();

  /** @param bodies each with rel (camera-relative km), pos (heliocentric km), radius, kind, albedo */
  function update(bodies, dt) {
    sources.length = 0;
    let adapt = 0;
    for (const b of bodies) {
      const dist = b.rel.length();
      const a = Math.asin(Math.min(1, b.radius / Math.max(dist, 1e-6))); // angular radius
      if (a < 0.004) continue; // too small on screen to dazzle
      let lost;
      let inner;
      let outer;
      if (b.kind === 'star') {
        // A star blots out the sky in a wide zone around its disc, but the
        // effect stays local: turn your back on it and the stars are all there.
        lost = 12;
        inner = a * 1.6;
        outer = Math.min(a * 3.5 + 0.55, 1.9);
      } else {
        // How much of the sunlit side faces us, and how reflective the body is.
        toCam.copy(b.rel).negate().normalize();
        toSun.copy(b.pos).negate().normalize();
        const lit = 0.5 * (1 + toCam.dot(toSun));
        const bright = THREE.MathUtils.clamp(0.25 + b.albedo * 1.2, 0, 1) * lit;
        if (bright < 0.03) continue;
        // A planet only shines by reflected light: it takes the edge off the
        // stars right around it, nothing more.
        lost = 2.4 * bright;
        inner = a * (1 + 0.1 * bright);
        outer = a * (1 + 1.3 * bright) + 0.01;
        adapt += 0.7 * bright * THREE.MathUtils.smoothstep(a, 0.08, 0.7);
      }
      sources.push({ b, lost, inner, outer, score: lost * outer });
    }
    sources.sort((x, y) => y.score - x.score);
    for (let i = 0; i < MAX_SOURCES; i++) {
      const s = sources[i];
      if (s) {
        uniforms.uGlareDir.value[i].copy(s.b.rel).normalize();
        uniforms.uGlareParams.value[i].set(s.inner, s.outer, s.lost);
      } else {
        uniforms.uGlareParams.value[i].set(0, 0.001, 0);
      }
    }
    // Eyes take a moment to adapt when a bright body enters or leaves the view.
    const u = uniforms.uMagPenalty;
    u.value += (Math.min(adapt, 9) - u.value) * Math.min(1, dt * 1.6);
  }

  return { uniforms, update };
}
