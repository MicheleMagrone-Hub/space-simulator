// A nebula (or a galaxy) as a real 3D cloud you can fly round and through.
//
// What is real: its place in the galaxy, its size, and its picture as seen
// from the Sun (a photograph, when one is supplied). What is invented: the
// depth. Nobody knows a nebula's true shape along the line of sight, so the
// photo is given thickness: each point of the image becomes a sheet of gas
// whose depth and density are modulated by 3D noise. Seen from the Sun the
// sheets add back up to the photograph; from anywhere else you get parallax,
// layers and gaps.
//
// A galaxy with a disc is the one case where the depth is known: its picture
// is laid flat on the disc's own plane, tilted in space as the real galaxy is.
//
// Rendering: the cloud lives in a unit sphere; each pixel marches a ray
// through it, adding up glow and (for dusty parts) dimming what is behind.
import * as THREE from 'three';
import { loadPhoto } from '../device.js';

const FAR_LIMIT = 2e10; // the whole sphere is scaled to fit inside this distance
export const texBase = (body) => `${import.meta.env.BASE_URL}textures/${body.textureDir ?? 'nebulae'}/`;

// ------------------------------------------------------------- shared noise

let noiseTexture = null;
function getNoiseTexture() {
  if (noiseTexture) return noiseTexture;
  const size = 32;
  const data = new Uint8Array(size * size * size);
  for (let i = 0; i < data.length; i++) data[i] = Math.floor(Math.random() * 256);
  noiseTexture = new THREE.Data3DTexture(data, size, size, size);
  noiseTexture.format = THREE.RedFormat;
  noiseTexture.type = THREE.UnsignedByteType;
  noiseTexture.minFilter = THREE.LinearFilter;
  noiseTexture.magFilter = THREE.LinearFilter;
  noiseTexture.wrapS = noiseTexture.wrapT = noiseTexture.wrapR = THREE.RepeatWrapping;
  noiseTexture.unpackAlignment = 1;
  noiseTexture.needsUpdate = true;
  return noiseTexture;
}

// One small image holding a thumbnail of every nebula (and another of every
// galaxy), shared by all of them.
const atlasTextures = {};
export function getAtlasTexture(body) {
  const base = texBase(body);
  if (!atlasTextures[base]) {
    const tex = new THREE.TextureLoader().load(base + 'atlas.jpg');
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.generateMipmaps = false;
    tex.minFilter = THREE.LinearFilter;
    atlasTextures[base] = tex;
  }
  return atlasTextures[base];
}

/** Stand-in picture for a nebula with no photograph: soft coloured clouds. */
function makePlaceholderPhoto(colors, seed = 1) {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  let s = seed * 9301 + 49297;
  const rnd = () => { s = (s * 9301 + 49297) % 233280; return s / 233280; };
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 70; i++) {
    const a = rnd() * Math.PI * 2;
    const r = Math.pow(rnd(), 0.8) * size * 0.3;
    const x = size / 2 + Math.cos(a) * r;
    const y = size / 2 + Math.sin(a) * r * 0.8;
    const rad = size * (0.04 + rnd() * 0.14);
    const col = colors[Math.floor(rnd() * colors.length)];
    const g = ctx.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},${0.1 + rnd() * 0.2})`);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// ------------------------------------------------------------------ shaders

const vert = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vLocal;
void main() {
  vLocal = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;

const frag = /* glsl */ `
precision highp sampler3D;
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uPhoto;
uniform sampler3D uNoise;
uniform vec3 uCamLocal;   // camera position, in nebula radii, nebula frame
uniform float uTime;
uniform float uGain;      // brightness
uniform float uDust;      // how much dark dust there is (0..1)
uniform float uDark;      // 1 for a dark nebula: the picture's dark parts ARE the cloud
uniform float uShell;     // 1 for bubbles (planetary nebulae, supernova remnants): gas on a hollow shell
uniform float uDisc;      // 1 for a galaxy's disc: the picture lies flat and thin in the local XY plane
uniform float uSeed;
uniform float uLod;       // which level of detail of the photo to read (0 = sharpest)
uniform vec4 uRect;       // part of the texture holding this nebula's picture (offset, size)
varying vec3 vLocal;

