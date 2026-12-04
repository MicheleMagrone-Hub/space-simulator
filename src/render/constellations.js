// Constellation figures: the lines joining the stars of one constellation,
// shown while the pointer rests on one of its stars. Each line runs between the
// stars' real positions, so the figure is the familiar one only from near the
// Sun — which is where it is shown.
// Figures: Stellarium "modern_iau" sky culture (CC BY-SA 4.0), built by
// tools/build_constellations.py.
import * as THREE from 'three';
import { catalogScenePosition, setStarCamera } from './stars.js';

const vert = /* glsl */ `
uniform vec3 uCamHigh;
uniform vec3 uCamLow;
void main() {
  // Same projection as the star field: direction only, from the ship.
  vec3 rel = (position - uCamHigh) - uCamLow;
  vec3 dir = mat3(viewMatrix) * normalize(rel);
  gl_Position = projectionMatrix * vec4(dir, 1.0);
  gl_Position.z = gl_Position.w * 0.999999;
}`;

const frag = /* glsl */ `
uniform float uOpacity;
void main() {
  gl_FragColor = vec4(vec3(0.55, 0.74, 1.0) * uOpacity, uOpacity);
}`;

export async function createConstellations(scene) {
  const res = await fetch(`${import.meta.env.BASE_URL}data/constellations.json`);
  if (!res.ok) throw new Error(`constellations.json: HTTP ${res.status}`);
  const figures = await res.json();

  const material = new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: {
      uCamHigh: { value: new THREE.Vector3() },
      uCamLow: { value: new THREE.Vector3() },
      uOpacity: { value: 0 },
    },
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
    depthTest: false,
  });
  const lines = new THREE.LineSegments(new THREE.BufferGeometry(), material);
  lines.frustumCulled = false;
  lines.renderOrder = -99; // just over the stars, under everything else
  lines.visible = false;
  scene.add(lines);

  const cache = new Map();
  const v = new THREE.Vector3();
  function geometryFor(id) {
    if (cache.has(id)) return cache.get(id);
    const out = [];
    for (const chain of figures[id].lines) {
      for (let i = 0; i + 5 < chain.length; i += 3) {
        catalogScenePosition(chain[i], chain[i + 1], chain[i + 2], v);
        out.push(v.x, v.y, v.z);
        catalogScenePosition(chain[i + 3], chain[i + 4], chain[i + 5], v);
        out.push(v.x, v.y, v.z);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
    cache.set(id, geo);
    return geo;
  }

  let shown = null;
  return {
    /** Full name of a constellation from its three-letter code, if it has a figure. */
    nameOf: (id) => figures[id]?.name ?? null,
    /**
     * @param {string|null} id constellation to show (null: none)
     * @param {THREE.Vector3} camKm ship position
     */
    update(id, camKm, pcKm, dt) {
      const want = id && figures[id] ? id : null;
      const u = material.uniforms;
      if (want && want !== shown && u.uOpacity.value < 0.02) {
        shown = want;
        lines.geometry = geometryFor(want);
      }
      const target = want && want === shown ? 0.85 : 0;
      const rate = target > u.uOpacity.value ? 5 : 2.5; // in quickly, out gently
      u.uOpacity.value += (target - u.uOpacity.value) * Math.min(1, dt * rate);
      lines.visible = shown !== null && u.uOpacity.value > 0.005;
      if (lines.visible) setStarCamera(u, camKm, pcKm);
    },
  };
}
