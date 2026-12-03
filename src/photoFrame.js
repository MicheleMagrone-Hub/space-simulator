// Where a photograph of a nebula or galaxy sits in space.
//
// The game shows these objects as their photograph, whole and flat: a picture
// hanging in space at the object's real distance, covering exactly the patch
// of sky the photograph covers, turned the way the photograph is turned on
// the sky. This module turns the photograph's published placement (centre,
// field of view, orientation) into that position, size and orientation.
import * as THREE from 'three';
import { LY_KM, eqjToScene } from './constants.js';

const DEG = Math.PI / 180;

/** Unit vectors at a sky position (equatorial J2000): outward, north, east. */
export function skyAxes(raDeg, decDeg) {
  const ra = raDeg * DEG;
  const dec = decDeg * DEG;
  return {
    dir: new THREE.Vector3(Math.cos(dec) * Math.cos(ra), Math.cos(dec) * Math.sin(ra), Math.sin(dec)),
    north: new THREE.Vector3(-Math.sin(dec) * Math.cos(ra), -Math.sin(dec) * Math.sin(ra), Math.cos(dec)),
    east: new THREE.Vector3(-Math.sin(ra), Math.cos(ra), 0),
  };
}

export const toScene = (e) => eqjToScene(e.x, e.y, e.z, new THREE.Vector3()).normalize();

/**
 * Body fields for an object drawn as its photograph.
 * @param frame { fovArcmin: [w, h], centreRaDeg, centreDecDeg, northAngleDeg, detailPx, dark }
 *   northAngleDeg: how far celestial north is turned clockwise from the picture's top.
 */
export function photoFields(frame, distanceLy) {
  const { dir, north, east } = skyAxes(frame.centreRaDeg, frame.centreDecDeg);
  const a = frame.northAngleDeg * DEG;
  // On the sky, looking out from the Sun: east is to the left of north.
  const right = east.clone().multiplyScalar(-Math.cos(a)).addScaledVector(north, Math.sin(a));
  const up = east.clone().multiplyScalar(Math.sin(a)).addScaledVector(north, Math.cos(a));
  const distKm = distanceLy * LY_KM;
  const width = 2 * distKm * Math.tan((frame.fovArcmin[0] / 60) * DEG / 2);
  const height = 2 * distKm * Math.tan((frame.fovArcmin[1] / 60) * DEG / 2);
  return {
    photo: true,
    pos: eqjToScene(dir.x * distKm, dir.y * distKm, dir.z * distKm, new THREE.Vector3()),
    photoW: width, // km
    photoH: height,
    photoRight: toScene(right),
    photoUp: toScene(up),
    photoPx: frame.detailPx ?? null, // real picture detail across its width
    dark: !!frame.dark,
    edgeLight: frame.edgeLight ?? 0.5, // how bright the picture still is at its border, 0..1
    radius: Math.hypot(width, height) / 2, // reaches the corners
  };
}
