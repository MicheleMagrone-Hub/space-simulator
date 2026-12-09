import * as THREE from 'three';
import MOON_SHAPES from './data/moon-shapes.json';
import { typingInField } from './format.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import { BODY_DEFS } from './bodies.js';
import { LY_KM, PC_KM } from './constants.js';
import { updateEphemeris, helioPosition } from './ephemeris.js';
import { createBodyVisual } from './render/planet.js';
import { createNebulaVisual } from './render/nebula.js';
import { createPhotoVisual } from './render/photoCloud.js';
import { NEBULA_CATALOG, makeNebulaBody } from './nebulae.js';
import { GALAXY_CATALOG, MILKY_WAY, makeGalaxyBody, makeMilkyWayBody } from './galaxies.js';
import { createStars, setStarCamera } from './render/stars.js';
import { LOW_MEMORY } from './device.js';
import { setupTouch } from './touch.js';
import { createStarHints } from './render/starHints.js';
import { createVR } from './vr.js';
import { createConstellations } from './render/constellations.js';
import { createSky } from './render/sky.js';
import { createGlare } from './render/glare.js';
import { createWarpPass } from './render/warpPass.js';
import { createWarpDust } from './render/warpDust.js';
import { makeStarBody } from './starBodies.js';
import { Ship, setViewScale } from './ship.js';
import { Drive } from './drive.js';
import { createDriveAudio } from './audio.js';
import { createUI } from './ui.js';
import { createGalaxyMap } from './map.js';

// Bodies farther than this are drawn on a shell at this distance, scaled down
// to keep their apparent size. It keeps the depth range manageable.
const FAR_SHELL = 2e10;
const BASE_FOV = 55;

const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: false,
  logarithmicDepthBuffer: true,
  powerPreference: 'high-performance',
});
// Drawn at up to two pixels per point (a phone's screen has up to three;
// drawing every one would heat it for little gain). If the device cannot keep
// up, the drawing resolution steps down by itself (see keepUp below).
const DRAW_SCALES = [2, 1.5, 1.25, 1];
let drawScale = Math.min(window.devicePixelRatio, 2);
renderer.setPixelRatio(drawScale);
// Neutral tone mapping keeps the colours of the source maps (ACES washes them out).
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.toneMappingExposure = 1.0;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x000000);
// The camera never moves: everything is positioned relative to it each frame.
const camera = new THREE.PerspectiveCamera(55, 1, 0.01, 1e11);

const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: LOW_MEMORY ? 2 : 4 });
const composer = new EffectComposer(renderer, target);
composer.addPass(new RenderPass(scene, camera));
const warpPass = createWarpPass();
composer.addPass(warpPass);
const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.55, 0.6, 1.0);
composer.addPass(bloom);
composer.addPass(new OutputPass());

// ------------------------------------------------------------ simulation

const bodies = BODY_DEFS.map((d) => ({
  ...d,
  pos: new THREE.Vector3(),
  quat: new THREE.Quaternion(),
  north: new THREE.Vector3(0, 1, 0),
  rel: new THREE.Vector3(),
  discPx: 0,
}));
// Nebulae: thousands of light-years away, but ordinary destinations all the same.
for (const entry of NEBULA_CATALOG) bodies.push(makeNebulaBody(entry));
// Galaxies: millions of light-years away, and our own seen from outside.
if (MILKY_WAY) bodies.push(makeMilkyWayBody(MILKY_WAY));
for (const entry of GALAXY_CATALOG) bodies.push(makeGalaxyBody(entry));
// Small moons with a measured shape: for keeping clear of them, their size is
// the farthest their surface reaches from the centre, not their mean radius.
for (const b of bodies) if (MOON_SHAPES[b.id]) b.radius = MOON_SHAPES[b.id].maxKm;
const byId = Object.fromEntries(bodies.map((b) => [b.id, b]));
// Close-ups inside a bigger photograph (see the frame loop), with that photograph's body.
const closeUps = bodies
  .filter((b) => b.photo && (b.entry?.within || b.entry?.host))
  .map((b) => ({ body: b, host: byId[b.entry.within ?? b.entry.host] }))
  .filter((d) => d.host && d.host.photo);

