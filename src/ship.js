// The player's ship: free flight with a settable top speed, plus an
// autopilot that travels to a chosen body in a fixed amount of time.
//
// The ship's position is stored as an offset from a "reference body" so it
// co-moves with whatever it is near (planets move at tens of km/s) and keeps
// full double precision at any distance.
import * as THREE from 'three';
import { typingInField } from './format.js';

const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const ORIGIN = new THREE.Vector3();

const tmpQ = new THREE.Quaternion();
const tmpM = new THREE.Matrix4();
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();

export const MIN_SPEED = 1; // km/s
// Top of the manual speed range: about 100,000 light-years per second.
// Nebulae are tens to hundreds of light-years across and galaxies a hundred
// thousand, so anything less would take minutes to fly round one.
export const MAX_SPEED = 1e18; // km/s

// Supercruise-style trip. Speed is proportional to the distance from the
// nearer end (so the destination grows steadily instead of popping up), and
// both ends are eased so the ship pulls away from rest and brakes to a stop
// instead of halting abruptly.
//   k1, k2: how many "e-folds" of distance the departure and the arrival span
//   tauM:   the moment (0..1) the ship switches from speeding up to slowing down
// Squaring the leg time does two things: the speed is zero at both ends (smooth
// start and stop), and most of each leg's time is spent near the body, so the
// final approach is a long, visible deceleration rather than a sudden halt.
function easeDepart(s) {
  return s * s;
}
// The arrival is given extra time. Its last stretch (s below ARRIVE_KNEE, where
// the destination visibly grows) runs at about half the pace of a plain s*s
// curve; the far part, where there is nothing to see, is hurried through to
// make up for it.
const ARRIVE_SLOW = 0.52;
const ARRIVE_KNEE = 0.72;
const ARRIVE_RUSH = (1 - ARRIVE_SLOW) / (1 - ARRIVE_KNEE) ** 3;
function easeArrive(s) {
  const over = Math.max(0, s - ARRIVE_KNEE);
  return ARRIVE_SLOW * s * s + ARRIVE_RUSH * over * over * over;
}
// Slopes of the two curves where the legs meet (s = 1); time is shared between
// the legs in proportion to them so the speed does not jump at the hand-over.
const DEPART_SLOPE = 2;
const ARRIVE_SLOPE = 2 * ARRIVE_SLOW + (3 * (1 - ARRIVE_SLOW)) / (1 - ARRIVE_KNEE);

function travelProfile(tau, k1, k2, tauM) {
  if (tau < tauM) return (0.5 * Math.expm1(k1 * easeDepart(tau / tauM))) / Math.expm1(k1);
  return 1 - (0.5 * Math.expm1(k2 * easeArrive((1 - tau) / (1 - tauM)))) / Math.expm1(k2);
}

// Trips end at the SAME distance from every star, and at the same (smaller)
// distance from every planet or moon, so their true sizes can be compared at a
// glance: a red dwarf is a small disc, a giant fills the view. Two limits keep
// that sensible: never closer than MIN_ARRIVE_RADII (so you do not end up
// inside something huge), never farther than MAX_ARRIVE_RADII (so a tiny moon
// is still a visible disc and not a lost speck).
const STAR_ARRIVE_KM = 5 * 695700; // five solar radii
const BODY_ARRIVE_KM = 40000;
const MIN_ARRIVE_RADII = 2.6;
const MAX_ARRIVE_RADII = 60;

/** Distance from a body's centre at which a trip to it ends, in km. */
// Screen pixels per radian at the centre of the view; main.js keeps it current.
let viewPxPerRad = 1000;
let viewAspect = 16 / 9;
let viewTanHalf = Math.tan((55 * Math.PI) / 360); // half the vertical field of view
export function setViewScale(pxPerRad, aspect, tanHalfFov) {
  if (pxPerRad > 0) viewPxPerRad = pxPerRad;
  if (aspect > 0) viewAspect = aspect;
  if (tanHalfFov > 0) viewTanHalf = tanHalfFov;
}

