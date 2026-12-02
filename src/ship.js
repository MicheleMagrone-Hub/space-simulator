// The player's ship: free flight with a settable top speed, plus an
// autopilot that travels to a chosen body in a fixed amount of time.
//
// The ship's position is stored as an offset from a "reference body" so it
// co-moves with whatever it is near (planets move at tens of km/s) and keeps
// full double precision at any distance.
import * as THREE from 'three';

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
export const MAX_SPEED = 1e12; // km/s (about 3.3 million times light speed)

// Supercruise-style trip. Speed is proportional to the distance from the
// nearer end (so the destination grows steadily instead of popping up), and
// both ends are eased so the ship pulls away from rest and brakes to a stop
// instead of halting abruptly.
//   k1, k2: how many "e-folds" of distance the departure and the arrival span
//   tauM:   the moment (0..1) the ship switches from speeding up to slowing down
// Squaring the leg time does two things: the speed is zero at both ends (smooth
// start and stop), and most of each leg's time is spent near the body, so the
// final approach is a long, visible deceleration rather than a sudden halt.
function ease(s) {
  return s * s;
}
function travelProfile(tau, k1, k2, tauM) {
  if (tau < tauM) return (0.5 * Math.expm1(k1 * ease(tau / tauM))) / Math.expm1(k1);
  return 1 - (0.5 * Math.expm1(k2 * ease((1 - tau) / (1 - tauM)))) / Math.expm1(k2);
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
    const up = tmpC.copy(AXIS_Y).applyQuaternion(this.quat);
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
    const A = arrive.multiplyScalar(body.radius * (body.arrive ?? 3.2));
    const D = A.distanceTo(S);
    if (D < 1) return;
    const h1 = A.length() - body.radius;
    // Each leg covers half the distance; its e-fold count follows from how
    // close to a body it starts/ends. Time is shared in the same proportion,
    // which keeps the speed continuous at the hand-over.
    const k1 = THREE.MathUtils.clamp(Math.log(D / (2 * Math.max(1, h0))), 2, 30);
    const k2 = THREE.MathUtils.clamp(Math.log(D / (2 * Math.max(1, h1))), 2, 30);
    const tauM = k1 / (k1 + k2);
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
      if (b.frameRadius < bestR && tmpA.distanceTo(b.pos) < b.frameRadius) {
        best = b;
        bestR = b.frameRadius;
      }
    }
    this.setRef(best);
  }

  _resolveCollisions() {
    this.worldPos(tmpA);
    for (const b of this.bodies) {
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
    if (this.inputLocked) move.set(0, 0, 0);
    const roll = this.inputLocked ? 0 : (k.has('KeyQ') ? 1 : 0) - (k.has('KeyE') ? 1 : 0);
    if (roll) this.quat.multiply(tmpQ.setFromAxisAngle(AXIS_Z, roll * dt * 0.9)).normalize();

    // Top speed shrinks close to a body so you can never slam into it.
    const limit = Math.max(this.altitude * 1.2, 0.5);
    const speed = Math.min(this.maxSpeed, limit);
    if (move.lengthSq() > 0) move.normalize().applyQuaternion(this.quat).multiplyScalar(speed);
    this.vel.lerp(move, 1 - Math.exp(-dt * 6));
    if (this.vel.length() > limit) this.vel.setLength(limit);
    this.offset.addScaledVector(this.vel, dt);
  }

  _updateAutopilot(dt) {
    const a = this.auto;
    a.t += dt;
    const tau = Math.min(1, a.t / a.T);
    this.offset.lerpVectors(a.S, a.A, travelProfile(tau, a.k1, a.k2, a.tauM));
    if (a.lookLock) this.lookAtBody(a.body, 1 - Math.exp(-dt * 5));
    if (tau >= 1) {
      this.auto = null;
      this.vel.set(0, 0, 0);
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
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (moveKeys.has(e.code)) {
        this.keys.add(e.code);
        this.settle = null;
      }
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());

    let dragging = false;
    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointerup', (e) => {
      dragging = false;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      if (this.auto || this.inputLocked) return; // the drive is flying the ship
      this.settle = null;
      const s = 0.0022;
      this.quat.multiply(tmpQ.setFromAxisAngle(AXIS_Y, e.movementX * s));
      this.quat.multiply(tmpQ.setFromAxisAngle(AXIS_X, e.movementY * s));
      this.quat.normalize();
    });
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.setMaxSpeed(this.maxSpeed * Math.pow(1.3, -e.deltaY / 100));
    }, { passive: false });
  }
}