// Starts at the real date and time, with time running at 5 minutes per second
// so that moons and planets are visibly on the move.
const sim = { timeMs: Date.now(), rate: 300 };
const toggles = { labels: true, orbits: true };

updateEphemeris(bodies, byId, new Date(sim.timeMs));

const glare = createGlare();
const sky = createSky(scene, glare.uniforms);
// Nebulae and galaxies are drawn as their photographs; our own galaxy seen from
// outside is a 3D disc; everything else is a globe.
for (const b of bodies) {
  b.visual = b.photo ? createPhotoVisual(b, scene) : b.cloud ? createNebulaVisual(b, scene) : createBodyVisual(b, scene);
}

// Orbit lines: one real revolution of each planet, sampled from the ephemeris.
const orbitGroup = new THREE.Group();
scene.add(orbitGroup);
{
  const SAMPLES = 256;
  const v = new THREE.Vector3();
  for (const b of bodies) {
    if (!b.period) continue;
    const pts = new Float32Array(SAMPLES * 3);
    for (let i = 0; i < SAMPLES; i++) {
      const t = new Date(sim.timeMs + (i / SAMPLES) * b.period * 86400000);
      helioPosition(b.ae, t, v);
      pts.set([v.x, v.y, v.z], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pts, 3));
    const line = new THREE.LineLoop(geo, new THREE.LineBasicMaterial({
      color: new THREE.Color(...b.color), transparent: true, opacity: 0.14, depthWrite: false,
    }));
    line.frustumCulled = false;
    orbitGroup.add(line);
  }
}

const ship = new Ship(bodies, byId, canvas);
ship.placeNear(byId.earth, 4);

const drive = new Drive(ship);
const warpDust = createWarpDust(scene);
const audio = createDriveAudio();
// Browsers only let sound start after a click or key press.
window.addEventListener('pointerdown', () => audio.unlock());
window.addEventListener('touchend', () => audio.unlock()); // Safari on iPhone counts only the end of a touch
window.addEventListener('keydown', () => audio.unlock());
const ui = createUI({ bodies, byId, ship, drive, sim, toggles, audio });
const map = createGalaxyMap({
  renderer, bodies, ship, drive, orbitGroup,
  onPickStar: (star) => selectStar(star),
  onPickBody: (body) => ui.pick(body),
});
document.getElementById('mapBtn').addEventListener('click', () => map.toggle());
const touch = setupTouch(ship, map);
const vr = createVR({ renderer, scene, camera, ship, drive, bodies, ui, selectStar });

// Opened from the catalogue ("Fly there"): the chosen destination is locked
// and, after five seconds to take in the view, the drive jumps there by itself.
// ?go=<body id>, or ?star=<name> once the stars have loaded. (Browsers keep
// the sound off until the page is first touched or clicked.)
const arrival = new URLSearchParams(window.location.search);
if (arrival.has('go') || arrival.has('star')) {
  window.history.replaceState(null, '', window.location.pathname); // a reload starts afresh
}
function flyOnArrival(pickIt, body) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    pickIt();
    setTimeout(() => {
      const target = body ?? null;
      if (!drive.busy && ship.target && (!target || ship.target === target)) drive.engage();
    }, 5000);
  }));
}
const goTo = byId[arrival.get('go')];
if (goTo) flyOnArrival(() => ui.pick(goTo), goTo);

window.addEventListener('keydown', (e) => {
  if (typingInField(e)) return;
  if (e.code === 'KeyJ') drive.engage();
  if (e.code === 'KeyN') map.toggle();
  if (e.code === 'Escape') { if (map.open) map.close(); else drive.cancel(); }
});

let stars = null;
let starHints = null;

// Constellation figures, drawn while the pointer is on one of their stars. Only
// near the Sun: the lines join the stars' real places, and from another star
// the figure would be an unrecognisable tangle.
const CONSTELLATION_RANGE_KM = 1 * LY_KM;
let constellations = null;
let nearHome = true;
createConstellations(scene)
  .then((c) => {
    constellations = c;
    ui.setConstellationNames((s) => (nearHome && !map.open ? c.nameOf(s.con) : null));
  })
  .catch((err) => console.warn('constellation figures unavailable', err));