export function arrivalDistance(body) {
  if (body.photo) {
    // A photograph: stop where the whole picture fits in the view with a
    // margin, and no closer than where one pixel of it would cover more than
    // one pixel of the screen (so it is never blown up into a blur).
    const room = 0.84 * viewTanHalf;
    const fits = Math.max(body.photoH / (2 * room), body.photoW / (2 * room * viewAspect));
    const sharp = body.photoPx ? (body.photoW * viewPxPerRad) / body.photoPx : 0;
    return Math.max(fits, sharp);
  }
  if (body.cloud) {
    // Far enough to take in the whole of the cloud that is actually drawn.
    const whole = body.radius * (body.arrive ?? 1.7) * (body.pictureExtent ?? 1);
    if (!body.detailPx) return whole;
    // Stop where one pixel of the photograph covers no more than one pixel of
    // the screen, so the picture is never blown up into a blur: closer for a
    // sharp photograph or a small window, farther for a coarse one.
    const sharp = body.radius * ((body.pictureReach ?? 0.3) + (2 * viewPxPerRad) / body.detailPx);
    return Math.max(whole, sharp);
  }
  const standard = body.kind === 'star' ? STAR_ARRIVE_KM : BODY_ARRIVE_KM;
  const nearest = body.radius * (body.minArrive ?? MIN_ARRIVE_RADII);
  return Math.max(nearest, Math.min(standard, body.radius * MAX_ARRIVE_RADII));
}

export class Ship {
  constructor(bodies, byId, canvas) {
    this.bodies = bodies;
    this.byId = byId;
    this.sun = byId.sun;
    this.ref = byId.earth;
    this.offset = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.vel = new THREE.Vector3(); // km/s relative to the reference body
    this.maxSpeed = 3000;
    this.travelTime = 20;
    this.auto = null;
    this.settle = null;
    this.target = null;
    this.inputLocked = false; // true while the jump drive is in control
    this.measuredSpeed = 0;
    this.altitude = 0;
    this.nearest = null;
    this.keys = new Set();
    // The on-screen stick of touch devices: x to the right, y forward, each -1..1.
    this.stick = { x: 0, y: 0 };
    // In VR, flying goes where the head looks (set by vr.js), not where the ship points.
    this.moveQuat = null;
    this.onSpeedChange = null;
    this._prev = new THREE.Vector3();
    this._bindInput(canvas);
  }

  worldPos(out) {
    return out.copy(this.ref.pos).add(this.offset);
  }

  setRef(body) {
    if (body === this.ref) return;
    this.worldPos(tmpA);
    this.ref = body;
    this.offset.copy(tmpA).sub(body.pos);
    this.vel.set(0, 0, 0);
  }

  /** Park the ship next to a body, on its sunlit side, looking at it. */
  placeNear(body, radii = 4) {
    this.ref = body;
    const sunDir = tmpA.copy(this.sun.pos).sub(body.pos);
    if (sunDir.lengthSq() < 1) sunDir.set(0, 0, 1);
    sunDir.normalize();
    const side = tmpB.crossVectors(sunDir, AXIS_Y).normalize();
    this.offset.copy(sunDir).addScaledVector(side, 0.75).addScaledVector(AXIS_Y, 0.25)
      .normalize().multiplyScalar(body.radius * radii);
    this.lookAtBody(body, 1);
  }

  lookAtBody(body, blend) {
    this.worldPos(tmpA);
    const dir = tmpB.copy(body.pos).sub(tmpA);
    if (dir.lengthSq() < 1e-6) return;
    // Towards a photograph the ship also rolls until the picture's top is up:
    // it arrives the right way round, and fits the view as arrivalDistance()
    // assumes. Towards anything else it keeps the roll it has.
    const up = body.photo ? tmpC.copy(body.photoUp) : tmpC.copy(AXIS_Y).applyQuaternion(this.quat);
    tmpM.lookAt(ORIGIN, dir.normalize(), up);
    tmpQ.setFromRotationMatrix(tmpM);
    const remaining = this.quat.angleTo(tmpQ);
    this.quat.slerp(tmpQ, blend).normalize();
    return remaining; // radians still to turn before this call
  }

  selectTarget(body) {
    this.target = body;
  }

  /** Distance from the ship to a body's centre, km. */
  distanceTo(body) {
    return this.worldPos(tmpA).distanceTo(body.pos);
  }

