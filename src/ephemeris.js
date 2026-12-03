// Real positions and orientations of the bodies for a given date,
// computed with astronomy-engine (VSOP87-based, arcminute-level accuracy).
import * as THREE from 'three';
import { Body, MakeTime, HelioVector, GeoMoon, JupiterMoons, RotationAxis } from 'astronomy-engine';
import { AU_KM, eqjToScene } from './constants.js';
import { moonPositionEqj } from './moonOrbits.js';
import moonData from './data/moon-elements.json';

const MOON_ELEMENTS = moonData.moons;
const moonPos = { x: 0, y: 0, z: 0 };
const moonNrm = { x: 0, y: 0, z: 0 };

const DEG = Math.PI / 180;
const tmp = new THREE.Vector3();
const n = new THREE.Vector3();
const q = new THREE.Vector3();
const m = new THREE.Vector3();
const p = new THREE.Vector3();
const nS = new THREE.Vector3();
const pS = new THREE.Vector3();
const zS = new THREE.Vector3();
const basis = new THREE.Matrix4();

/** Heliocentric position (scene frame, km) of a planet at a date. */
export function helioPosition(aeName, date, out) {
  const v = HelioVector(Body[aeName], date);
  return eqjToScene(v.x * AU_KM, v.y * AU_KM, v.z * AU_KM, out);
}

function setOrientation(body, north, prime) {
  // Local frame of every body mesh: +X = longitude 0, +Y = north pole,
  // -Z = longitude 90 E (this matches three.js sphere UVs for a standard
  // equirectangular map with longitude 0 at the image centre).
  zS.crossVectors(prime, north);
  basis.makeBasis(prime, north, zS);
  body.quat.setFromRotationMatrix(basis);
  body.north.copy(north);
}

export function updateEphemeris(bodies, byId, date) {
  const t = MakeTime(date);

  // --- positions ---
  for (const b of bodies) {
    if (b.id === 'sun') b.pos.set(0, 0, 0);
    else if (b.ae && !b.parent) helioPosition(b.ae, t, b.pos);
  }

  const gm = GeoMoon(t);
  eqjToScene(gm.x * AU_KM, gm.y * AU_KM, gm.z * AU_KM, tmp);
  byId.moon.pos.copy(byId.earth.pos).add(tmp);

  const jm = JupiterMoons(t);
  const jmList = jm.moon; // older API shape: array [io, europa, ganymede, callisto]
  const jmIndex = { io: 0, europa: 1, ganymede: 2, callisto: 3 };
  for (const b of bodies) {
    if (!b.jupiterMoon) continue;
    const s = jm[b.jupiterMoon] ?? jmList[jmIndex[b.jupiterMoon]];
    eqjToScene(s.x * AU_KM, s.y * AU_KM, s.z * AU_KM, tmp);
    b.pos.copy(byId.jupiter.pos).add(tmp);
  }

  // Other moons: mean orbital elements with precession (see moonOrbits.js).
  const jd = 2451545.0 + t.tt;
  for (const b of bodies) {
    if (!b.elements) continue;
    const parent = byId[b.parent];
    const el = MOON_ELEMENTS[b.id];
    if (!el) { b.pos.copy(parent.pos); continue; }
    moonPositionEqj(el, jd, moonPos, moonNrm);
    eqjToScene(moonPos.x, moonPos.y, moonPos.z, tmp);
    b.pos.copy(parent.pos).add(tmp);
    b.orbitNormal ??= new THREE.Vector3();
    eqjToScene(moonNrm.x, moonNrm.y, moonNrm.z, b.orbitNormal);
  }

  // --- orientations ---
  for (const b of bodies) {
    if (b.ae) {
      // IAU rotation model: pole direction + prime meridian angle W.
      const ax = RotationAxis(Body[b.ae], t);
      const a0 = ax.ra * 15 * DEG;
      const W = (ax.spin + (b.texOffset ?? 0)) * DEG;
      n.set(ax.north.x, ax.north.y, ax.north.z);
      q.set(-Math.sin(a0), Math.cos(a0), 0); // ascending node of the body equator on the EQJ equator
      m.crossVectors(n, q);
      p.copy(q).multiplyScalar(Math.cos(W)).addScaledVector(m, Math.sin(W));
      eqjToScene(n.x, n.y, n.z, nS);
      eqjToScene(p.x, p.y, p.z, pS);
      setOrientation(b, nS.normalize(), pS.normalize());
    }
  }
  for (const b of bodies) {
    if (b.ae || !b.parent) continue;
    // Tidally locked moon (unless it has a spin of its own, below): longitude 0
    // faces the parent. The pole is the orbit
    // normal when known (IAU "north" = the side north of the ecliptic, except
    // for the Pluto system, which uses the spin direction), else the parent's pole.
    const parent = byId[b.parent];
    if (b.orbitNormal) {
      nS.copy(b.orbitNormal);
      if (!b.poleSpin && nS.y < 0) nS.negate();
    } else {
      nS.copy(parent.north);
    }
    if (b.pole) {
      // A measured spin axis (right ascension, declination in degrees).
      const ra = b.pole[0] * DEG;
      const dec = b.pole[1] * DEG;
      eqjToScene(Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec), nS).normalize();
    }
    if (b.spinHours) {
      // Not tidally locked (distant or tumbling moons): it turns on its axis at
      // its own rate, whatever its orbit does. The rate and the axis are real;
      // which face points where at a given moment is not tracked.
      m.set(0, 1, 0);
      if (Math.abs(nS.y) > 0.99) m.set(1, 0, 0);
      pS.crossVectors(m, nS).normalize(); // a fixed direction in the body's equator
      m.crossVectors(nS, pS); // a quarter-turn ahead of it, anticlockwise seen from the north
      const turns = ((jd - 2451545.0) * 24) / b.spinHours;
      const angle = (turns - Math.floor(turns)) * 2 * Math.PI;
      pS.multiplyScalar(Math.cos(angle)).addScaledVector(m, Math.sin(angle)).normalize();
    } else {
      pS.copy(parent.pos).sub(b.pos);
      pS.addScaledVector(nS, -pS.dot(nS)).normalize();
    }
    setOrientation(b, nS, pS);
  }
}
