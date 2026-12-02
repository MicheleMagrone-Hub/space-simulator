// Motes of light that rush past the ship while the drive is running. The real
// stars are far too distant to move during a trip, so these supply the sense
// of speed: near ones whip by, far ones drift, and they stretch with velocity.
import * as THREE from 'three';

const COUNT = 520;

const vert = /* glsl */ `
attribute vec2 corner; // x: 0 = head, 1 = tail; y: -1 / +1 = side of the streak
attribute float seed;
uniform float uOffset;
uniform float uLength;
uniform float uWidth;
varying float vFade;
varying float vSeed;
void main() {
  // The whole field slides towards the camera and wraps round.
  float z01 = fract(position.z + uOffset * (0.6 + 0.8 * seed));
  float zHead = mix(-150.0, 8.0, z01);
  vec2 xy = position.xy * 36.0;
  float rad = length(xy);
  if (rad < 2.0) xy *= 2.0 / max(rad, 1e-3); // keep a clear lane straight ahead
  float z = zHead - corner.x * uLength * (0.5 + seed);
  vec2 side = normalize(vec2(-xy.y, xy.x));
  float depth = max(0.5, -z);
  vec3 p = vec3(xy + side * corner.y * uWidth * depth, z);
  // View space directly: the field is glued to the ship's nose.
  gl_Position = projectionMatrix * vec4(p, 1.0);
  vFade = smoothstep(0.0, 0.2, z01) * (1.0 - smoothstep(0.93, 1.0, z01)) * (1.0 - 0.9 * corner.x);
  vSeed = seed;
}`;

const frag = /* glsl */ `
uniform float uOpacity;
varying float vFade;
varying float vSeed;
void main() {
  vec3 cool = vec3(0.55, 0.8, 1.0);
  vec3 warm = vec3(1.0, 0.85, 0.7);
  vec3 col = mix(cool, warm, step(0.82, vSeed)) * (0.1 + 0.32 * vSeed);
  gl_FragColor = vec4(col * vFade * uOpacity, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function createWarpDust(scene) {
  const positions = new Float32Array(COUNT * 4 * 3);
  const corners = new Float32Array(COUNT * 4 * 2);
  const seeds = new Float32Array(COUNT * 4);
  const indices = new Uint16Array(COUNT * 6);
  const quad = [[0, -1], [0, 1], [1, -1], [1, 1]];
  for (let i = 0; i < COUNT; i++) {
    const x = Math.random() * 2 - 1;
    const y = Math.random() * 2 - 1;
    const z = Math.random();
    const seed = Math.random();
    for (let k = 0; k < 4; k++) {
      const v = i * 4 + k;
      positions.set([x, y, z], v * 3);
      corners.set(quad[k], v * 2);
      seeds[v] = seed;
    }
    indices.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('corner', new THREE.BufferAttribute(corners, 2));
  geo.setAttribute('seed', new THREE.BufferAttribute(seeds, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));

  const mat = new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: {
      uOffset: { value: 0 },
      uLength: { value: 1 },
      uWidth: { value: 0.0009 },
      uOpacity: { value: 0 },
    },
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 60;
  mesh.visible = false;
  scene.add(mesh);

  /** @param intensity 0..1 how hard the drive is pushing */
  function update(dt, intensity) {
    mesh.visible = intensity > 0.01;
    if (!mesh.visible) return;
    const u = mat.uniforms;
    u.uOffset.value = (u.uOffset.value + dt * (0.1 + 1.1 * intensity)) % 1000;
    u.uLength.value = 1.0 + 9 * intensity * intensity;
    u.uOpacity.value = Math.min(1, intensity * 1.6);
  }

  return { mesh, update };
}
