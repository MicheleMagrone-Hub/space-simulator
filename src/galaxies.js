// Galaxies as travel destinations: real sky position and distance, each shown
// as its photograph (see photoFrame.js and render/photoCloud.js). Our own
// galaxy, seen from outside, is the exception: an artist's map laid on a disc.
import * as THREE from 'three';
import { LY_KM, eqjToScene } from './constants.js';
import catalog from './data/galaxies.json';
import { photoFields, skyAxes, toScene } from './photoFrame.js';

export const GALAXY_CATALOG = catalog.galaxies.filter((entry) => entry.frame);
export const MILKY_WAY = catalog.milkyWay;

const DEG = Math.PI / 180;

const quatFrom = (x, y, z) => new THREE.Quaternion().setFromRotationMatrix(
  new THREE.Matrix4().makeBasis(toScene(x), toScene(y), toScene(z)),
);

export function makeGalaxyBody(entry) {
  const picture = photoFields(entry.frame, entry.distanceLy);
  return {
    id: entry.id,
    name: entry.name,
    kind: 'galaxy',
    cloud: true, // a patch of light you can fly through, not a solid body
    galaxyType: entry.type,
    entry, // the catalogue entry, for the information card
    textureDir: 'galaxies',
    image: entry.image,
    thumbRect: entry.thumbRect,
    inPanorama: !!entry.inPanorama,
    companionOf: entry.companionOf ?? null,
    distanceLy: entry.distanceLy,
    sizeLy: entry.sizeLy,
    color: [0.8, 0.85, 1.0],
    ...picture,
    frameRadius: picture.radius * 3,
    quat: new THREE.Quaternion(),
    north: picture.photoUp.clone(),
    rel: new THREE.Vector3(),
    discPx: 0,
  };
}

/**
 * Our own galaxy, for when the ship has left it. The picture is an artist's
 * map of the Milky Way seen from above its north pole (nobody has been out
 * there to photograph it). It is placed by three real things: the galactic
 * centre, the direction of the galactic north pole, and where the Sun sits
 * in the map.
 */
export function makeMilkyWayBody(mw) {
  const centre = skyAxes(mw.centreRaDeg, mw.centreDecDeg).dir;
  const pole = skyAxes(mw.poleRaDeg, mw.poleDecDeg).dir;
  const distKm = mw.centreDistanceLy * LY_KM;
  // From the centre towards the Sun, flattened into the galactic plane.
  const toSun = centre.clone().negate().addScaledVector(pole, centre.dot(pole)).normalize();
  // In the map the Sun lies at this angle from the centre (anticlockwise from
  // the picture's right): turn the picture's axes until that holds.
  const a = mw.sunAngleDeg * DEG;
  const side = new THREE.Vector3().crossVectors(pole, toSun); // a quarter-turn anticlockwise of toSun, seen from the north
  const right = toSun.clone().multiplyScalar(Math.cos(a)).addScaledVector(side, -Math.sin(a));
  const top = toSun.clone().multiplyScalar(Math.sin(a)).addScaledVector(side, Math.cos(a));
  const quat = quatFrom(right, top, pole);
  const radius = (mw.spanLy / 2) * LY_KM;
  return {
    id: 'milky-way',
    name: 'Milky Way',
    kind: 'galaxy',
    cloud: true,
    nebulaType: 'galaxy',
    galaxyType: 'barred spiral',
    entry: mw,
    disc: true,
    dust: 0,
    textureDir: 'galaxies',
    image: mw.image ?? null,
    thumbRect: mw.thumbRect ?? null,
    detailPx: mw.detailPx ?? null,
    pictureExtent: mw.extent ?? 1,
    pictureReach: 0.1,
    isMilkyWay: true,
    fade: 0, // invisible from inside; main.js brings it up as the ship leaves
    distanceLy: mw.centreDistanceLy,
    // The map itself, without the dark margin the texture leaves round it.
    sizeLy: Math.round(mw.spanLy * (mw.extent ?? 1)),
    radius,
    color: [1.0, 0.92, 0.8],
    // Not a reference frame: the Sun is inside it, and positions near the Sun
    // must stay measured from the Sun to keep their precision.
    frameRadius: Infinity,
    arrive: 2.0,
    arriveDir: toScene(pole), // come in over the north side, where the map was drawn from
    pos: eqjToScene(centre.x * distKm, centre.y * distKm, centre.z * distKm, new THREE.Vector3()),
    quat,
    north: new THREE.Vector3(0, 1, 0).applyQuaternion(quat),
    rel: new THREE.Vector3(),
    discPx: 0,
  };
}
