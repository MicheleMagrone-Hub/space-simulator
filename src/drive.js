// The jump drive: pick a destination, the ship lines up on it, the drive
// charges, then it jumps. In-system trips are a "cruise" (stars streak past);
// trips between stars go through a hyperspace tunnel and drop out near the star.
import * as THREE from 'three';
import { arrivalDistance } from './ship.js';

const ALIGN_TOLERANCE = THREE.MathUtils.degToRad(1.5);
export const CHARGE_TIME = 5; // seconds: long enough for the drive sound to build up
const INTERSTELLAR_KM = 1.5e11; // about 1000 AU

// Moments of the trip, in its `phase` (0 = jump, 0.3 = starts braking, 1 = arrival). The approach now takes up most
// of the second half, so the effects clear early to leave it in plain view.
export const STREAKS_FADE = [0.3, 0.5]; // star streaks die away between these
export const DROP_OUT_AT = 0.38; // leaving hyperspace
const APPROACH_FROM = 0.5; // the destination is visibly growing from here

const smooth = (x, a, b) => THREE.MathUtils.smoothstep(x, a, b);
const tmp = new THREE.Vector3();

export class Drive {
  constructor(ship) {
    this.ship = ship;
    this.state = 'idle'; // idle | aligning | charging | jump
    this.charge = 0; // 0..1 while charging
    this.progress = 0; // 0..1 along the trip, by the clock
    this.phase = 0; // 0..1 along the trip, by what the ship is doing: 0.3 is where it stops speeding up
    this.warp = 0; // streak strength for the renderer
    this.tunnel = 0; // tunnel opacity for the renderer
    this.flash = 0;
    this.alignAngle = null; // radians between the nose and the destination
    this.interstellar = false;
    this.notice = '';
    this._noticeTime = 0;
    this._dropped = false;
  }

  get busy() {
    return this.state !== 'idle';
  }

  get aligned() {
    return this.alignAngle !== null && this.alignAngle < ALIGN_TOLERANCE * 2;
  }

  /** True when the ship is already parked at its selected destination. */
  get atDestination() {
    const target = this.ship.target;
    if (!target || this.busy) return false;
    const arrive = arrivalDistance(target);
    // A body that names the side trips arrive on (our own galaxy, which the
    // ship starts inside) counts as reached only near that arrival point.
    if (target.arriveDir) {
      return this.ship.worldPos(tmp).sub(target.pos).addScaledVector(target.arriveDir, -arrive).length() < arrive * 0.5;
    }
    return this.ship.distanceTo(target) < arrive * 1.5;
  }

  say(text) {
    this.notice = text;
    this._noticeTime = 2.5;
  }

  engage() {
    const ship = this.ship;
    const target = ship.target;
    if (this.busy) return false;
    if (!target) { this.say('Select a destination first'); return false; }
    if (this.atDestination) {
      this.say('Already at destination');
      return false;
    }
    this.interstellar = ship.distanceTo(target) > INTERSTELLAR_KM;
    this.state = 'aligning';
    this.charge = 0;
    this.progress = 0;
    this.phase = 0;
    ship.inputLocked = true;
    ship.settle = null;
    ship.vel.set(0, 0, 0);
    return true;
  }

  cancel() {
    if (!this.busy) return;
    this.ship.cancelAutopilot();
    this._finish();
    this.say('Drive disengaged');
  }

  _finish() {
    this.state = 'idle';
    this.charge = 0;
    this.progress = 0;
    this.phase = 0;
    this.ship.inputLocked = false;
  }

  update(dt) {
    const ship = this.ship;
    const target = ship.target;
    if (this._noticeTime > 0) {
      this._noticeTime -= dt;
      if (this._noticeTime <= 0) this.notice = '';
    }
    if (this.busy && !target) this._finish();
    this.alignAngle = target ? ship.angleTo(target) : null;

    let warpGoal = 0;
    let tunnelGoal = 0;
    switch (this.state) {
      case 'aligning':
        ship.lookAtBody(target, 1 - Math.exp(-dt * 1.1)); // a slow, deliberate turn (was 2.2)
        if (this.alignAngle < ALIGN_TOLERANCE) this.state = 'charging';
        break;

      case 'charging':
        ship.lookAtBody(target, 1 - Math.exp(-dt * 6));
        this.charge = Math.min(1, this.charge + dt / CHARGE_TIME);
        warpGoal = this.charge * this.charge * 0.22; // the stars start to stretch
        if (this.charge >= 1) {
          ship.goTo(target);
          this.state = 'jump';
          this.flash = 1;
          this._dropped = false;
        }
        break;

      case 'jump': {
        const a = ship.auto;
        if (!a) { this._finish(); break; }
        const tau = a.t / a.T;
        this.progress = tau;
        // The effects are timed by what the ship is doing, not by the clock:
        // the moment it stops speeding up and starts braking comes at a third
        // of a trip between planets but at two thirds or more of a trip to a
        // nebula or galaxy. `phase` puts that moment at 0.3 for every trip.
        const phase = tau < a.tauM ? (0.3 * tau) / a.tauM : 0.3 + (0.7 * (tau - a.tauM)) / (1 - a.tauM);
        this.phase = phase;
        // Streaks build up as the ship leaves and clear well before arrival,
        // so the destination is seen growing while the ship brakes.
        warpGoal = smooth(phase, 0.0, 0.08) * (1 - smooth(phase, STREAKS_FADE[0], STREAKS_FADE[1]));
        if (this.interstellar) {
          tunnelGoal = smooth(phase, 0.04, 0.1) * (1 - smooth(phase, DROP_OUT_AT - 0.02, DROP_OUT_AT + 0.03));
          if (phase > DROP_OUT_AT && !this._dropped) { this.flash = 0.9; this._dropped = true; }
        }
        break;
      }
      default:
        break;
    }

    this.warp += (warpGoal - this.warp) * Math.min(1, dt * 5);
    this.tunnel = tunnelGoal;
    this.flash = Math.max(0, this.flash - dt * 1.5);
  }

  /** Short status line for the HUD. */
  get status() {
    if (this.notice) return this.notice.toUpperCase();
    switch (this.state) {
      case 'aligning': return 'ALIGNING TO DESTINATION';
      case 'charging': return 'DRIVE CHARGING';
      case 'jump':
        if (this.phase > APPROACH_FROM) return 'APPROACH · DECELERATING';
        if (this.interstellar) return this.phase < DROP_OUT_AT ? 'HYPERSPACE' : 'DROPPING OUT';
        return 'CRUISE';
      default:
        if (!this.ship.target) return 'NO DESTINATION';
        return this.atDestination ? 'AT DESTINATION' : 'DESTINATION LOCKED';
    }
  }
}