  /** Angle (radians) between where the ship points and a body. */
  angleTo(body) {
    const dir = tmpB.copy(body.pos).sub(this.worldPos(tmpA));
    if (dir.lengthSq() < 1e-9) return 0;
    return tmpC.set(0, 0, -1).applyQuaternion(this.quat).angleTo(dir);
  }

  goTo(body) {
    this.target = body;
    this.settle = null;
    const h0 = this._nearestAltitude();
    this.setRef(body);
    const S = this.offset.clone();
    const dirShip = S.clone().normalize();
    const sunDir = this.sun.pos.clone().sub(body.pos);
    const arrive = new THREE.Vector3();
    if (sunDir.lengthSq() < 1) {
      arrive.copy(dirShip);
    } else if (body.cloud) {
      // A nebula's or galaxy's photograph was taken from the Sun's side: arrive
      // there, facing it squarely, where the picture is at its best. (Flying
      // through it on the way is harmless.) From there you can fly round it by
      // hand. Our own galaxy has no such side: it names its own.
      arrive.copy(body.arriveDir ?? sunDir).normalize();
    } else {
      sunDir.normalize();
      // Lean well towards the Sun so you arrive looking at the day side.
      arrive.copy(dirShip).addScaledVector(sunDir, 1.6);
      if (dirShip.dot(sunDir) < -0.5) {
        // Coming from the night side: swing round instead of through the planet.
        const perp = new THREE.Vector3().crossVectors(sunDir, AXIS_Y);
        if (perp.lengthSq() < 1e-6) perp.set(1, 0, 0);
        arrive.addScaledVector(perp.normalize(), 1.0);
      }
      arrive.normalize();
    }
    const A = arrive.multiplyScalar(arrivalDistance(body));
    const D = A.distanceTo(S);
    if (D < 1) return;
    const h1 = A.length() - body.radius;
    // Each leg covers half the distance; its e-fold count follows from how
    // close to a body it starts/ends. Time is shared in the same proportion,
    // which keeps the speed continuous at the hand-over.
    const k1 = THREE.MathUtils.clamp(Math.log(D / (2 * Math.max(1, h0))), 2, 30);
    const k2 = THREE.MathUtils.clamp(Math.log(D / (2 * Math.max(1, h1))), 2, 30);
    const tauM = (k1 * DEPART_SLOPE) / (k1 * DEPART_SLOPE + k2 * ARRIVE_SLOPE);
    this.auto = { body, S, A, D, k1, k2, tauM, t: 0, T: this.travelTime, lookLock: true };
  }

  cancelAutopilot() {
    this.auto = null;
  }

  _nearestAltitude() {
    this.worldPos(tmpA);
    let best = Infinity;
    let nearest = null;
    for (const b of this.bodies) {
      if (b.cloud) continue; // a cloud you can fly into, not a surface
      const h = tmpA.distanceTo(b.pos) - b.radius;
      if (h < best) { best = h; nearest = b; }
    }
    this.nearest = nearest;
    return best;
  }

  _pickRef() {
    this.worldPos(tmpA);
    let best = this.sun;
    let bestR = Infinity;
    for (const b of this.bodies) {
      if (!Number.isFinite(b.frameRadius)) continue;
      // A body carries the ship along within its frame, and that frame must
      // reach the place where trips to the body end, or the ship would arrive,
      // be handed back to the planet, and watch the moon fly off.
      const reach = Math.max(b.frameRadius, 1.5 * arrivalDistance(b));
      if (reach < bestR && tmpA.distanceTo(b.pos) < reach) {
        best = b;
        bestR = reach;
      }
    }
    this.setRef(best);
  }

  _resolveCollisions() {
    this.worldPos(tmpA);
    for (const b of this.bodies) {
      if (b.cloud) continue;
      const d = tmpB.copy(tmpA).sub(b.pos);
      const minR = b.radius * 1.06;
      const len = d.length();
      if (len < minR) {
        if (len < 1e-6) d.set(0, 1, 0); else d.multiplyScalar(1 / len);
        tmpA.copy(b.pos).addScaledVector(d, minR);
        this.offset.copy(tmpA).sub(this.ref.pos);
      }
    }
  }

