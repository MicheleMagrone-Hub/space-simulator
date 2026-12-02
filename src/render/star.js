// A living star: the surface is generated on the fly (churning convection
// cells, flickering granules, brighter active regions, a darker redder limb)
// and a corona with rising flames and prominences surrounds the disc.
// Nothing here is a photograph, so it works for any star in any colour.
import * as THREE from 'three';

const NOISE = /* glsl */ `
float hash3(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float vnoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x),
        mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
    mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x),
        mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y),
    f.z);
}
float fbm3(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
  return s / 0.875;
}
float fbm5(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + vec3(1.7, 9.2, 3.1); a *= 0.5; }
  return s / 0.96875;
}`;

const surfaceFrag = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uTime;
uniform vec3 uCool;
uniform vec3 uMid;
uniform vec3 uHot;
uniform vec3 uSpark;
uniform vec3 uLimbColor;
varying vec3 vNormalW;
varying vec3 vPosW;
varying vec3 vLocal;
${NOISE}
void main() {
  #include <logdepthbuf_fragment>
  vec3 p = normalize(vLocal);
  float t = uTime;

  // Slow swirling flow that drags everything else along with it.
  vec3 q = p * 2.6;
  vec3 warp = vec3(
    fbm3(q + vec3(0.0, 0.0, t * 0.045)),
    fbm3(q + vec3(5.2, 1.3, -t * 0.038)),
    fbm3(q + vec3(-3.1, 7.7, t * 0.03))) - 0.5;

  // Big convection cells, churning slowly; fine granules, flickering faster.
  float cells = fbm5(p * 4.5 + warp * 2.2 + vec3(t * 0.018));
  float gran = fbm5(p * 19.0 + warp * 3.5 + vec3(0.0, t * 0.11, t * 0.2));
  // Thin darker lanes between small granules: the "flaky" texture of a star's surface.
  float lanes = smoothstep(0.0, 0.13, abs(fbm5(p * 46.0 + warp * 5.0 + vec3(t * 0.3, 0.0, t * 0.17)) - 0.5));
  float heat = smoothstep(0.28, 0.74, 0.55 * cells + 0.45 * gran) * (0.62 + 0.38 * lanes);

  // A few large, brighter active regions drifting across the surface.
  float hotspot = smoothstep(0.55, 0.85, fbm3(p * 1.7 + warp * 0.8 - vec3(t * 0.01)));

  vec3 col = mix(uCool, uMid, smoothstep(0.0, 0.5, heat));
  col = mix(col, uHot, smoothstep(0.4, 1.0, heat));
  col += uHot * hotspot * 0.5;
  // Scattered white-hot specks that flare up and die down.
  float specks = smoothstep(0.74, 0.86, fbm5(p * 9.0 + warp * 1.5 + vec3(t * 0.05, -t * 0.03, 0.0)));
  col += uSpark * specks * smoothstep(0.35, 0.9, heat);

  // The edge of the disc is seen through more gas: dimmer and redder.
  float mu = max(dot(normalize(vNormalW), normalize(-vPosW)), 0.0);
  col = mix(uLimbColor * (0.7 + 0.6 * gran), col, smoothstep(0.0, 0.5, mu));

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const coronaVert = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float uSize;   // half-size of the quad, scene units
uniform float uRadii;  // the same half-size measured in star radii
varying vec2 vP;       // position on the quad, in star radii
void main() {
  vP = position.xy * uRadii;
  // The quad is centred on the star and squarely faces the ship (not just the
  // screen), so the star's outline is a true circle on it even when the star
  // is off to one side or you are skimming close to the surface.
  vec3 c = (modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
  vec3 z = normalize(-c);
  vec3 up = abs(z.y) > 0.999 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  vec3 x = normalize(cross(up, z));
  vec3 y = cross(z, x);
  vec4 mv = vec4(c + (x * position.x + y * position.y) * uSize, 1.0);
  gl_Position = projectionMatrix * mv;
  #include <logdepthbuf_vertex>
}`;

const coronaFrag = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uTime;
uniform float uLimb;   // radius at which the disc's edge appears, in star radii
uniform vec3 uGlow;
uniform vec3 uFlame;
uniform float uRadii;
varying vec2 vP;
${NOISE}
void main() {
  #include <logdepthbuf_fragment>
  float r = length(vP) / uLimb;
  if (r < 0.9) discard; // hidden behind the star itself
  float h = max(r - 1.0, 0.0); // height above the visible edge, in radii
  vec2 d = vP / max(length(vP), 1e-4);
  float t = uTime;

  // Soft halo with slowly shifting streamers.
  float halo = exp(-h * 1.5) * 0.15 + exp(-h * 5.0) * 0.24 + exp(-h * 16.0) * 0.45;
  float rays = fbm3(vec3(d * 2.8, t * 0.03 + h * 0.5));
  halo *= 0.85 + 0.3 * rays;

  // Low flames hugging the edge. They flicker and change shape in place, and
  // the pattern drifts slowly INWARDS: plasma rises a little and rains back,
  // held down by gravity, rather than streaming away.
  // The fringe is a ragged edge whose HEIGHT varies round the limb (broad
  // swells plus fine spikes), so it stays a continuous flame line at any zoom.
  vec3 morph = vec3(sin(t * 0.07), cos(t * 0.05), 0.0) * 0.7;
  float swell = fbm5(vec3(d * 7.0, t * 0.04) + morph);
  float spikes = fbm5(vec3(d * 46.0, t * 0.16));
  float top = 0.005 + 0.03 * swell * swell + 0.014 * spikes; // flame height, in radii
  float fringe = 1.0 - smoothstep(0.0, top, h);
  float grain = 0.55 + 0.9 * fbm5(vec3(d * 60.0, h * 90.0 + t * 0.25));
  float flames = fringe * fringe * grain;

  // A handful of taller prominences that grow and fade over minutes.
  float site = fbm3(vec3(d * 2.3 + 11.0, t * 0.03));
  float reach = 0.08 * smoothstep(0.66, 0.82, site) * (0.6 + 0.8 * fbm3(vec3(d * 20.0, t * 0.1)));
  float strands = 0.5 + 0.8 * fbm5(vec3(d * 30.0, h * 40.0 + t * 0.1) + morph);
  float prominences = reach > 1e-4 ? (1.0 - smoothstep(0.0, reach, h)) * strands : 0.0;

  vec3 col = uGlow * halo + uFlame * (flames * 1.1 + prominences * 0.9);
  col *= 1.0 - smoothstep(0.7, 1.0, length(vP) / uRadii); // fade out before the quad ends
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/** Colour set for a star, derived from its base colour. */
function palette(body) {
  const c = new THREE.Color(...(body.surfaceColor ?? body.color));
  const gain = body.gain ?? 1;
  const warm = c.r >= c.b; // sun-like and cooler vs. blue-white stars
  const white = new THREE.Color(1, 1, 1);
  return {
    cool: warm ? new THREE.Color(c.r * 0.8, c.g * 0.38, c.b * 0.14) : c.clone().multiplyScalar(0.42),
    mid: c.clone().multiplyScalar(1.05 * gain),
    hot: c.clone().lerp(white, 0.25).multiplyScalar(1.5 * gain),
    spark: c.clone().lerp(white, 0.8).multiplyScalar(2.6 * gain),
    limb: warm ? new THREE.Color(c.r * 1.0, c.g * 0.55, c.b * 0.2) : c.clone().multiplyScalar(0.6),
    glow: warm ? new THREE.Color(c.r * 0.95, c.g * 0.45, c.b * 0.14) : c.clone().multiplyScalar(0.65),
    flame: warm ? new THREE.Color(c.r * 1.8, c.g * 0.75, c.b * 0.22) : c.clone().lerp(white, 0.3).multiplyScalar(1.5),
  };
}

export function createStarSurfaceMaterial(body, vertexShader, normalScale) {
  const pal = palette(body);
  return new THREE.ShaderMaterial({
    vertexShader,
    fragmentShader: surfaceFrag,
    uniforms: {
      uTime: { value: 0 },
      uCool: { value: pal.cool },
      uMid: { value: pal.mid },
      uHot: { value: pal.hot },
      uSpark: { value: pal.spark },
      uLimbColor: { value: pal.limb },
      uNormalScale: { value: normalScale },
    },
  });
}

const CORONA_RADII = 4.5; // half-size of the corona quad, in star radii
const quad = new THREE.PlaneGeometry(2, 2);

export function createCorona(body) {
  const pal = palette(body);
  const mat = new THREE.ShaderMaterial({
    vertexShader: coronaVert,
    fragmentShader: coronaFrag,
    uniforms: {
      uTime: { value: 0 },
      uSize: { value: 1 },
      uRadii: { value: CORONA_RADII },
      uLimb: { value: 1 },
      uGlow: { value: pal.glow },
      uFlame: { value: pal.flame },
    },
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(quad, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 4;

  /**
   * @param centre   star centre in scene units (already compressed)
   * @param radius   star radius in scene units (already compressed)
   * @param distance camera-to-centre distance in the same units
   */
  mesh.userData.update = (centre, radius, distance, timeSec) => {
    mesh.position.copy(centre);
    const u = mat.uniforms;
    u.uTime.value = timeSec;
    // A sphere's outline looks bigger than its true radius when you are close:
    // seen from distance d it sits at R*d/sqrt(d^2 - R^2) on the plane through
    // the centre. The quad grows with it so the corona is never cut off.
    const ratio = Math.max(distance / radius, 1.02);
    const limb = ratio / Math.sqrt(ratio * ratio - 1);
    const radii = CORONA_RADII * Math.max(1, limb);
    u.uLimb.value = limb;
    u.uRadii.value = radii;
    u.uSize.value = radius * radii;
  };
  return mesh;
}
