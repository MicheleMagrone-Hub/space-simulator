// Visuals for one body: surface, clouds, atmosphere rim, rings, and the
// point-of-light it turns into when it is too far to resolve as a disc.
import * as THREE from 'three';
import { textureUrl } from '../device.js';
import SHAPES from '../data/moon-shapes.json';
import { AU_KM, PC_KM } from '../constants.js';
import { magToSizePx, magToAlpha } from './magnitude.js';
import { createStarSurfaceMaterial, createCorona } from './star.js';

const sphereGeo = new THREE.SphereGeometry(1, 192, 96);

/**
 * A small moon's real shape. `shape` = { file, minKm, maxKm }: a greyscale map
 * (equirectangular, longitude 0 at the image centre, east to the right, north
 * at the top, like the surface textures) whose brightness is the distance of
 * the surface from the centre, from minKm (black) to maxKm (white).
 * Returns a sphere to start with; when the map has loaded its vertices are
 * moved in or out along their own direction. Vertex positions are in units of
 * maxKm, so the mesh is scaled by maxKm.
 */
function createShapedGeometry(shape) {
  const W = 192;
  const H = 96;
  const geo = new THREE.SphereGeometry(1, W, H);
  const start = (shape.minKm + shape.maxKm) / 2 / shape.maxKm;
  geo.scale(start, start, start);
  const img = new Image();
  img.onload = () => {
    const canvas = document.createElement('canvas');
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const px = ctx.getImageData(0, 0, img.width, img.height).data;
    const at = (x, y) => px[(Math.min(img.height - 1, Math.max(0, y)) * img.width + ((x % img.width) + img.width) % img.width) * 4] / 255;
    // Radius (in units of maxKm) at a direction, smoothly interpolated.
    const radiusAt = (u, v) => {
      const fx = u * img.width - 0.5;
      const fy = v * img.height - 0.5;
      const x0 = Math.floor(fx);
      const y0 = Math.floor(fy);
      const tx = fx - x0;
      const ty = fy - y0;
      const level = (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty;
      return (shape.minKm + level * (shape.maxKm - shape.minKm)) / shape.maxKm;
    };
    const pos = geo.attributes.position;
    const uv = geo.attributes.uv;
    const dir = new THREE.Vector3();
    for (let i = 0; i < pos.count; i++) {
      dir.fromBufferAttribute(pos, i).normalize();
      // The mesh's own texture coordinates say which point of the map this is
      // (v runs from the bottom, the map from the top).
      dir.multiplyScalar(radiusAt(uv.getX(i), 1 - uv.getY(i)));
      pos.setXYZ(i, dir.x, dir.y, dir.z);
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    // The sphere's first and last columns are the same meridian, and each pole
    // is a whole row of coincident points: give them one shared normal each,
    // or the lighting shows a seam there.
    const nrm = geo.attributes.normal;
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    for (let row = 0; row <= H; row++) {
      const first = row * (W + 1);
      const last = first + W;
      a.fromBufferAttribute(nrm, first).add(b.fromBufferAttribute(nrm, last)).normalize();
      nrm.setXYZ(first, a.x, a.y, a.z);
      nrm.setXYZ(last, a.x, a.y, a.z);
    }
    for (const row of [0, H]) {
      a.set(0, 0, 0);
      for (let col = 0; col <= W; col++) a.add(b.fromBufferAttribute(nrm, row * (W + 1) + col));
      a.normalize();
      for (let col = 0; col <= W; col++) nrm.setXYZ(row * (W + 1) + col, a.x, a.y, a.z);
    }
    nrm.needsUpdate = true;
    geo.computeBoundingSphere();
  };
  img.src = `${import.meta.env.BASE_URL}${shape.file}`;
  return geo;
}
const loader = new THREE.TextureLoader();

const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
white.needsUpdate = true;
const clear = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
clear.needsUpdate = true;

function loadTextureUrl(url, onLoad, onError) {
  loader.load(url, (tex) => {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.wrapS = THREE.RepeatWrapping;
    onLoad(tex);
  }, undefined, onError);
}

function loadTexture(name, onLoad) {
  loadTextureUrl(textureUrl(name), onLoad); // the reduced copy of an 8k map on a phone
}

const LIVE_CLOUD_PERIOD_MS = 3 * 3600 * 1000;

// Default colour vividness of planet surfaces (1 = as in the source maps).
const PLANET_SATURATION = 1.2;

let glowTexture = null;
export function getGlowTexture() {
  if (glowTexture) return glowTexture;
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0.0, 'rgba(255,255,255,1)');
  g.addColorStop(0.08, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.2, 'rgba(255,255,255,0.32)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.08)');
  g.addColorStop(1.0, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  glowTexture = new THREE.CanvasTexture(c);
  glowTexture.colorSpace = THREE.SRGBColorSpace;
  return glowTexture;
}

let haloTexture = null;
/** Ring of soft light for the glow around a sunlit planet (the middle sits behind the planet). */
function getHaloTexture() {
  if (haloTexture) return haloTexture;
  const size = 256;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0.0, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.44, 'rgba(255,255,255,0.55)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.3)');
  g.addColorStop(0.65, 'rgba(255,255,255,0.1)');
  g.addColorStop(1.0, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  haloTexture = new THREE.CanvasTexture(c);
  haloTexture.colorSpace = THREE.SRGBColorSpace;
  return haloTexture;
}
const HALO_BODIES = new Set([
  'mercury', 'venus', 'earth', 'mars', 'jupiter', 'saturn', 'uranus', 'neptune', 'pluto',
  'moon', 'io', 'europa', 'ganymede', 'callisto', 'titan', 'triton',
]);
const HALO_RADII = 2.2; // half-size of the halo sprite, in body radii

// ---------------------------------------------------------------- shaders

const commonVert = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform vec3 uNormalScale;
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vPosW;
varying vec3 vLocal;
void main() {
  vUv = uv;
  vLocal = position;
  vNormalW = normalize(mat3(modelMatrix) * (normal * uNormalScale));
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vPosW = wp.xyz; // camera sits at the origin, so this is camera-relative
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}`;

const surfaceFrag = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uMap;
uniform sampler2D uNightMap;
uniform sampler2D uSpecMap;
uniform sampler2D uRingMap;
uniform float uUseMap;
uniform float uUseNight;
uniform float uUseSpec;
uniform float uUseRing;
uniform vec3 uColor;
uniform vec3 uTint;
uniform float uSaturation;
uniform vec3 uSunDir;
uniform vec3 uSunDirLocal;
uniform vec3 uRadii;
uniform vec3 uAtmoColor;
uniform float uAtmoStrength;
uniform float uSoft;
uniform float uRingInner;
uniform float uRingOuter;
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vPosW;
varying vec3 vLocal;
void main() {
  #include <logdepthbuf_fragment>
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(-vPosW);
  vec3 L = uSunDir;
  float ndl = dot(N, L);

  vec3 albedo = mix(uColor, texture2D(uMap, vUv).rgb * uTint, uUseMap);
  // Colour vividness: 1 = exactly as in the source map.
  float grey = dot(albedo, vec3(0.2126, 0.7152, 0.0722));
  albedo = max(mix(vec3(grey), albedo, uSaturation), 0.0);
  float diff = clamp((ndl + uSoft) / (1.0 + uSoft), 0.0, 1.0);

  // Shadow cast by the rings onto the planet.
  float shadow = 1.0;
  if (uUseRing > 0.5) {
    vec3 P = vLocal * uRadii;
    float ly = uSunDirLocal.y;
    if (abs(ly) > 1e-4) {
      float t = -P.y / ly;
      if (t > 0.0) {
        float r = length(P.xz + uSunDirLocal.xz * t);
        float u = (r - uRingInner) / (uRingOuter - uRingInner);
        if (u > 0.0 && u < 1.0) {
          shadow = 1.0 - 0.85 * textureLod(uRingMap, vec2(u, 0.5), 0.0).a;
        }
      }
    }
  }

  vec3 col = albedo * diff * shadow;

  // Sun glint on water.
  float specMask = texture2D(uSpecMap, vUv).r * uUseSpec;
  vec3 H = normalize(L + V);
  float sp = pow(max(dot(N, H), 0.0), 400.0) * specMask * step(0.0, ndl);
  col += vec3(1.0, 0.95, 0.85) * sp * 0.4;

  // Atmospheric haze towards the limb.
  float fres = pow(1.0 - max(dot(N, V), 0.0), 3.0);
  float lit = smoothstep(-0.15, 0.35, ndl);
  col = mix(col, uAtmoColor * lit, fres * uAtmoStrength * 0.6);
  col += uAtmoColor * fres * lit * uAtmoStrength * 0.3;

  // City lights on the night side.
  float night = 1.0 - smoothstep(-0.12, 0.08, ndl);
  col += texture2D(uNightMap, vUv).rgb * night * 1.3 * uUseNight;

  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const cloudFrag = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uMap;
uniform float uUseMap;
uniform float uLive;
uniform float uCloudTime; // hours of "weather" elapsed (see the update code)
uniform vec3 uSunDir;
varying vec2 vUv;
varying vec3 vNormalW;

float hash3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float noise3(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash3(i), hash3(i + vec3(1, 0, 0)), f.x), mix(hash3(i + vec3(0, 1, 0)), hash3(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash3(i + vec3(0, 0, 1)), hash3(i + vec3(1, 0, 1)), f.x), mix(hash3(i + vec3(0, 1, 1)), hash3(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}

// The cloud cover at one moment of an endless, made-up weather. The cloud map
// is a real picture of Earth's clouds, but what it does here is invented:
//  * it is carried along by winds that depend on latitude (east-to-west trade
//    winds near the equator, west-to-east winds at mid-latitudes). Sliding a
//    picture at different speeds would shear it apart in time, so two copies
//    are slid, each for one cycle, out of step, and cross-faded: each is
//    restarted while it is the invisible one.
//  * two different cloud patterns (the map, and the map with north and south
//    swapped and turned a third of the way round) are mixed by slowly
//    changing noise, so whole weather systems form in one place and dissolve
//    in another.
float cover(vec2 uv, vec2 slide, float phase) {
  // (The picture is read from where the wind came from, so it is the clouds
  // that move with the wind, not the map lookup.)
  float a = texture2D(uMap, uv - slide * (phase - 0.5)).r;
  float b = texture2D(uMap, vec2(uv.x + 0.37, 1.0 - uv.y) - slide * (phase - 0.5)).r;
  float lon = uv.x * 6.2831853;
  float lat = (uv.y - 0.5) * 3.14159265;
  vec3 p = vec3(cos(lat) * cos(lon), sin(lat), cos(lat) * sin(lon));
  float which = smoothstep(0.38, 0.62, noise3(p * 2.3 + vec3(0.0, uCloudTime * 0.045, 0.0)));
  float breathe = 0.82 + 0.36 * noise3(p * 7.0 + vec3(uCloudTime * 0.11, 0.0, 3.0));
  return clamp(mix(a, b, which) * breathe, 0.0, 1.0);
}

void main() {
  #include <logdepthbuf_fragment>
  float lat = (vUv.y - 0.5) * 3.14159265;
  // Wind along the parallels, in map widths per hour (0.0025 is about 100 km/h).
  float wind = -cos(lat * 3.0) * cos(lat) * 0.0025;
  const float CYCLE = 30.0; // hours each copy slides before it is restarted
  vec2 slide = vec2(wind * CYCLE / max(cos(lat), 0.3), 0.0);
  float phase = fract(uCloudTime / CYCLE);
  float still = texture2D(uMap, vUv).r;
  float moving = mix(cover(vUv, slide, phase), cover(vUv, slide, fract(phase + 0.5)), abs(1.0 - 2.0 * phase));
  float raw = mix(moving, still, uLive);
  // The live map is an infrared picture: anything cold looks pale, not only
  // cloud. Only the brighter (colder, higher) part is treated as cloud, with
  // a steep curve, so thick cloud is solid and cool clear ground mostly drops out.
  float c = mix(raw, smoothstep(0.62, 0.97, raw), uLive) * uUseMap;
  float ndl = dot(normalize(vNormalW), uSunDir);
  float diff = clamp((ndl + 0.1) / 1.1, 0.0, 1.0);
  vec3 tint = mix(vec3(1.0, 0.62, 0.42), vec3(1.0), smoothstep(0.0, 0.3, ndl));
  gl_FragColor = vec4(tint * diff, c * 0.95);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const atmoFrag = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uSunDir;
uniform vec3 uAtmoColor;
uniform float uAtmoStrength;
uniform float uLimbCos;
varying vec3 vNormalW;
varying vec3 vPosW;
void main() {
  #include <logdepthbuf_fragment>
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(-vPosW);
  // Back faces of a slightly larger shell: 0 at the outer edge, 1 at the planet's limb.
  float x = clamp(-dot(N, V) / uLimbCos, 0.0, 1.0);
  float glow = pow(x, 2.5);
  float lit = smoothstep(-0.25, 0.3, dot(N, uSunDir));
  gl_FragColor = vec4(uAtmoColor * glow * lit * uAtmoStrength, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const ringVert = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec2 vUv;
varying vec3 vLocal;
void main() {
  vUv = uv;
  vLocal = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;

const ringFrag = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uMap;
uniform float uUseMap;
uniform vec3 uSunDirLocal;
uniform float uRe;
uniform float uOblate;
uniform float uSameSide;
varying vec2 vUv;
varying vec3 vLocal;
void main() {
  #include <logdepthbuf_fragment>
  vec4 t = texture2D(uMap, vec2(vUv.x, 0.5));
  // Shadow of the (oblate) planet on the rings: ray from the ring towards the Sun.
  vec3 P = vec3(vLocal.x, vLocal.y * uOblate, vLocal.z);
  vec3 Ld = vec3(uSunDirLocal.x, uSunDirLocal.y * uOblate, uSunDirLocal.z);
  float a = dot(Ld, Ld);
  float b = dot(P, Ld);
  float c = dot(P, P) - uRe * uRe;
  float disc = b * b - a * c;
  float sh = 1.0;
  if (b < 0.0) sh = 1.0 - smoothstep(0.0, 0.02, disc / (uRe * uRe * a));
  float side = mix(0.4, 1.0, uSameSide);
  gl_FragColor = vec4(t.rgb * side * sh, t.a * uUseMap);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function makeRingGeometry(inner, outer, segments = 256) {
  const g = new THREE.RingGeometry(inner, outer, segments, 1);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const r = Math.hypot(pos.getX(i), pos.getY(i));
    uv.setXY(i, (r - inner) / (outer - inner), 0.5);
  }
  g.rotateX(-Math.PI / 2); // into the equatorial (local XZ) plane
  return g;
}

// ---------------------------------------------------------------- body

const SUN_ABS_MAG = 4.83;
const tmpV = new THREE.Vector3();
const tmpQ = new THREE.Quaternion();
const sunLocal = new THREE.Vector3();
const camLocal = new THREE.Vector3();

export function createBodyVisual(body, scene) {
  const isStar = body.kind === 'star';
  const re = body.radius;
  const rp = body.radius * (1 - (body.flattening ?? 0));
  // Semi-axes in the body frame: X = towards longitude 0, Y = north pole, Z = sideways.
  // Small irregular moons give all three; everything else is an oblate spheroid.
  // A few small moons have a measured shape of their own instead (see
  // createShapedGeometry): their mesh is in units of the shape's largest radius.
  const shape = SHAPES[body.id] ?? null;
  const [rx, ry, rz] = shape ? [shape.maxKm, shape.maxKm, shape.maxKm] : body.radii ?? [re, rp, re];
  const group = new THREE.Group();
  scene.add(group);

  const shared = {
    uSunDir: { value: new THREE.Vector3(1, 0, 0) },
    uSunDirLocal: { value: new THREE.Vector3(1, 0, 0) },
  };
  const atmo = body.atmo ?? { color: [0, 0, 0], strength: 0, height: 0 };
  const atmoColor = new THREE.Color(...atmo.color);
  const normalScale = new THREE.Vector3(1, (rx / ry) ** 2, (rx / rz) ** 2);

  let surfaceMat;
  if (isStar) {
    // Stars are fully procedural and animated (see star.js).
    surfaceMat = createStarSurfaceMaterial(body, commonVert, normalScale);
  } else {
    surfaceMat = new THREE.ShaderMaterial({
      vertexShader: commonVert,
      fragmentShader: surfaceFrag,
      uniforms: {
        ...shared,
        uMap: { value: white }, uUseMap: { value: 0 },
        uNightMap: { value: white }, uUseNight: { value: 0 },
        uSpecMap: { value: white }, uUseSpec: { value: 0 },
        uRingMap: { value: clear }, uUseRing: { value: 0 },
        uColor: { value: new THREE.Color(...body.color) },
        // Greyscale source maps get the body's natural hue from this tint.
        uTint: { value: new THREE.Color(...(body.tint ?? [1, 1, 1])) },
        uSaturation: { value: body.saturation ?? PLANET_SATURATION },
        uRadii: { value: new THREE.Vector3(rx, ry, rz) },
        uNormalScale: { value: normalScale },
        uAtmoColor: { value: atmoColor },
        uAtmoStrength: { value: atmo.strength },
        uSoft: { value: body.soft ?? 0 },
        uRingInner: { value: body.ring?.inner ?? 1 },
        uRingOuter: { value: body.ring?.outer ?? 2 },
      },
    });
    const u = surfaceMat.uniforms;
    if (body.tex) loadTexture(body.tex, (t) => { u.uMap.value = t; u.uUseMap.value = 1; });
    if (body.night) loadTexture(body.night, (t) => { u.uNightMap.value = t; u.uUseNight.value = 1; });
    if (body.spec) loadTexture(body.spec, (t) => { u.uSpecMap.value = t; u.uUseSpec.value = 1; });
  }
  const surface = new THREE.Mesh(shape ? createShapedGeometry(shape) : sphereGeo, surfaceMat);
  surface.scale.set(rx, ry, rz);
  group.add(surface);

  let cloudMat = null;
  let clouds = null;
  if (body.clouds) {
    cloudMat = new THREE.ShaderMaterial({
      vertexShader: commonVert,
      fragmentShader: cloudFrag,
      uniforms: {
        ...shared,
        uMap: { value: white }, uUseMap: { value: 0 },
        uLive: { value: 0 },
        uCloudTime: { value: 0 },
        uNormalScale: { value: normalScale },
      },
      transparent: true,
      depthWrite: false,
    });
    loadTexture(body.clouds, (t) => {
      // The stock picture must never replace real cloud cover that got there first.
      if (liveClouds) { t.dispose(); return; }
      cloudMat.uniforms.uMap.value = t;
      cloudMat.uniforms.uUseMap.value = 1;
    });
    clouds = new THREE.Mesh(sphereGeo, cloudMat);
    clouds.scale.set(re * 1.006, rp * 1.006, re * 1.006);
    clouds.renderOrder = 1;
    group.add(clouds);
  }

  // Real, current cloud cover. If the server cannot be reached the static
  // texture simply stays in place.
  let liveClouds = null; // { texture, stamp }
  let cloudEpochDays = 0; // cloud drift is measured from here
  const cloudClock = { hours: Math.random() * 3000, lastReal: 0, lastSim: 0 };
  if (clouds && body.cloudsLive) {
    const loadLive = () => {
      const stamp = Math.floor(Date.now() / LIVE_CLOUD_PERIOD_MS);
      if (liveClouds?.stamp === stamp) return;
      loadTextureUrl(`${body.cloudsLive}?t=${stamp}`, (t) => {
        liveClouds?.texture.dispose();
        // Keep the map's own grey levels (no colour-space conversion): the
        // shader's curve is tuned to them.
        t.colorSpace = THREE.NoColorSpace;
        liveClouds = { texture: t, stamp };
        cloudEpochDays = Date.now() / 86400000;
        cloudMat.uniforms.uMap.value = t;
        cloudMat.uniforms.uLive.value = 1;
        cloudMat.uniforms.uUseMap.value = 1;
        window.dispatchEvent(new CustomEvent('sim:liveclouds', { detail: { ok: true } }));
      }, () => {
        console.warn('Live clouds unavailable, keeping the static cloud texture.');
        window.dispatchEvent(new CustomEvent('sim:liveclouds', { detail: { ok: false } }));
      });
    };
    loadLive();
    setInterval(loadLive, 20 * 60 * 1000);
  }

  if (body.atmo) {
    const k = 1 + atmo.height;
    const atmoMat = new THREE.ShaderMaterial({
      vertexShader: commonVert,
      fragmentShader: atmoFrag,
      uniforms: {
        ...shared,
        uNormalScale: { value: normalScale },
        uAtmoColor: { value: atmoColor },
        uAtmoStrength: { value: atmo.strength * 1.6 },
        uLimbCos: { value: Math.sqrt(1 - 1 / (k * k)) },
      },
      side: THREE.BackSide,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    });
    const shell = new THREE.Mesh(sphereGeo, atmoMat);
    shell.scale.set(re * k, rp * k, re * k);
    shell.renderOrder = 2;
    group.add(shell);
  }

  let ringMat = null;
  if (body.ring) {
    ringMat = new THREE.ShaderMaterial({
      vertexShader: ringVert,
      fragmentShader: ringFrag,
      uniforms: {
        ...shared,
        uMap: { value: clear }, uUseMap: { value: 0 },
        uRe: { value: re },
        uOblate: { value: re / rp },
        uSameSide: { value: 1 },
      },
      side: THREE.DoubleSide,
      transparent: true,
      depthWrite: false,
    });
    const setRing = (t) => {
      t.wrapS = THREE.ClampToEdgeWrapping;
      ringMat.uniforms.uMap.value = t;
      ringMat.uniforms.uUseMap.value = 1;
      surfaceMat.uniforms.uRingMap.value = t;
      surfaceMat.uniforms.uUseRing.value = 1;
    };
    loadTexture(body.ring.tex, setRing);
    body.ring._set = setRing;
    const ring = new THREE.Mesh(makeRingGeometry(body.ring.inner, body.ring.outer), ringMat);
    ring.renderOrder = 3;
    group.add(ring);
  }

  // Point of light shown while the disc is smaller than a couple of pixels.
  const dot = new THREE.Sprite(new THREE.SpriteMaterial({
    map: getGlowTexture(),
    color: new THREE.Color(...body.color),
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthWrite: false,
  }));
  dot.renderOrder = 5;
  scene.add(dot);

  // Glow of reflected sunlight, only around the planets and the largest moons:
  // around a small airless rock it reads as a fog that is not there.
  let halo = null;
  if (!isStar && HALO_BODIES.has(body.id)) {
    halo = new THREE.Sprite(new THREE.SpriteMaterial({
      map: getHaloTexture(),
      color: new THREE.Color(...body.color).lerp(new THREE.Color(1, 1, 1), 0.35),
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
      opacity: 0,
    }));
    halo.renderOrder = 2.5;
    halo.visible = false;
    scene.add(halo);
  }

  let corona = null;
  if (isStar) {
    corona = createCorona(body);
    scene.add(corona);
  }

  // Swap in the high-resolution maps the first time the ship gets close.
  let hiRequested = false;
  function requestHiRes() {
    hiRequested = true;
    const u = surfaceMat.uniforms;
    if (body.texHi) loadTexture(body.texHi, (t) => { u.uMap.value = t; });
    if (body.nightHi) loadTexture(body.nightHi, (t) => { u.uNightMap.value = t; });
    if (body.cloudsHi && !liveClouds) {
      loadTexture(body.cloudsHi, (t) => { if (!liveClouds) cloudMat.uniforms.uMap.value = t; });
    }
    if (body.ring?.texHi) loadTexture(body.ring.texHi, body.ring._set);
  }

  /**
   * @param rel      body centre relative to the camera (km, doubles)
   * @param sunDir   unit vector from the body towards the Sun (scene frame)
   * @param compress scale applied to very distant bodies so they fit the depth range
   * @param pxToRad  angle of one CSS pixel
   * @param simDays  simulation time in days (cloud drift)
   * @param timeSec  real seconds since page load (star animation)
   */
  function update(rel, sunDir, compress, pxToRad, simDays, timeSec) {
    const dist = rel.length();
    group.position.copy(rel).multiplyScalar(compress);
    group.scale.setScalar(compress);
    group.quaternion.copy(body.quat);

    shared.uSunDir.value.copy(sunDir);
    tmpQ.copy(body.quat).invert();
    sunLocal.copy(sunDir).applyQuaternion(tmpQ);
    shared.uSunDirLocal.value.copy(sunLocal);

    if (ringMat) {
      camLocal.copy(rel).negate().applyQuaternion(tmpQ);
      ringMat.uniforms.uSameSide.value = camLocal.y * sunLocal.y >= 0 ? 1 : 0;
    }
    if (clouds) {
      // The weather has its own clock. It follows simulated time, but within
      // limits: never slower than 20 minutes of weather per real second (so
      // the clouds are always seen to move and change) and never faster than
      // an hour per second (so they do not boil when time is sped up). It
      // stops when time is paused.
      const stepReal = Math.min(0.25, Math.max(0, timeSec - cloudClock.lastReal));
      const stepSimHours = (simDays - cloudClock.lastSim) * 24;
      cloudClock.lastReal = timeSec;
      cloudClock.lastSim = simDays;
      if (stepSimHours !== 0 && stepReal > 0) {
        const pace = THREE.MathUtils.clamp(Math.abs(stepSimHours) / stepReal, 1 / 3, 1);
        // No wrap-around: a wrap would make the whole layer jump. A number that
        // only grows by an hour a second stays exact for longer than any session.
        cloudClock.hours += Math.sign(stepSimHours) * pace * stepReal;
      }
      cloudMat.uniforms.uCloudTime.value = cloudClock.hours;
      // The whole layer also drifts slowly round the planet.
      clouds.rotation.y = cloudClock.hours * 0.012 + (simDays - cloudEpochDays) * 0.35 * cloudMat.uniforms.uLive.value;
    }

    if (!hiRequested && !isStar && dist < body.radius * 40) requestHiRes();

    // --- far-away point of light ---
    const discPx = body.radius / dist / pxToRad;
    let mag;
    if (isStar) {
      mag = (body.absMag ?? SUN_ABS_MAG) + 5 * Math.log10(Math.max(dist / PC_KM, 1e-12)) - 5;
    } else {
      const dSunAu = Math.max(body.pos.length() / AU_KM, 1e-6);
      const flux = (body.albedo * (body.radius / dist) ** 2) / (dSunAu * dSunAu);
      mag = -26.74 - 2.5 * Math.log10(Math.max(flux, 1e-300));
    }
    const fade = 1 - THREE.MathUtils.smoothstep(discPx, 1.0, 3.0);
    const alpha = magToAlpha(mag) * fade;
    // Catalogue stars are already drawn as points by the star field.
    dot.visible = alpha > 0.003 && !body.catalogStar;
    if (dot.visible) {
      dot.position.copy(group.position);
      const d = dist * compress;
      dot.scale.setScalar(d * pxToRad * magToSizePx(mag) * 1.9);
      dot.material.opacity = alpha;
    }
    if (halo) {
      // Brighter the more of the sunlit side faces us and the more reflective the body is.
      const lit = 0.5 * (1 - tmpV.copy(rel).normalize().dot(sunDir));
      const bright = THREE.MathUtils.clamp(0.25 + body.albedo * 1.2, 0, 1) * lit;
      halo.visible = discPx > 3 && bright > 0.02;
      if (halo.visible) {
        // The halo is a flat picture facing the screen. Left at the planet's
        // centre it would cut through the globe whenever the planet is off to
        // one side of a close view, and wash over a band of surface near the
        // limb (the night-side city lights then looked as if they floated on a
        // separate layer). So it sits one radius further back, behind the whole
        // globe, and is enlarged to look the same size from here.
        const back = dist > 1 ? body.radius / dist : 0;
        halo.position.copy(group.position).addScaledVector(sunDir, body.radius * 0.18 * compress)
          .addScaledVector(rel, back * compress);
        halo.scale.setScalar(body.radius * 2 * HALO_RADII * compress * (1 + back));
        halo.material.opacity = 0.3 * bright;
      }
    }
    if (isStar) {
      surfaceMat.uniforms.uTime.value = timeSec;
      corona.visible = discPx > 0.4; // further away it is just a point of light
      if (corona.visible) {
        corona.userData.update(group.position, body.radius * compress, dist * compress, timeSec);
      }
    }
    return { dist, discPx };
  }

  function dispose() {
    scene.remove(group, dot);
    if (halo) { scene.remove(halo); halo.material.dispose(); }
    if (corona) { scene.remove(corona); corona.material.dispose(); }
    dot.material.dispose();
    group.traverse((o) => o.material?.dispose());
  }

  return { group, update, dispose };
}
