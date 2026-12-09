// Virtual reality (WebXR) for headsets whose browser supports it, such as the
// Meta Quest: the same universe, seen with your own head.
//
// The page's panels do not exist inside the headset, so VR has its own
// controls, with the hands alone or with controllers.
//
// Hands (hand tracking):
//   left hand open, palm away   accelerate where you are looking; the longer, the faster
//   left fist                   brake to a stop
//   left hand relaxed           keep the current speed
//   left palm towards you       a panel over the hand: destination, distance,
//                               speed, and the Abort and Exit VR buttons
//   right hand, point + pinch   lock what the hand points at; on the locked one,
//                               start the jump; on a panel button, press it
// Controllers:
//   left stick       fly where you are looking
//   right stick      left/right turns in 30 degree steps; up/down sets the top speed
//   trigger          the same as the right-hand pinch
//   B or Y           abort the jump
//   the panel rides on the left controller, with the same buttons
//
// A gesture counts only once it has been held for a moment, and a hand the
// headset loses sight of gives no command, so nothing starts by itself.
//
// One scene unit is a kilometre, and WebXR reads the headset's metres as scene
// units, so the eyes are 64 m apart: hyperstereo, noticeable only within a few
// kilometres of a body, invisible for anything farther (as in reality).
import * as THREE from 'three';
import { PC_KM } from './constants.js';
import { formatDistance, formatSpeedShort } from './format.js';

const SNAP_TURN = Math.PI / 6;
const POINT_REACH = 2.4; // how far the pointer ray reaches (metres in the headset)
const HOLD = 0.25; // seconds a gesture must be held before it counts
const FINGERS = ['index', 'middle', 'ring', 'pinky'];

