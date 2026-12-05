// On touch screens there is no pointer passing over the sky to reveal which
// stars can be travelled to. Instead, each named star that is bright enough to
// see glows softly now and then, each at its own moment, so the eye is drawn
// to the stars a finger can tap: the star's point swells into a soft glow
// and fades again.
import * as THREE from 'three';
import { catalogScenePosition, setStarCamera } from './stars.js';
import { GLARE_GLSL } from './glare.js';

const vert = /* glsl */ `
attribute float absmag;
attribute float phase;
uniform vec3 uCamHigh;
uniform vec3 uCamLow;
uniform float uTime;
uniform float uPixelRatio;
varying float vAlpha;
${GLARE_GLSL}
void main() {
  vec3 rel = (position - uCamHigh) - uCamLow;
  float d = max(length(rel), 1e-7);
  float m = absmag + 5.0 * log(d) / log(10.0) - 5.0 + glarePenalty(rel / d);
  // Only stars that can be seen (and tapped) from here, and not the one the
  // ship is parked at.
  float seen = (1.0 - smoothstep(6.5, 7.5, m)) * step(1e-5, d);
  // A slow swell, each star in its own rhythm (a cycle of 3.4 to 4.9 s): each
  // glow lasts about 2 s, rising and fading gently, then about 2 s of rest.
  float wave = sin(uTime * 6.2832 / (3.42 + phase * 1.52) + phase * 40.0);
  vAlpha = 0.7 * seen * smoothstep(0.03, 1.0, wave);
  vec3 dir = mat3(viewMatrix) * (rel / d);
  gl_Position = projectionMatrix * vec4(dir, 1.0);
  gl_Position.z = gl_Position.w * 0.999999;
  gl_PointSize = 18.0 * uPixelRatio;
  if (vAlpha < 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); // nothing to draw
}`;

const frag = /* glsl */ `
uniform float uOpacity;
varying float vAlpha;
void main() {
  float r = length(gl_PointCoord - 0.5) * 2.0;
  // A soft glow round the star's own point, brightest at its centre: no ring.
  // Brighter and fuller towards its edge (the size stays the same), so it
  // still shows round the bigger, brighter stars, whose own light fills the
  // middle.
  float glow = exp(-r * r * 5.0);
  float a = 0.8 * glow * vAlpha * uOpacity * (1.0 - smoothstep(0.85, 1.0, r));
  gl_FragColor = vec4(vec3(1.0, 0.91, 0.72) * a, a);
}`;

/** @param stars the named stars (with x, y, z in parsecs and absmag) */
export function createStarHints(scene, stars, pixelRatio, glareUniforms) {
  const positions = new Float32Array(stars.length * 3);
  const absmag = new Float32Array(stars.length);
  const phase = new Float32Array(stars.length);
  const v = new THREE.Vector3();
  stars.forEach((s, i) => {
    catalogScenePosition(s.x, s.y, s.z, v);
    positions.set([v.x, v.y, v.z], i * 3);
    absmag[i] = s.absmag;
    phase[i] = (Math.sin(i * 12.9898) * 43758.5453) % 1 + (i % 7) / 7; // spread the rhythms
    phase[i] = phase[i] - Math.floor(phase[i]);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('absmag', new THREE.BufferAttribute(absmag, 1));
  geo.setAttribute('phase', new THREE.BufferAttribute(phase, 1));
  const mat = new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: {
      uCamHigh: { value: new THREE.Vector3() },
      uCamLow: { value: new THREE.Vector3() },
      uTime: { value: 0 },
      uPixelRatio: { value: pixelRatio },
      uOpacity: { value: 0 },
      ...glareUniforms,
    },
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = -98; // over the stars, under everything else
  points.visible = false;
  scene.add(points);
  return {
    setPixelRatio(pr) { mat.uniforms.uPixelRatio.value = pr; },
    /**
     * @param on whether the hints should show (a touch screen, nothing else going on)
     * @param strength 0..1, how strongly (they fade out far from the Sun)
     */
    update(on, camKm, pcKm, timeSec, dt, strength = 1) {
      const u = mat.uniforms;
      u.uOpacity.value += ((on ? strength : 0) - u.uOpacity.value) * Math.min(1, dt * 3);
      points.visible = u.uOpacity.value > 0.01;
      if (!points.visible) return;
      u.uTime.value = timeSec;
      setStarCamera(u, camKm, pcKm);
    },
  };
}