createStars(scene, renderer.getPixelRatio(), glare.uniforms)
  .then((s) => { stars = s; map.setStarGeometry(s.points.geometry); })
  .catch((err) => console.error('Stars failed to load:', err))
  .finally(() => document.getElementById('loading').classList.add('done'));

// ------------------------------------------------------------ other stars

// A star becomes a full body (sphere, label, travel target) only when it is
// chosen as a destination; a handful are kept alive at a time.
const MAX_STAR_BODIES = 4;
const starBodies = new Map(); // catalogue entry -> body

function selectStar(star) {
  if (drive.busy) return;
  let body = starBodies.get(star);
  if (!body) {
    body = makeStarBody(star);
    body.visual = createBodyVisual(body, scene);
    bodies.push(body);
    byId[body.id] = body;
    starBodies.set(star, body);
    ui.addBody(body);
    for (const [key, old] of starBodies) {
      if (starBodies.size <= MAX_STAR_BODIES) break;
      if (old === body || old === ship.ref || old === ship.target) continue;
      old.visual.dispose();
      ui.removeBody(old);
      bodies.splice(bodies.indexOf(old), 1);
      delete byId[old.id];
      starBodies.delete(key);
    }
  }
  ui.pick(body);
}

fetch(`${import.meta.env.BASE_URL}data/stars-named.json`)
  .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
  .then((list) => {
    ui.setStars(list, selectStar);
    map.setNamedStars(list);
    // Touch screens: the stars a finger can tap glow now and then.
    const named = list.filter((s) => s.name && Number.isFinite(s.dist) && s.dist > 0 && s.dist < 50000);
    starHints = createStarHints(scene, named, renderer.getPixelRatio(), glare.uniforms);
    // Opened from the catalogue on a star's page: lock that star.
    const starName = arrival.get('star');
    const star = starName && named.find((s) => s.name === starName);
    if (star) flyOnArrival(() => selectStar(star));
    vr.setStars(named);
  })
  .catch((err) => console.error('Star list failed to load:', err));

// ------------------------------------------------------------ resize

let width = 1;
let height = 1;
// The field of view at rest, top to bottom. A phone held upright is tall and
// narrow: there the view widens (up to 1.75 times the usual height) so that
// it is not a slit from side to side.
let restFov = BASE_FOV;
function resize() {
  if (renderer.xr.isPresenting) return; // the headset sets the size
  width = window.innerWidth;
  height = window.innerHeight;
  renderer.setSize(width, height, false);
  composer.setSize(width, height);
  camera.aspect = width / height;
  const widen = THREE.MathUtils.clamp(1 / camera.aspect, 1, 1.75);
  restFov = (2 * Math.atan(Math.tan((BASE_FOV * Math.PI) / 360) * widen) * 180) / Math.PI;
  camera.fov = restFov;
  camera.updateProjectionMatrix();
  // Real screen pixels per radian in the resting view: decides how close the
  // ship may stop to a nebula before its photograph would start to blur.
  const tanHalfFov = Math.tan((restFov * Math.PI) / 360);
  setViewScale((height * renderer.getPixelRatio()) / (2 * tanHalfFov), width / height, tanHalfFov);
}
window.addEventListener('resize', resize);
resize();

// ------------------------------------------------------------ frame loop

const camPos = new THREE.Vector3();
const sunDir = new THREE.Vector3();
const sunRel = new THREE.Vector3();
const shakeEuler = new THREE.Euler();
const shakeQuat = new THREE.Quaternion();
let last = performance.now();
let hudClock = 0;

