// Real stars from the HYG catalogue, each at its true 3D position. Only stars
// with a measured distance are included (tools/build_stars.py leaves out the
// ones the catalogue files at a placeholder distance).
// The shader works out direction and brightness from the ship's position,
// so constellations genuinely change shape as you travel between stars.
import * as THREE from 'three';
import { eqjToScene } from '../constants.js';
import { MAG_GLSL, bvToRgb } from './magnitude.js';
import { GLARE_GLSL } from './glare.js';

const vert = /* glsl */ `
attribute float absmag;
attribute vec3 starColor;
uniform vec3 uCamHigh;
uniform vec3 uCamLow;
uniform float uPixelRatio;
varying vec3 vColor;
varying float vAlpha;
${MAG_GLSL}
${GLARE_GLSL}
void main() {
  // The camera position (parsecs) arrives split in two floats per axis.
  // Subtracting the coarse part first is exact when the ship is next to a
  // star, so that star stays put even hundreds of light-years from home.
  vec3 rel = (position - uCamHigh) - uCamLow;
  float d = max(length(rel), 1e-7);
  float m = absmag + 5.0 * log(d) / log(10.0) - 5.0;
  float boost = 1.0 + clamp((2.5 - m) * 0.3, 0.0, 1.6); // bright stars bloom a little
  vColor = starColor * boost;
  // Stars close to something bright are washed out, the faintest first.
  float mSeen = m + glarePenalty(rel / d);
  vAlpha = magToAlpha(mSeen);
  vec3 dir = mat3(viewMatrix) * (rel / d);
  gl_Position = projectionMatrix * vec4(dir, 1.0);
  gl_Position.z = gl_Position.w * 0.999999; // always behind everything else
  gl_PointSize = magToSizePx(mSeen) * uPixelRatio;
}`;

const frag = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r2 = dot(c, c) * 4.0;
  if (r2 > 1.0) discard;
  float a = exp(-r2 * 4.5);
  gl_FragColor = vec4(vColor, vAlpha * a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/**
 * Scene-frame position (parsecs) of a catalogue star, rounded exactly the way
 * the star-field buffer rounds it, so a star's sphere and its point of light
 * land on the same spot.
 */
export function catalogScenePosition(x, y, z, out) {
  eqjToScene(Math.fround(x), Math.fround(y), Math.fround(z), out);
  return out.set(Math.fround(out.x), Math.fround(out.y), Math.fround(out.z));
}

const camPc = new THREE.Vector3();
/** Feed the ship position (km) to the star shader as coarse + fine parts. */
export function setStarCamera(uniforms, camKm, pcKm) {
  camPc.copy(camKm).multiplyScalar(1 / pcKm);
  const hx = Math.fround(camPc.x), hy = Math.fround(camPc.y), hz = Math.fround(camPc.z);
  uniforms.uCamHigh.value.set(hx, hy, hz);
  uniforms.uCamLow.value.set(camPc.x - hx, camPc.y - hy, camPc.z - hz);
}

export async function createStars(scene, pixelRatio, glareUniforms) {
  const res = await fetch(`${import.meta.env.BASE_URL}data/stars.bin`);
  if (!res.ok) throw new Error(`stars.bin: HTTP ${res.status}`);
  const raw = new Float32Array(await res.arrayBuffer()); // x, y, z (pc, EQJ), absmag, B-V
  const count = Math.floor(raw.length / 5);

  const positions = new Float32Array(count * 3);
  const absmag = new Float32Array(count);
  const colors = new Float32Array(count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < count; i++) {
    const o = i * 5;
    eqjToScene(raw[o], raw[o + 1], raw[o + 2], v);
    positions[i * 3] = v.x;
    positions[i * 3 + 1] = v.y;
    positions[i * 3 + 2] = v.z;
    absmag[i] = raw[o + 3];
    const [r, g, b] = bvToRgb(raw[o + 4]);
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('absmag', new THREE.BufferAttribute(absmag, 1));
  geo.setAttribute('starColor', new THREE.BufferAttribute(colors, 3));

  const mat = new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: {
      uCamHigh: { value: new THREE.Vector3() },
      uCamLow: { value: new THREE.Vector3() },
      uPixelRatio: { value: pixelRatio },
      ...glareUniforms,
    },
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });

  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  points.renderOrder = -100;
  scene.add(points);
  return { points, count, uniforms: mat.uniforms };
}
