// Turns a catalogue star into a body the ship can travel to: a real position
// plus a size and colour estimated from its brightness and colour index.
import * as THREE from 'three';
import { PC_KM } from './constants.js';
import { bvToRgb } from './render/magnitude.js';
import { catalogScenePosition } from './render/stars.js';

const SUN_RADIUS_KM = 695700;
const SUN_TEMP_K = 5772;
const SUN_ABS_BOL_MAG = 4.74;

/** Effective temperature (K) from the B-V colour index (Ballesteros 2012). */
export function temperatureFromBV(bv) {
  return 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62));
}

/**
 * Radius in km from absolute visual magnitude and colour: luminosity (with a
 * bolometric correction, Reed 1998) and temperature give the size through the
 * Stefan-Boltzmann law. Good to a few tens of percent for ordinary stars.
 */
export function estimateRadiusKm(absMag, bv) {
  const T = temperatureFromBV(bv);
  const x = Math.log10(T) - 4;
  const bc = -8.499 * x ** 4 + 13.421 * x ** 3 - 8.131 * x * x - 3.901 * x - 0.438;
  const lum = Math.pow(10, 0.4 * (SUN_ABS_BOL_MAG - (absMag + bc)));
  const radii = Math.sqrt(lum) * (SUN_TEMP_K / T) ** 2;
  return THREE.MathUtils.clamp(radii, 0.008, 2000) * SUN_RADIUS_KM;
}

let nextId = 0;

/** @param star entry of stars-named.json: { name, x, y, z, dist, mag, absmag, ci, spect } */
export function makeStarBody(star) {
  const bv = THREE.MathUtils.clamp(star.ci ?? 0.65, -0.4, 2.0);
  const radius = estimateRadiusKm(star.absmag, bv);
  // Real star colours are pale; push them apart a little so a red giant reads
  // as orange and a hot star as blue-white once it fills the screen.
  const rgb = bvToRgb(bv);
  const mean = (rgb[0] + rgb[1] + rgb[2]) / 3;
  const color = rgb.map((c) => THREE.MathUtils.clamp(mean + (c - mean) * 1.4, 0.05, 1));
  const pos = catalogScenePosition(star.x, star.y, star.z, new THREE.Vector3()).multiplyScalar(PC_KM);
  return {
    id: `star-${nextId++}`,
    name: star.name,
    kind: 'star',
    catalogStar: true, // already drawn as a point by the star field
    radius,
    flattening: 0,
    color,
    albedo: 1,
    absMag: star.absmag,
    temperature: temperatureFromBV(bv),
    spect: star.spect,
    frameRadius: Math.max(1e10, radius * 30),
    arrive: 5,
    pos,
    quat: new THREE.Quaternion(),
    north: new THREE.Vector3(0, 1, 0),
    rel: new THREE.Vector3(),
    discPx: 0,
  };
}