export function createVR({ renderer, scene, camera, ship, drive, bodies, ui, selectStar }) {
  const rig = new THREE.Group(); // turned with the ship; the headset moves the camera inside it
  rig.name = 'vr-rig';
  scene.add(rig);
  rig.add(camera);
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local');

  const state = {
    presenting: false, stars: [], pointed: null, turnArmed: true, prevButtons: new Map(),
    cruise: 0, openFor: 0, gesture: 'none', gestureFor: 0, panelShown: false, hover: null, errors: 0,
  };
  const button = document.getElementById('vrBtn');

  function endSession() {
    try { renderer.xr.getSession()?.end(); } catch (err) { console.warn(err); }
  }

  // --- entering and leaving ---
  if (navigator.xr?.isSessionSupported) {
    navigator.xr.isSessionSupported('immersive-vr').then((ok) => { if (ok) button.hidden = false; }).catch(() => {});
  }
  button.addEventListener('click', async () => {
    if (state.presenting) { endSession(); return; }
    try {
      const session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['local-floor', 'hand-tracking'] });
      session.addEventListener('end', () => {
        state.presenting = false;
        button.textContent = 'Enter VR';
        // Back to the flat screen as it was: no head offset, no VR-only objects.
        rig.quaternion.identity();
        camera.position.set(0, 0, 0);
        veil.visible = false;
        veil.material.opacity = 0;
        tagSprite.visible = false;
        panelMesh.visible = false;
        ship.moveQuat = null;
        ship.stick.x = ship.stick.y = 0;
        state.cruise = 0;
      });
      await renderer.xr.setSession(session);
      state.presenting = true;
      state.errors = 0;
      button.textContent = 'Exit VR';
    } catch (err) {
      console.warn('VR could not start:', err);
      endSession();
    }
  });

  // --- controllers and hands ---
  // Each input slot has a pointing ray (controller or hand) and, for hands,
  // the joints of the fingers.
  const rayGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]);
  const rayMat = new THREE.LineBasicMaterial({ color: 0x9fdcff, transparent: true, opacity: 0.55, depthTest: false });
  const slots = [0, 1].map((i) => {
    const pointer = renderer.xr.getController(i);
    const hand = renderer.xr.getHand(i);
    const ray = new THREE.Line(rayGeo, rayMat);
    ray.scale.z = POINT_REACH;
    ray.renderOrder = 998;
    pointer.add(ray);
    const slot = { pointer, hand, ray, source: null, isHand: false, side: null };
    pointer.addEventListener('connected', (e) => {
      slot.source = e.data;
      slot.isHand = !!e.data.hand;
      slot.side = e.data.handedness;
    });
    pointer.addEventListener('disconnected', () => { slot.source = null; slot.isHand = false; slot.side = null; });
    // A pinch (hands) or the trigger (controllers).
    pointer.addEventListener('select', () => { try { onSelect(slot); } catch (err) { console.warn(err); } });
    rig.add(pointer);
    rig.add(hand);
    return slot;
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
  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  // The status panel, with two buttons along its bottom edge.
  const PW = 512;
  const PH = 360;
  const BUTTONS = [
    { id: 'abort', label: 'Abort jump', x: 24, y: 280, w: 220, h: 60 },
    { id: 'exit', label: 'Exit VR', x: 268, y: 280, w: 220, h: 60 },
  ];
  const panel = textCanvas(PW, PH);
  const panelMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.2, 0.2 * PH / PW),
    new THREE.MeshBasicMaterial({ map: panel.tex, transparent: true, depthTest: false, toneMapped: false }),
  );
  panelMesh.renderOrder = 999;
  panelMesh.visible = false;
  rig.add(panelMesh);

  const tag = textCanvas(512, 128);
  const tagSprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tag.tex, transparent: true, depthTest: false, toneMapped: false }));
  tagSprite.scale.set(0.5, 0.125, 1);
  tagSprite.renderOrder = 999;
  tagSprite.visible = false;
  rig.add(tagSprite);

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
    ctx.fillStyle = 'rgba(8,12,20,0.86)';
    roundRect(ctx, 4, 4, canvas.width - 8, canvas.height - 8, 22);
    ctx.fill();
    ctx.strokeStyle = 'rgba(140,170,220,0.35)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = '#9fdcff';
    ctx.font = '600 26px system-ui, sans-serif';
    ctx.fillText(drive.status, 26, 50);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 34px system-ui, sans-serif';
    const t = ship.target;
    ctx.fillText(t ? t.name : 'No destination', 26, 100, canvas.width - 52);
    ctx.fillStyle = '#c3cfe3';
    ctx.font = '26px system-ui, sans-serif';
    if (t) {
      const d = ship.worldPos(tmp).distanceTo(t.pos) - (t.cloud ? 0 : t.radius);
      ctx.fillText(formatDistance(Math.max(0, d)), 26, 142);
    }
    ctx.fillText(`Speed ${formatSpeedShort(ship.measuredSpeed)} · top ${formatSpeedShort(ship.maxSpeed)}`, 26, 184, canvas.width - 52);
    ctx.fillStyle = '#7f90ad';
    ctx.font = '21px system-ui, sans-serif';
    ctx.fillText('Pinch (or trigger) on a name: lock · again: jump', 26, 228);
    ctx.fillText('Left hand open: go · fist: stop', 26, 258);
    for (const b of BUTTONS) {
      const hot = state.hover === b.id;
      ctx.fillStyle = hot ? 'rgba(90,150,255,0.55)' : 'rgba(120,150,210,0.18)';
      roundRect(ctx, b.x, b.y, b.w, b.h, 14);
      ctx.fill();
      ctx.strokeStyle = hot ? '#b7f0ff' : 'rgba(140,170,220,0.45)';
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.font = '600 26px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(b.label, b.x + b.w / 2, b.y + 39);
      ctx.textAlign = 'start';
    }
    tex.needsUpdate = true;
  }

  function drawTag(text) {
    const { ctx, canvas, tex } = tag;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = '600 40px system-ui, sans-serif';
    const w = Math.min(canvas.width - 8, ctx.measureText(text).width + 48);
    ctx.fillStyle = 'rgba(8,12,20,0.78)';
    roundRect(ctx, (canvas.width - w) / 2, 20, w, 88, 44);
    ctx.fill();
    ctx.fillStyle = '#ffe9b8';
    ctx.textAlign = 'center';
    ctx.fillText(text, canvas.width / 2, 78, canvas.width - 40);
    ctx.textAlign = 'start';
    tex.needsUpdate = true;
  }

  // --- what a pointer is on: a panel button, or something in the sky ---
  const tmp = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const to = new THREE.Vector3();
  const origin = new THREE.Vector3();
  const camPc = new THREE.Vector3();
  const raycaster = new THREE.Raycaster();
  const TOLERANCE = THREE.MathUtils.degToRad(1.6);

  function rayOf(slot) {
    slot.pointer.getWorldPosition(origin);
    dir.set(0, 0, -1).transformDirection(slot.pointer.matrixWorld);
  }

  function buttonUnder(slot) {
    if (!panelMesh.visible) return null;
    rayOf(slot);
    raycaster.set(origin, dir);
    const hit = raycaster.intersectObject(panelMesh, false)[0];
    if (!hit?.uv) return null;
    const x = hit.uv.x * PW;
    const y = (1 - hit.uv.y) * PH;
    return BUTTONS.find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h)?.id ?? null;
  }

  function pointedAt(slot, camKm) {
    rayOf(slot);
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
      if (!(d > 0)) continue;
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
    const km = o.rel ? o.rel.length() - (o.cloud ? 0 : o.radius) : to.copy(o._pc).multiplyScalar(PC_KM).distanceTo(camKm);
    return `${o.name} · ${formatDistance(Math.max(0, km)).replace(' light-years', ' ly')}`;
  }

  // The hand or controller that points: the right one, or a controller in
  // either hand (the left hand gives the flying gestures).
  function canPoint(slot) {
    return slot.source && (!slot.isHand || slot.side === 'right');
  }

  function onSelect(slot) {
    if (!state.presenting || !canPoint(slot)) return;
    const b = buttonUnder(slot);
    if (b === 'exit') { endSession(); return; }
    if (b === 'abort') { drive.cancel(); return; }
    const o = state.pointed;
    if (!o || drive.busy) return;
    if (o.rel) ui.pick(o); // a body: locks it; on the locked one, starts the jump
    else selectStar(o);
  }

  // --- hand gestures ---
  const J = (hand, name) => hand.joints[name];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const n = new THREE.Vector3();
  const head = new THREE.Vector3();
  /** 'open' | 'fist' | 'none' and whether the palm faces the head, or null if not tracked. */
  function readHand(slot) {
    const hand = slot.hand;
    const wrist = J(hand, 'wrist');
    if (!wrist || !hand.visible) return null;
    // Each finger: straight if its tip is well beyond its first knuckle, seen from the wrist.
    let straight = 0;
    let curled = 0;
    for (const f of FINGERS) {
      const tip = J(hand, `${f}-finger-tip`);
      const knuckle = J(hand, `${f}-finger-phalanx-proximal`);
      if (!tip || !knuckle) return null;
      const r = tip.position.distanceTo(wrist.position) / Math.max(1e-4, knuckle.position.distanceTo(wrist.position));
      if (r > 1.6) straight++;
      else if (r < 1.2) curled++;
    }
    const shape = straight === 4 ? 'open' : curled === 4 ? 'fist' : 'none';
    // Palm direction from the wrist and the index and little-finger bases
    // (the order flips between the hands).
    const im = J(hand, 'index-finger-metacarpal');
    const pm = J(hand, 'pinky-finger-metacarpal');
    let facing = false;
    if (im && pm) {
      a.copy(im.position).sub(wrist.position);
      b.copy(pm.position).sub(wrist.position);
      n.crossVectors(a, b).normalize().multiplyScalar(slot.side === 'left' ? -1 : 1);
      head.copy(camera.position).sub(wrist.position).normalize();
      facing = n.dot(head) > 0.55;
    }
    return { shape, facing, wrist: wrist.position, normal: n.clone() };
  }

  function flyByHand(dt) {
    const left = slots.find((s) => s.isHand && s.side === 'left' && s.source);
    const read = left ? readHand(left) : null;
    let g = 'none';
    if (read) g = read.facing ? 'panel' : read.shape === 'open' ? 'go' : read.shape === 'fist' ? 'stop' : 'none';
    if (g === state.gesture) state.gestureFor += dt;
    else { state.gesture = g; state.gestureFor = 0; }
    const held = state.gestureFor >= HOLD ? state.gesture : 'none';
    if (held === 'go' && !drive.busy) {
      state.cruise = Math.min(1, state.cruise + dt * 0.8);
      state.openFor += dt;
      // Held open past two seconds, the top speed grows too.
      if (state.openFor > 2) ship.setMaxSpeed(ship.maxSpeed * Math.pow(1.6, dt));
    } else {
      state.openFor = 0;
    }
    if (held === 'stop') state.cruise = 0;
    // The panel over the left palm while it faces you (with a little patience
    // before it goes, so a wobble does not make it flicker).
    if (read && held === 'panel') {
      state.panelShown = true;
      panelMesh.position.copy(read.wrist).addScaledVector(read.normal, 0.07).add(tmp.set(0, 0.08, 0));
      panelMesh.lookAt(tmp.copy(camera.position).applyMatrix4(rig.matrixWorld));
    } else if (state.gesture !== 'panel' || !read) {
      state.panelShown = false;
    }
    return !!left;
  }

  const pressed = (src, i) => !!src?.gamepad?.buttons?.[i]?.pressed;
  function edge(src, i) {
    const key = `${src.handedness}:${i}`;
    const now = pressed(src, i);
    const before = state.prevButtons.get(key) ?? false;
    state.prevButtons.set(key, now);
    return now && !before;
  }

  let panelClock = 0;
  const headQuat = new THREE.Quaternion();
  const unitY = new THREE.Vector3(0, 1, 0);

  return {
    get presenting() { return state.presenting; },
    /** For tests without a headset: act as if a session were running. */
    debugPresenting(on) { state.presenting = !!on; },
    get debugState() { return { cruise: state.cruise, gesture: state.gesture, panel: panelMesh.visible, tag: tagSprite.visible, pointed: state.pointed?.name ?? null, hover: state.hover }; },
    setStars(list) { state.stars = list.filter((s) => s._pc); },
    /** Every frame while presenting, before rendering. Never lets an error stop the frame. */
    update(dt, camKm) {
      try {
        rig.quaternion.copy(ship.quat);
        rig.updateMatrixWorld();
        // Fly where the head looks.
        camera.getWorldQuaternion(headQuat);
        ship.moveQuat = headQuat;

        // Controllers: sticks and buttons (xr-standard: axes 2 and 3 are the thumbstick).
        const ctl = (side) => slots.find((s) => s.source && !s.isHand && s.side === side);
        const lc = ctl('left');
        const rc = ctl('right');
        const dead = (v) => (Math.abs(v ?? 0) < 0.15 ? 0 : v);
        const lax = lc?.source.gamepad?.axes ?? [];
        const rax = rc?.source.gamepad?.axes ?? [];
        const stickX = dead(lax[2]);
        const stickY = -dead(lax[3]);
        const turn = dead(rax[2]);
        if (Math.abs(turn) > 0.7 && state.turnArmed && !drive.busy) {
          ship.quat.multiply(new THREE.Quaternion().setFromAxisAngle(unitY, -Math.sign(turn) * SNAP_TURN)).normalize();
          ship.settle = null;
          state.turnArmed = false;
        } else if (Math.abs(turn) < 0.3) {
          state.turnArmed = true;
        }
        const speed = dead(rax[3]);
        if (speed) ship.setMaxSpeed(ship.maxSpeed * Math.pow(1.7, -speed * dt * 3));
        for (const s of slots) if (s.source && !s.isHand && edge(s.source, 5)) drive.cancel(); // B on the right, Y on the left

        // Hands: gestures. The stick, when used, wins over the hand.
        const handFlying = flyByHand(dt);
        if (stickX || stickY) {
          ship.stick.x = stickX;
          ship.stick.y = stickY;
          state.cruise = 0;
        } else {
          ship.stick.x = 0;
          ship.stick.y = handFlying ? state.cruise : 0;
        }
        if (ship.stick.x || ship.stick.y) ship.settle = null;

        // The panel: on the left controller if there is one, else over the left palm.
        if (lc) {
          if (panelMesh.parent !== lc.pointer) {
            lc.pointer.add(panelMesh);
            panelMesh.position.set(0, 0.07, -0.1);
            panelMesh.rotation.set(-0.9, 0, 0);
          }
          panelMesh.visible = true;
        } else {
          if (panelMesh.parent !== rig) rig.add(panelMesh);
          panelMesh.visible = state.panelShown;
        }

        // Pointing: rays only on the hands and controllers that point.
        let pointer = null;
        for (const s of slots) {
          const can = canPoint(s);
          s.ray.visible = !!can;
          if (can && (!pointer || s.side === 'right')) pointer = s;
        }
        state.hover = pointer ? buttonUnder(pointer) : null;
        state.pointed = pointer && !state.hover && !drive.busy ? pointedAt(pointer, camKm) : null;
        if (state.pointed) {
          drawTag(nameOf(state.pointed, camKm));
          rayOf(pointer);
          tagSprite.position.copy(origin).addScaledVector(dir, POINT_REACH * 0.9);
          // (in the rig's frame, where the pointer's world position also lives once the rig is undone)
          tagSprite.position.applyMatrix4(tmpM.copy(rig.matrixWorld).invert());
          tagSprite.visible = true;
        } else {
          tagSprite.visible = false;
        }

        panelClock += dt;
        if (panelMesh.visible && panelClock > 0.15) { panelClock = 0; drawPanel(); }

        const veilGoal = drive.state === 'jump' ? Math.min(0.85, drive.warp * 1.6 + drive.tunnel * 0.5) : 0;
        veil.material.opacity += (veilGoal - veil.material.opacity) * Math.min(1, dt * 4);
        veil.visible = veil.material.opacity > 0.01;
      } catch (err) {
        // Never stop the frame for this: the headset would be left with no picture.
        if (state.errors++ < 5) console.warn('VR update failed:', err);
      }
    },
  };
}
const tmpM = new THREE.Matrix4();
