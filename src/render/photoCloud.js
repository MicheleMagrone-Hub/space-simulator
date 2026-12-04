// A nebula or galaxy drawn as its photograph.
//
// The whole photograph is shown, uncropped, as a flat picture that always
// faces the ship. Seen from the Sun's side (which is where the drive brings
// you) it covers exactly the patch of sky the real photograph covers, the
// right way up. It is blended into the game's own sky rather than pasted on
// it: the photograph's black adds nothing, so the game's stars show through,
// and its border fades out softly so there is no frame. Nothing about the
// object's depth is invented: fly round it and you still see the one view
// astronomers have.
//
// Dark nebulae are the exception to "black adds nothing": there the dark
// cloud itself is the subject, so the picture covers what is behind it.
import * as THREE from 'three';
import { loadPhoto } from '../device.js';
import { getAtlasTexture, texBase } from './nebula.js';

const FAR_LIMIT = 2e10; // the picture is scaled to fit inside this distance

const vert = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;

const frag = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uPhoto;
uniform vec4 uRect;     // part of the texture holding this picture (offset, size)
uniform vec2 uShape;    // picture width and height, in units of its shorter side
uniform float uGain;
uniform float uFeather; // width of the soft border, in units of the shorter side
uniform float uEdgeLight; // how bright the picture still is at its border, 0..1
uniform float uSeed;
uniform float uDark;    // 1 for a dark nebula: the picture hides what is behind it
varying vec2 vUv;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}
// Fractal noise, 0..1: broad lumps with finer and finer ones on top.
float lumps(vec2 p) {
  return 0.5 * valueNoise(p) + 0.25 * valueNoise(p * 2.03 + 17.0) + 0.15 * valueNoise(p * 4.01 + 41.0) + 0.1 * valueNoise(p * 8.07 + 73.0);
}

void main() {
  #include <logdepthbuf_fragment>
  vec3 col = texture2D(uPhoto, uRect.xy + vUv * uRect.zw).rgb;
  // Distance to the nearest border, the same in both directions whatever the
  // picture's proportions; the two fades multiply, which rounds the corners.
  vec2 inset = min(vUv, 1.0 - vUv) * uShape;
  float edge = smoothstep(0.0, uFeather, inset.x) * smoothstep(0.0, uFeather, inset.y);
  // A picture that is still bright at its border (the nebula fills the frame)
  // would show that soft frame as a square. It gets a second, cloud-like fade
  // instead: a rounded outline whose distance from the centre wanders with
  // noise, so the picture thins out raggedly the way gas does. The noise only
  // ever pulls the outline inwards, never lets anything through at the frame.
  vec2 q = (vUv - 0.5) * 2.0;
  float r = pow(pow(abs(q.x), 3.0) + pow(abs(q.y), 3.0), 1.0 / 3.0);
  float wander = lumps(vUv * uShape * 3.5 + uSeed);
  float cloud = 1.0 - smoothstep(mix(0.9, 0.5, uEdgeLight), 1.0, r + mix(0.1, 0.38, uEdgeLight) * wander);
  edge *= cloud;
  // A dark nebula's picture is a field of stars with a hole in it: it melts
  // into the sky better through a wide oval fade than through a soft frame.
  float oval = 1.0 - smoothstep(0.5, 1.0, length((vUv - 0.5) * 2.0));
  edge = mix(edge, oval, uDark);
  // Premultiplied: light is added; a dark nebula also dims what is behind.
  gl_FragColor = vec4(col * uGain * edge, uDark * edge);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

const plane = new THREE.PlaneGeometry(1, 1);
const zAxis = new THREE.Vector3();
const xAxis = new THREE.Vector3();
const yAxis = new THREE.Vector3();
const basis = new THREE.Matrix4();

export function createPhotoVisual(body, scene) {
  const shorter = Math.min(body.photoW, body.photoH);
  const mat = new THREE.ShaderMaterial({
    vertexShader: vert,
    fragmentShader: frag,
    uniforms: {
      // Starts from a small thumbnail (one image holds them all); the full
      // photograph is fetched when the object is big enough on screen to need it.
      uPhoto: { value: getAtlasTexture(body) },
      uRect: { value: new THREE.Vector4(...(body.thumbRect ?? [0, 0, 1, 1])) },
      uShape: { value: new THREE.Vector2(body.photoW / shorter, body.photoH / shorter) },
      uGain: { value: body.gain ?? 1 },
      uFeather: { value: body.feather ?? 0.1 },
      uEdgeLight: { value: body.edgeLight ?? 0.5 },
      uSeed: { value: (body.id.length * 7.3 + body.id.charCodeAt(0) * 1.7) % 50 },
      uDark: { value: body.dark ? 1 : 0 },
    },
    side: THREE.DoubleSide,
    transparent: true,
    depthWrite: false,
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

  const mesh = new THREE.Mesh(plane, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -50; // after the star field, before planets' own see-through layers
  scene.add(mesh);

  function update(rel, _sunDir, _compress, pxToRad) {
    const dist = rel.length();
    // Shrink the whole thing about the camera so it fits the depth range;
    // directions, and so the picture, are unchanged.
    const s = Math.min(1, FAR_LIMIT / (dist + body.radius));
    mesh.position.copy(rel).multiplyScalar(s);
    mesh.scale.set(body.photoW * s, body.photoH * s, 1);
    // Face the ship, keeping the picture's top where it is on the sky.
    if (dist > 1) {
      zAxis.copy(rel).multiplyScalar(-1 / dist);
      xAxis.crossVectors(body.photoUp, zAxis);
      if (xAxis.lengthSq() < 1e-6) xAxis.copy(body.photoRight); // looking straight along its "up"
      xAxis.normalize();
      yAxis.crossVectors(zAxis, xAxis);
      mesh.quaternion.setFromRotationMatrix(basis.makeBasis(xAxis, yAxis, zAxis));
    }
    const discPx = Math.atan2(body.radius, dist) / pxToRad;
    // `fade` lets the caller dim a picture smoothly.
    const fade = body.fade ?? 1;
    mat.uniforms.uGain.value = baseGain * fade;
    const shown = fade > 0.004;
    mesh.visible = discPx > 0.5 && shown;
    // The full photograph is fetched when the object grows on screen, or as
    // soon as it becomes the destination, so it is ready before arrival; and
    // dropped again (memory freed) once it shrinks back to a smudge.
    if (body.image && !photoRequested && ((shown && discPx > 48) || body.wanted)) requestPhoto();
    else if (photoRequested && !body.wanted && (discPx < 30 || !shown)) releasePhoto();
    return { dist, discPx };
  }

  function dispose() {
    scene.remove(mesh);
    photo?.dispose();
    mat.dispose();
  }

  return { mesh, update, dispose };
}
