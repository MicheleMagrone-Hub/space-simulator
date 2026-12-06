// Virtual reality (WebXR) for headsets whose browser supports it, such as the
// Meta Quest: the same universe, seen with your own head.
//
// The page's panels do not exist inside the headset, so VR has its own
// minimal controls:
//   left stick      fly where you are looking (gradual, like the on-screen stick)
//   right stick     left/right turns in 30 degree steps; up/down sets the top speed
//   trigger         point at a planet, moon, star, nebula or galaxy to lock it;
//                   on the locked one, start the jump
//   B or Y          abort the jump
// A small panel on the left controller shows the destination, the drive and
// the speed; whatever the pointer is on is named beside it.
//
// One scene unit is a kilometre, and WebXR reads the headset's metres as scene
// units, so the eyes are 64 m apart: hyperstereo, noticeable only within a few
// kilometres of a body, invisible for anything farther (as in reality).
import * as THREE from 'three';
import { PC_KM, LY_KM } from './constants.js';
import { formatDistance, formatSpeedShort } from './format.js';

const SNAP_TURN = Math.PI / 6;
const POINT_REACH = 2.4; // how far in front of the controller the name tag floats (metres in the headset)

export function createVR({ renderer, scene, camera, ship, drive, bodies, ui, selectStar }) {
  const rig = new THREE.Group(); // turned with the ship; the headset moves the camera inside it
  rig.name = 'vr-rig';
  scene.add(rig);
  rig.add(camera);
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local');

  const state = { presenting: false, stars: [], pointed: null, turnArmed: true, prevButtons: new Map() };
  const button = document.getElementById('vrBtn');

  // --- entering and leaving ---
  if (navigator.xr?.isSessionSupported) {
    navigator.xr.isSessionSupported('immersive-vr').then((ok) => { if (ok) button.hidden = false; }).catch(() => {});
  }
  button.addEventListener('click', async () => {
    if (state.presenting) { renderer.xr.getSession()?.end(); return; }
    try {
      const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor'] });
      await renderer.xr.setSession(session);
      state.presenting = true;
      button.textContent = 'Exit VR';
      session.addEventListener('end', () => {
        state.presenting = false;
        button.textContent = 'Enter VR';
        rig.quaternion.identity();
        ship.moveQuat = null;
        ship.stick.x = ship.stick.y = 0;
      });
    } catch (err) {
      console.warn('VR could not start:', err);
    }
  });

  // --- controllers: a ray each; the left one carries the status panel ---
  const rayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]);
  const rayMat = new THREE.LineBasicMaterial({ color: 0x9fdcff, transparent: true, opacity: 0.6, depthTest: false });
  const controllers = [0, 1].map((i) => {
    const c = renderer.xr.getController(i);
    const ray = new THREE.Line(rayGeo, rayMat);
    ray.scale.z = POINT_REACH;
    ray.renderOrder = 998;
    c.add(ray);
    c.addEventListener('connected', (e) => { c.userData.hand = e.data.handedness; c.userData.source = e.data; });
    c.addEventListener('disconnected', () => { c.userData.hand = null; c.userData.source = null; });
    rig.add(c);
    return c;
  });

  // Text on a small canvas, shown as a plane or a sprite.
  function textCanvas(w, h) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return { canvas, ctx: canvas.getContext('2d'), tex };
  }

  const panel = textCanvas(512, 300);
  const panelMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.2, 0.117),
    new THREE.MeshBasicMaterial({ map: panel.tex, transparent: true, depthTest: false, toneMapped: false }),
  );
  panelMesh.position.set(0, 0.06, -0.08);
  panelMesh.rotation.x = -0.9;
  panelMesh.renderOrder = 999;

  const tag = textCanvas(512, 128);
  const tagSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tag.tex, transparent: true, depthTest: false, toneMapped: false }));
  tagSprite.scale.set(0.5, 0.125, 1);
  tagSprite.renderOrder = 999;
  tagSprite.visible = false;
  scene.add(tagSprite);

  // A dark veil round the head while the drive is flying: rushing past stars
  // with nothing moving under your feet is what makes people queasy.
  const veil = new THREE.Mesh(
    new THREE.SphereGeometry(0.3, 24, 16),
    new THREE.MeshBasicMaterial({ color: 0x02040a, side: THREE.BackSide, transparent: true, opacity: 0, depthTest: false, toneMapped: false }),
  );
  veil.renderOrder = 1000;
  veil.visible = false;
  camera.add(veil);

  function drawPanel() {
    const { ctx, canvas, tex } = panel;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = 'rgba(8,12,20,0.82)';
    ctx.beginPath();
    ctx.roundRect(4, 4, canvas.width - 8, canvas.height - 8, 22);
    ctx.fill();
    ctx.strokeStyle = 'rgba(140,170,220,0.35)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = '#9fdcff';
    ctx.font = '600 26px system-ui, sans-serif';
    ctx.fillText(drive.status, 26, 48);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 34px system-ui, sans-serif';
    const t = ship.target;
    ctx.fillText(t ? t.name : 'No destination', 26, 98, canvas.width - 52);
    ctx.fillStyle = '#c3cfe3';
    ctx.font = '26px system-ui, sans-serif';
    if (t) {
      const d = ship.worldPos(tmp).distanceTo(t.pos) - (t.cloud ? 0 : t.radius);
      ctx.fillText(formatDistance(Math.max(0, d)), 26, 138);
    }
    ctx.fillText(`Top speed ${formatSpeedShort(ship.maxSpeed)}`, 26, 178);
    ctx.fillStyle = '#7f90ad';
    ctx.font = '21px system-ui, sans-serif';
    ctx.fillText('Trigger: lock · again: jump · B/Y: abort', 26, 224);
    ctx.fillText('Left stick: fly · Right stick: turn, speed', 26, 256);
    tex.needsUpdate = true;
  }

  function drawTag(text) {
    const { ctx, canvas, tex } = tag;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = '600 40px system-ui, sans-serif';
    const w = Math.min(canvas.width - 8, ctx.measureText(text).width + 48);
    ctx.fillStyle = 'rgba(8,12,20,0.78)';
    ctx.beginPath();
    ctx.roundRect((canvas.width - w) / 2, 20, w, 88, 44);
    ctx.fill();
    ctx.fillStyle = '#ffe9b8';
    ctx.textAlign = 'center';
    ctx.fillText(text, canvas.width / 2, 78, canvas.width - 40);
    ctx.textAlign = 'start';
    tex.needsUpdate = true;
  }

  // --- what the pointer is on ---
  const tmp = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const to = new THREE.Vector3();
  const origin = new THREE.Vector3();
  const camPc = new THREE.Vector3();
  const TOLERANCE = THREE.MathUtils.degToRad(1.6);

  function pointedAt(c, camKm) {
    c.getWorldPosition(origin);
    dir.set(0, 0, -1).transformDirection(c.matrixWorld);
    let best = null;
    let bestScore = Infinity;
    const consider = (obj, toward, angRadius) => {
      const angle = toward.angleTo(dir);
      const reach = Math.max(angRadius, TOLERANCE);
      if (angle > reach) return;
      const score = angle / reach;
      if (score < bestScore) { bestScore = score; best = obj; }
    };
    for (const b of bodies) {
      if ((b.fade ?? 1) < 0.3 || b.catalogStar) continue;
      const d = b.rel.length();
      if (d <= 0) continue;
      const r = b.photo ? Math.max(b.photoW, b.photoH) / 2 : b.radius;
      consider(b, to.copy(b.rel), Math.asin(Math.min(1, r / d)));
    }
    camPc.copy(camKm).multiplyScalar(1 / PC_KM);
    for (const s of state.stars) {
      to.copy(s._pc).sub(camPc);
      const d = to.length();
      if (d < 1e-5 || s.absmag + 5 * Math.log10(d) - 5 > 7.5) continue; // the star we are at, or too faint
      consider(s, to, 0);
    }
    return best;
  }

  function nameOf(o, camKm) {
    if (o.cloud || o.kind) {
      const d = o.rel.length() - (o.cloud ? 0 : o.radius);
      return `${o.name} · ${formatDistance(Math.max(0, d)).replace(' light-years', ' ly')}`;
    }
    const d = to.copy(o._pc).multiplyScalar(PC_KM).distanceTo(camKm);
    return `${o.name} · ${formatDistance(d).replace(' light-years', ' ly')}`;
  }

  function pick(o) {
    if (o.cloud || o.kind) ui.pick(o); // locks it; on the locked one, starts the jump
    else selectStar(o);
  }

  const pressed = (src, i) => !!src?.gamepad?.buttons[i]?.pressed;
  function edge(src, i) {
    const key = `${src.handedness}:${i}`;
    const now = pressed(src, i);
    const before = state.prevButtons.get(key) ?? false;
    state.prevButtons.set(key, now);
    return now && !before;
  }

  let panelClock = 0;
  const headQuat = new THREE.Quaternion();

  return {
    get presenting() { return state.presenting; },
    setStars(list) { state.stars = list.filter((s) => s._pc); },
    /** Every frame while presenting, before rendering. */
    update(dt, camKm) {
      rig.quaternion.copy(ship.quat);
      // Fly where the head looks.
      renderer.xr.getCamera().getWorldQuaternion(headQuat);
      ship.moveQuat = headQuat;

      let left = null;
      let right = null;
      for (const c of controllers) {
        const src = c.userData.source;
        if (!src) continue;
        if (c.userData.hand === 'left') left = c; else right = c;
      }
      const ls = left?.userData.source;
      const rs = right?.userData.source;
      // Sticks (xr-standard: axes 2 and 3 are the thumbstick).
      const lax = ls?.gamepad?.axes ?? [];
      const rax = rs?.gamepad?.axes ?? [];
      const dead = (v) => (Math.abs(v ?? 0) < 0.15 ? 0 : v);
      ship.stick.x = dead(lax[2]);
      ship.stick.y = -dead(lax[3]);
      if (ship.stick.x || ship.stick.y) ship.settle = null;
      const turn = dead(rax[2]);
      if (Math.abs(turn) > 0.7 && state.turnArmed && !drive.busy) {
        ship.quat.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.sign(turn) * SNAP_TURN)).normalize();
        ship.settle = null;
        state.turnArmed = false;
      } else if (Math.abs(turn) < 0.3) {
        state.turnArmed = true;
      }
      const speed = dead(rax[3]);
      if (speed) ship.setMaxSpeed(ship.maxSpeed * Math.pow(1.7, -speed * dt * 3));

      // Point and pick with the right controller (or the left if it is the only one).
      const pointer = right ?? left;
      state.pointed = pointer && !drive.busy ? pointedAt(pointer, camKm) : null;
      if (state.pointed) {
        drawTag(nameOf(state.pointed, camKm));
        pointer.getWorldPosition(origin);
        dir.set(0, 0, -1).transformDirection(pointer.matrixWorld);
        tagSprite.position.copy(origin).addScaledVector(dir, POINT_REACH * 0.9);
        tagSprite.visible = true;
      } else {
        tagSprite.visible = false;
      }
      for (const c of controllers) {
        const src = c.userData.source;
        if (src && edge(src, 0) && c === pointer && state.pointed) pick(state.pointed);
        if (src && edge(src, 5)) drive.cancel(); // B on the right, Y on the left
      }

      // The status panel rides on the left controller.
      if (left && panelMesh.parent !== left) left.add(panelMesh);
      panelClock += dt;
      if (panelClock > 0.2) { panelClock = 0; drawPanel(); }

      const veilGoal = drive.state === 'jump' ? Math.min(0.85, drive.warp * 1.6 + drive.tunnel * 0.5) : 0;
      veil.material.opacity += (veilGoal - veil.material.opacity) * Math.min(1, dt * 4);
      veil.visible = veil.material.opacity > 0.01;
    },
  };
}