float hash12(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

// Fractal noise from the shared 3D texture: 0..1.
float fbm(vec3 p) {
  return texture(uNoise, p * 0.125).r * 0.5
       + texture(uNoise, p * 0.26).r * 0.26
       + texture(uNoise, p * 0.53).r * 0.14
       + texture(uNoise, p * 1.09).r * 0.1;
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 ro = uCamLocal;
  vec3 rd = normalize(vLocal - uCamLocal);
  // Where does this ray enter and leave the unit sphere?
  float b = dot(ro, rd);
  float c = dot(ro, ro) - 1.0;
  float disc = b * b - c;
  if (disc <= 0.0) discard;
  float sq = sqrt(disc);
  float t0 = max(-b - sq, 0.0);
  float t1 = -b + sq;
  if (t1 <= t0) discard;

  const int STEPS = 110;
  float dt = (t1 - t0) / float(STEPS);
  // A fine, evenly spread per-pixel offset: it hides the separate steps as a
  // faint film grain instead of visible bands or coarse speckle.
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  // The gas drifts, but only just: a nebula does not visibly churn.
  vec3 drift = vec3(uTime * 0.0005, uSeed, uTime * 0.00033);

  vec3 glow = vec3(0.0);
  float through = 1.0; // fraction of background light that still gets through
  for (int i = 0; i < STEPS; i++) {
    vec3 p = ro + rd * (t0 + (float(i) + jitter) * dt);
    // The photograph lies in the local XY plane; local Z is the invented depth.
    // The lookup drifts slightly sideways with depth, so features lean as they
    // recede instead of standing dead straight behind the picture.
    vec2 lean = vec2(texture(uNoise, p * 0.11 + drift + 3.1).r, texture(uNoise, p * 0.11 + drift + 7.7).r) - 0.5;
    vec2 uv = p.xy + lean * 0.1 * p.z;
    vec2 tuv = uRect.xy + clamp(uv * 0.5 + 0.5, 0.0, 1.0) * uRect.zw;
    // A heavily blurred reading of the same spot: broad colour without the
    // stars and fine detail. It shapes the cloud and lights the haze, so a
    // star in the photo stays a point instead of turning into a streak.
    vec3 soft = textureLod(uPhoto, tuv, uLod + 4.5).rgb;
    float luma = dot(soft, vec3(0.3, 0.5, 0.2));

    // Broad noise pushes each part of the picture nearer or farther, giving a
    // rumpled surface in depth. Bubbles sit on a hollow shell instead, with
    // the picture on its near and far sides.
    float sheetZ = (texture(uNoise, p * 0.07 + drift).r - 0.5) * mix(0.6, 0.04, uDisc);
    float bulge = sqrt(max(0.4 - dot(uv, uv), 0.0));
    float nearSide = p.z - (bulge + sheetZ * 0.3);
    float farSide = p.z - (-bulge + sheetZ * 0.3);
    // Signed depth of this sample from the surface that carries the picture.
    bool onNear = abs(nearSide) < abs(farSide);
    float offSurface = mix(p.z - sheetZ, onNear ? nearSide : farSide, uShell);
    float dz = abs(offSurface);
    // How much this spot belongs to a bubble's curved wall (0 on a flat sheet).
    float wall = uShell * smoothstep(0.0, 0.2, bulge);
    // Read the photograph where this ray actually pierces that surface, not
    // at the sample itself. Every sample of the glowing skin along one ray
    // then shows the same spot, so stars and fine detail stay sharp from any
    // distance instead of being drawn out into streaks.
    // The surface's slope is taken into account, which matters on the steep
    // sides of a bubble.
    vec3 slope = vec3(uv / max(bulge, 0.08) * (onNear ? 1.0 : -1.0) * wall, 1.0);
    float along = dot(rd, slope);
    along = abs(along) > 0.06 ? along : (along < 0.0 ? -0.06 : 0.06);
    vec3 pierce = p + rd * clamp(-offSurface / along, -0.25, 0.25);
    vec2 hit = pierce.xy + lean * 0.1 * pierce.z;
    vec3 col = textureLod(uPhoto, uRect.xy + clamp(hit * 0.5 + 0.5, 0.0, 1.0) * uRect.zw, uLod).rgb;
    // A bubble has the picture on both walls. Only the wall facing the viewer
    // shows it sharp; the one behind adds a soft, dimmer glow. Two sharp
    // copies at different depths never line up and just blur each other.
    float facing = smoothstep(-0.35, 0.35, ro.z);
    float front = onNear ? facing : 1.0 - facing;
    col = mix(col, soft, wall * (1.0 - front));
    float wallLight = mix(1.0, (0.3 + 0.7 * front) / 1.3, wall);
    // Most of the light comes from a thin skin: a thick slab seen in
    // perspective smears the photograph into radial streaks, a thin one keeps
    // it sharp from any direction. A fainter, thicker haze around it gives body.
    // A galaxy's disc is thin; its bright middle bulges a little.
    float thick = mix(0.12 + 0.4 * luma, 0.02 + 0.1 * luma, uDisc);
    float skin = (1.0 - smoothstep(0.02, 0.055, dz)) / 0.075;
    float haze = (1.0 - smoothstep(thick * 0.5, thick, dz)) / (thick * 1.5);
    float wisps = fbm(p * 5.0 + drift * 3.0);
    // The cloud thins out towards the edge of its sphere, raggedly: the noise
    // pulls the edge in by a different amount everywhere, so a picture that
    // fills its whole texture does not end in a neat circle either.
    float edge = 1.0 - smoothstep(0.66, 1.0, length(p) + wisps * 0.3);
    float clumps = smoothstep(0.3, 0.75, wisps);
    // A galaxy's disc is almost all photograph: a veil of blurred light over
    // it would fill in the dark dust lanes that give it its character.
    float veil = mix(0.2, 0.05, uDisc);
    float sharp = skin * (1.0 - veil) * edge * wallLight; // carries the photograph
    float diffuse = haze * veil * (0.5 + clumps) * edge;  // carries only its broad colour
    float gas = sharp + diffuse;
    // For a dark nebula the bright part of the photo is only the backdrop
    // that silhouettes it, so it glows faintly.
    glow += (col * sharp + soft * diffuse) * dt * through * (1.0 - 0.7 * uDark);

    // Dark dust lanes, mostly where the picture is dim.
    float dust = smoothstep(0.52, 0.75, fbm(p * 2.1 + vec3(7.3, 1.1, 4.7) + drift * 2.0));
    dust *= edge * uDust * (1.0 - smoothstep(0.02, 0.3, luma)) * (1.0 - smoothstep(0.25, 0.6, abs(p.z)));
    // Dark nebula: dust sits wherever the photograph is dark, in a slab of its own.
    float murk = (1.0 - smoothstep(0.06, 0.34, luma)) * (1.0 - smoothstep(0.15, 0.42, abs(p.z - sheetZ))) * edge;
    dust = mix(dust, murk * (0.5 + 1.2 * wisps) * 1.6, uDark);
    // The gas also veils itself a little: without this a long look along a
    // sheet (or from inside it) piles up into a flat wall of colour.
    through *= exp(-(dust * 5.0 + gas * 0.5) * dt);
  }
  gl_FragColor = vec4(glow * uGain, 1.0 - through);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

// ---------------------------------------------------------------- the visual

const sphere = new THREE.IcosahedronGeometry(1, 4);
const qInv = new THREE.Quaternion();
const PLACEHOLDER_COLORS = {
  emission: [[255, 70, 110], [255, 120, 140], [90, 200, 190]],
  reflection: [[90, 140, 255], [140, 180, 255]],
  planetary: [[80, 220, 200], [255, 90, 90], [120, 160, 255]],
  remnant: [[255, 110, 70], [110, 200, 255], [255, 220, 150]],
  dark: [[60, 40, 30], [90, 60, 50]],
  galaxy: [[255, 235, 200], [200, 215, 255], [255, 220, 170]],
};

let seedCounter = 1;

export function createNebulaVisual(body, scene) {
  const seed = seedCounter++;
  const mat = new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: {
      // With a photograph on file the cloud starts from a small thumbnail (all
      // forty share one image); the full photo is fetched when the nebula is
      // big enough on screen to need it.
      uPhoto: { value: body.image ? getAtlasTexture(body) : makePlaceholderPhoto(PLACEHOLDER_COLORS[body.nebulaType] ?? PLACEHOLDER_COLORS.emission, seed) },
      uLod: { value: 0 },
      uRect: { value: new THREE.Vector4(...(body.image && body.thumbRect ? body.thumbRect : [0, 0, 1, 1])) },
      uNoise: { value: getNoiseTexture() },
      uCamLocal: { value: new THREE.Vector3() },
      uTime: { value: 0 },
      uGain: { value: body.gain ?? 1.3 },
      uDust: { value: body.dust ?? (body.nebulaType === 'dark' ? 1 : 0.55) },
      uDark: { value: body.nebulaType === 'dark' && body.image ? 1 : 0 },
      uShell: { value: body.nebulaType === 'planetary' || body.nebulaType === 'remnant' ? 1 : 0 },
      uDisc: { value: body.disc ? 1 : 0 },
      uSeed: { value: seed * 0.37 },
    },
    side: THREE.BackSide, // back faces are visible from outside and from inside
    transparent: true,
    depthWrite: false,
    // Glow is added; dust dims what is behind (premultiplied alpha).
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
  });
  const baseGain = mat.uniforms.uGain.value;
  let photoRequested = false;
  let photo = null; // the full-resolution texture while it is in use
  let ticket = 0; // identifies the latest request: an older one that finishes late is thrown away
  function requestPhoto() {
    photoRequested = true;
    const mine = ++ticket;
    loadPhoto(texBase(body) + body.image, (tex) => { // reduced on a phone
      if (!photoRequested || mine !== ticket) { tex.dispose(); return; } // no longer wanted, or superseded
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.anisotropy = 4;
      photo = tex;
      mat.uniforms.uPhoto.value = tex;
      mat.uniforms.uRect.value.set(0, 0, 1, 1);
    });
  }
  function releasePhoto() {
    photoRequested = false;
    ticket++;
    if (!photo) return;
    mat.uniforms.uPhoto.value = getAtlasTexture(body);
    mat.uniforms.uRect.value.set(...body.thumbRect);
    photo.dispose();
    photo = null;
  }

  const mesh = new THREE.Mesh(sphere, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -50; // after the star field, before planets' own see-through layers
  scene.add(mesh);

  function update(rel, _sunDir, _compress, pxToRad, _simDays, timeSec) {
    const dist = rel.length();
    // Shrink the whole thing about the camera so it fits the depth range;
    // directions, and so the picture, are unchanged.
    const s = Math.min(1, FAR_LIMIT / (dist + body.radius));
    mesh.position.copy(rel).multiplyScalar(s);
    mesh.scale.setScalar(body.radius * s);
    mesh.quaternion.copy(body.quat);
    qInv.copy(body.quat).invert();
    mat.uniforms.uCamLocal.value.copy(rel).negate().applyQuaternion(qInv).multiplyScalar(1 / body.radius);
    mat.uniforms.uTime.value = timeSec;
    const discPx = dist > body.radius ? Math.asin(body.radius / dist) / pxToRad : 1e6;
    // `fade` lets the caller dim a body smoothly (our own galaxy only appears
    // once you have left it).
    const fade = body.fade ?? 1;
    mat.uniforms.uGain.value = baseGain * fade;
    mesh.visible = discPx > 0.5 && fade > 0.004;
    // The full photograph is fetched when the nebula grows on screen, or as
    // soon as it becomes the destination, so it is ready before arrival.
    // Until then the small shared thumbnail (128 px) is enough, so nothing
    // is downloaded for nebulae that are only a smudge in the sky.
    // (Never for one that is faded out altogether, as our own galaxy is while
    // the ship is inside it.)
    const shown = fade > 0.004;
    if (body.image && !photoRequested && ((shown && discPx > 48) || body.wanted)) requestPhoto();
    // Back to the thumbnail, and the memory freed, once it shrinks again.
    else if (photoRequested && !body.wanted && (discPx < 30 || !shown)) releasePhoto();
    // Read a blurrier level of the photo when the nebula is small on screen,
    // so it does not shimmer; the sharpest level once it fills the view.
    mat.uniforms.uLod.value = photo ? Math.max(0, Math.log2(photo.image.width / Math.max(1, discPx * 2)) - 0.4) : 0;
    return { dist, discPx };
  }

  function dispose() {
    scene.remove(mesh);
    photo?.dispose();
    mat.dispose();
  }

  return { mesh, update, dispose };
}