function step(nowMs) {
  const dt = Math.min(0.1, Math.max(0, (nowMs - last) / 1000));
  last = nowMs;

  sim.timeMs += dt * 1000 * sim.rate;
  updateEphemeris(bodies, byId, new Date(sim.timeMs));
  drive.update(dt);
  audio.update(drive);
  ship.update(dt);

  ship.worldPos(camPos);
  // In VR the headset turns the camera; the ship's turn is applied to the rig around it.
  if (vr.presenting) {
    if (map.open) map.close();
    vr.update(dt, camPos);
  } else {
    camera.quaternion.copy(ship.quat);
  }
  ship.fovDeg = camera.fov; // (so a finger drags the sky at its own pace)

  // Jump-drive feel: the view tightens while charging, opens wide at speed,
  // and the hull shudders a little.
  const fov = Math.min(120, restFov - 5 * drive.charge * (drive.state === 'charging' ? 1 : 0) + 28 * drive.warp);
  if (Math.abs(fov - camera.fov) > 0.01) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
  const shake = 0.0016 * (drive.state === 'charging' ? drive.charge : 0) + 0.0012 * drive.warp;
  if (shake > 0 && !vr.presenting) { // shaking someone's own head is not done
    // Random shudder plus a slow roll from side to side while under way.
    const sway = 0.035 * drive.warp * Math.sin(nowMs / 1000 * 0.8);
    shakeEuler.set((Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake, (Math.random() - 0.5) * shake + sway);
    camera.quaternion.multiply(shakeQuat.setFromEuler(shakeEuler));
  }
  warpPass.uniforms.uWarp.value = drive.warp;
  warpPass.uniforms.uTunnel.value = drive.tunnel;
  warpPass.uniforms.uFlash.value = drive.flash;
  warpPass.uniforms.uTime.value = nowMs / 1000;
  warpPass.uniforms.uAspect.value = camera.aspect;
  // The streaks swing slowly one way then the other, never quite still.
  const tSec = nowMs / 1000;
  warpPass.uniforms.uTwist.value = drive.warp * (0.05 + 0.1 * Math.sin(tSec * 0.55) + 0.04 * Math.sin(tSec * 1.9));
  warpDust.update(dt, Math.max(drive.warp, drive.state === 'charging' ? drive.charge * 0.25 : 0));

  const pxToRad = (2 * Math.tan((camera.fov * Math.PI) / 360)) / height;
  const simDays = sim.timeMs / 86400000;

  // Inside our galaxy the sky is the Milky Way panorama. Tens of thousands of
  // light-years out it fades away and the galaxy itself comes into view instead
  // (the two neighbours painted in the panorama brighten as it goes).
  const home = 1 - THREE.MathUtils.smoothstep(camPos.length() / LY_KM, 2e4, 7e4);
  sky.material.uniforms.uFade.value = home;

  // A photograph that holds a sharper close-up of one of its parts (the Carina
  // Nebula and Eta Carinae, the Eagle and its Pillars, a galaxy and a nebula
  // in it): near the close-up the big picture, enlarged far past its
  // sharpness, fades to a faint backdrop so the close-up is seen clearly.
  for (const d of closeUps) d.host.closeFade = 1;
  for (const d of closeUps) {
    const near = THREE.MathUtils.smoothstep(camPos.distanceTo(d.body.pos) / d.body.photoW, 1.2, 4);
    d.host.closeFade = Math.min(d.host.closeFade, 0.2 + 0.8 * near);
  }

  for (const b of bodies) {
    b.rel.copy(b.pos).sub(camPos);
    const dist = b.rel.length();
    if (b.isMilkyWay) b.fade = 1 - home;
    else if (b.inPanorama) b.fade = 1 - 0.7 * home;
    // A small galaxy that also appears in its big neighbour's photograph shows
    // its own picture only when it is the destination or the ship is close.
    else if (b.companionOf) b.fade = ship.target === b || dist < b.radius * 8 ? 1 : 0;
    if (b.closeFade !== undefined) b.fade = (b.isMilkyWay || b.inPanorama || b.companionOf ? b.fade : 1) * b.closeFade;
    const compress = dist > FAR_SHELL ? FAR_SHELL / dist : 1;
    if (b.kind === 'star') sunDir.set(0, 1, 0);
    else sunDir.copy(b.pos).negate().normalize();
    if (b.cloud) b.wanted = ship.target === b;
    b.discPx = b.visual.update(b.rel, sunDir, compress, pxToRad, simDays, nowMs / 1000).discPx;
  }

  glare.update(bodies, dt);

  // Orbit lines are anchored to the Sun.
  sunRel.copy(byId.sun.rel);
  const sunDist = sunRel.length();
  const sunCompress = sunDist > FAR_SHELL ? FAR_SHELL / sunDist : 1;
  orbitGroup.visible = toggles.orbits && drive.warp < 0.08; // they smear into bars at speed
  orbitGroup.position.copy(sunRel).multiplyScalar(sunCompress);
  orbitGroup.scale.setScalar(sunCompress);

  if (stars) setStarCamera(stars.uniforms, camPos, PC_KM);
  // The named stars lie within a few thousand light-years of the Sun. Farther
  // out they huddle into a small patch of sky, where a crowd of glowing points
  // side by side would mean nothing: the hints fade away between 1,500 and
  // 4,000 light-years from the Sun.
  const hintStrength = 1 - THREE.MathUtils.smoothstep(camPos.distanceTo(byId.sun.pos) / LY_KM, 1500, 4000);
  starHints?.update(document.body.classList.contains('touch') && !map.open && !drive.busy, camPos, PC_KM, nowMs / 1000, dt, hintStrength);
  nearHome = camPos.length() < CONSTELLATION_RANGE_KM;
  constellations?.update(nearHome && !map.open ? ui.hoveredStar?.con : null, camPos, PC_KM, dt);

  ui.updateLabels(camera, width, height, (b) => b.rel, (b) => b.discPx);
  ui.updateNav(camera, width, height);
  hudClock += dt;
  if (hudClock > 0.1) { hudClock = 0; ui.updateHud(); }

  touch.update();
  // The map replaces the flight view while it is open.
  ship.suspended = map.open;
  map.update(width, height);
  keepUp(nowMs);
}

// One picture: the simulation step, then the drawing. A failure in the step
// is reported but never stops the drawing, which in VR would leave the
// headset with no picture at all (the user sees only their room).
let stepErrors = 0;
let drawFailures = 0;
function frame(nowMs) {
  try {
    step(nowMs);
  } catch (err) {
    if (stepErrors++ < 5) console.error('Frame step failed:', err);
  }
  try {
    if (vr.presenting) renderer.render(scene, camera); // (the glow and warp effects work on the flat screen only)
    else if (map.open) map.render();
    else composer.render();
    drawFailures = 0;
  } catch (err) {
    if (drawFailures++ < 5) console.error('Drawing failed:', err);
    // In the headset, a picture that cannot be drawn leaves the user in an
    // empty room: give them the browser back.
    if (vr.presenting && drawFailures >= 3) renderer.xr.getSession()?.end().catch(() => {});
  }
}
// The renderer drives the loop: in VR the headset sets the pace, not the page.
renderer.setAnimationLoop(frame);

// If the device cannot keep up (under about 26 pictures a second for 3 seconds
// running, once the first seconds of loading are over), draw with fewer
// pixels: 2 -> 1.5 -> 1.25 -> 1 per point. It never steps back up, so the
// picture does not keep changing.
let pace = { start: 0, frames: 0, since: performance.now() + 6000 };
function keepUp(nowMs) {
  if (document.hidden || nowMs < pace.since || vr.presenting) { pace.start = 0; return; }
  if (!pace.start) { pace.start = nowMs; pace.frames = 0; return; }
  pace.frames++;
  const span = nowMs - pace.start;
  if (span < 3000) return;
  const fps = (pace.frames * 1000) / span;
  pace.start = 0;
  const next = DRAW_SCALES.find((s) => s < drawScale - 0.01);
  if (fps >= 26 || !next) return;
  drawScale = next;
  renderer.setPixelRatio(drawScale);
  composer.setPixelRatio(drawScale);
  if (stars) stars.uniforms.uPixelRatio.value = drawScale;
  starHints?.setPixelRatio(drawScale);
  map.setPixelRatio(drawScale);
  resize();
  console.info(`Drawing at ${drawScale} pixels per point to keep up (${fps.toFixed(0)} pictures a second).`);
}

// Handy for debugging from the browser console.
window.__sim = { sim, ship, drive, audio, map, bodies, byId, camera, renderer, scene, bloom, toggles, vr };