  update(dt) {
    const refBefore = this.ref;
    this._prev.copy(this.offset);

    if (this.auto) this._updateAutopilot(dt);
    else this._updateManual(dt);

    if (this.settle && !this.auto) {
      const remaining = this.lookAtBody(this.settle, 1 - Math.exp(-dt * 5));
      if (!(remaining > 0.002)) this.settle = null;
    }

    this._resolveCollisions();
    if (dt > 0 && this.ref === refBefore) {
      const v = this.offset.distanceTo(this._prev) / dt;
      this.measuredSpeed += (v - this.measuredSpeed) * Math.min(1, dt * 20);
    }
    if (!this.auto) this._pickRef();
    this.altitude = this._nearestAltitude();
  }

  _updateManual(dt) {
    const k = this.keys;
    const move = tmpA.set(
      (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0),
      (k.has('KeyR') ? 1 : 0) - (k.has('KeyF') ? 1 : 0),
      (k.has('KeyS') ? 1 : 0) - (k.has('KeyW') ? 1 : 0),
    );
    const hold = this.inputLocked || this.suspended; // the drive is flying, or the map is open
    if (hold) move.set(0, 0, 0);
    const roll = hold ? 0 : (k.has('KeyQ') ? 1 : 0) - (k.has('KeyE') ? 1 : 0);
    if (roll) this.quat.multiply(tmpQ.setFromAxisAngle(AXIS_Z, roll * dt * 0.9)).normalize();

    // Top speed shrinks close to a body so you can never slam into it.
    const limit = Math.max(this.altitude * 1.2, 0.5);
    const speed = Math.min(this.maxSpeed, limit);
    if (move.lengthSq() > 0) {
      move.normalize().applyQuaternion(this.moveQuat ?? this.quat).multiplyScalar(speed);
    } else if (!hold && (this.stick.x || this.stick.y)) {
      // The stick is gradual: pushed halfway, half the top speed.
      const push = Math.min(1, Math.hypot(this.stick.x, this.stick.y));
      move.set(this.stick.x, 0, -this.stick.y).normalize().applyQuaternion(this.moveQuat ?? this.quat).multiplyScalar(speed * push);
    }
    const coasting = move.lengthSq() === 0;
    this.vel.lerp(move, 1 - Math.exp(-dt * 6));
    // With no key held, come to a dead stop rather than creeping on for ever.
    if (coasting && this.vel.length() < speed * 0.002) this.vel.set(0, 0, 0);
    if (this.vel.length() > limit) this.vel.setLength(limit);
    this.offset.addScaledVector(this.vel, dt);
  }

  _updateAutopilot(dt) {
    const a = this.auto;
    a.t += dt;
    const tau = Math.min(1, a.t / a.T);
    if (tau < a.tauM) {
      this.offset.lerpVectors(a.S, a.A, travelProfile(tau, a.k1, a.k2, a.tauM));
    } else {
      // The second half is measured back from the destination. Worked out from
      // the start it would be "1 minus a tiny number" times a distance that can
      // be millions of light-years, and the last thousands of kilometres would
      // be lost in rounding.
      const left = (0.5 * Math.expm1(a.k2 * easeArrive((1 - tau) / (1 - a.tauM)))) / Math.expm1(a.k2);
      this.offset.lerpVectors(a.A, a.S, left);
    }
    if (a.lookLock) this.lookAtBody(a.body, 1 - Math.exp(-dt * 5));
    if (tau >= 1) {
      this.auto = null;
      this.vel.set(0, 0, 0);
      window.countEvent?.('arrived at', a.body.name); // anonymous visit log, if one is set up (index.html)
      // A nebula is light-years across, a galaxy far more: arrive with a manual
      // speed that suits it (about four seconds to cover its radius), ready to
      // fly round and in.
      if (a.body.cloud) this.setMaxSpeed(a.body.radius * 0.25);
      // Keep turning after arrival until the body is centred in view.
      this.settle = a.lookLock ? a.body : null;
    }
  }

  setMaxSpeed(v) {
    this.maxSpeed = THREE.MathUtils.clamp(v, MIN_SPEED, MAX_SPEED);
    this.onSpeedChange?.(this.maxSpeed);
  }

  _bindInput(canvas) {
    const moveKeys = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyR', 'KeyF', 'KeyQ', 'KeyE']);
    window.addEventListener('keydown', (e) => {
      if (typingInField(e)) return;
      if (moveKeys.has(e.code)) {
        this.keys.add(e.code);
        this.settle = null;
      }
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    // A key's "released" event never arrives if something steals the keyboard
    // while it is held (the right-click menu, another window or tab), and the
    // ship would then keep moving on its own. Let go of every key in those cases.
    const releaseAll = () => this.keys.clear();
    window.addEventListener('blur', releaseAll);
    document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });
    window.addEventListener('contextmenu', (e) => {
      releaseAll();
      if (e.target === canvas) e.preventDefault(); // no browser menu over the 3D view
    });

    // Mouse: drag to turn, wheel for the top speed.
    // Fingers: one drags the view round, two pinch for the top speed and twist
    // to roll. Fingers move the sky with them, as the mouse does.
    let dragging = false;
    const fingers = new Map(); // pointer id -> last position
    let pair = null; // spread and angle of two fingers, last time they moved
    const measurePair = () => {
      const [a, b] = [...fingers.values()];
      return { spread: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x) };
    };
    // Pinching and twisting are told apart: each starts to count only once the
    // fingers have clearly done it (spread by 6%, turned by 6 degrees), so a
    // twist does not change the speed and a pinch does not roll the view.
    const startPair = () => {
      const p = measurePair();
      return { ...p, spread0: p.spread, angle0: p.angle, pinching: false, twisting: false };
    };
    const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    const turn = (dx, dy, perPixel) => {
      if (this.auto || this.inputLocked) return; // the drive is flying the ship
      this.settle = null;
      this.quat.multiply(tmpQ.setFromAxisAngle(AXIS_Y, dx * perPixel));
      this.quat.multiply(tmpQ.setFromAxisAngle(AXIS_X, dy * perPixel));
      this.quat.normalize();
    };
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') {
        fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        canvas.setPointerCapture(e.pointerId);
        pair = fingers.size === 2 ? startPair() : null;
        return;
      }
      if (e.button !== 0) return;
      dragging = true;
      canvas.setPointerCapture(e.pointerId);
    });
    const lift = (e) => {
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      if (e.pointerType === 'touch') {
        fingers.delete(e.pointerId);
        pair = fingers.size === 2 ? startPair() : null;
      } else {
        dragging = false;
      }
    };
    canvas.addEventListener('pointerup', lift);
    canvas.addEventListener('pointercancel', lift);
    canvas.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') {
        const p = fingers.get(e.pointerId);
        if (!p) return;
        const dx = e.clientX - p.x;
        const dy = e.clientY - p.y;
        p.x = e.clientX;
        p.y = e.clientY;
        if (fingers.size === 1) {
          // The point under the finger stays under it: one pixel is the angle
          // a pixel spans in the current field of view.
          turn(dx, dy, ((this.fovDeg ?? 55) * Math.PI) / 180 / Math.max(1, canvas.clientHeight));
        } else if (fingers.size === 2 && pair) {
          const now = measurePair();
          if (!pair.pinching && pair.spread0 > 0 && Math.abs(Math.log(now.spread / pair.spread0)) > 0.06) pair.pinching = true;
          if (!pair.twisting && Math.abs(wrap(now.angle - pair.angle0)) > 0.105) pair.twisting = true;
          if (pair.pinching && pair.spread > 0) this.setMaxSpeed(this.maxSpeed * Math.pow(now.spread / pair.spread, 2.5));
          const twist = wrap(now.angle - pair.angle);
          if (pair.twisting && !this.auto && !this.inputLocked && twist) {
            this.settle = null;
            this.quat.multiply(tmpQ.setFromAxisAngle(AXIS_Z, twist)).normalize();
          }
          pair.spread = now.spread;
          pair.angle = now.angle;
        }
        return;
      }
      if (!dragging) return;
      turn(e.movementX, e.movementY, 0.0022);
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.setMaxSpeed(this.maxSpeed * Math.pow(1.3, -e.deltaY / 100));
    }, { passive: false });
  }
}
