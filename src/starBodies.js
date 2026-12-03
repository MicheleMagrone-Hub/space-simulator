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
export function estimateRadiusKm(absMag, bv, temperature) {
  const T = temperature ?? temperatureFromBV(bv);
  const x = Math.log10(T) - 4;
  const bc = -8.499 * x ** 4 + 13.421 * x ** 3 - 8.131 * x * x - 3.901 * x - 0.438;
  const lum = Math.pow(10, 0.4 * (SUN_ABS_BOL_MAG - (absMag + bc)));
  const radii = Math.sqrt(lum) * (SUN_TEMP_K / T) ** 2;
  return THREE.MathUtils.clamp(radii, 0.008, 2000) * SUN_RADIUS_KM;
}

// Straight-line interpolation in a table of [x, value] rows sorted by x.
function lookup(table, x) {
  if (x <= table[0][0]) return table[0][1];
  for (let i = 1; i < table.length; i++) {
    if (x <= table[i][0]) {
      const [x0, y0] = table[i - 1];
      const [x1, y1] = table[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return table[table.length - 1][1];
}

// The colour index stops telling hot stars apart (every O and early B star has
// almost the same blue colour), so for those the temperature comes from the
// spectral type: [subclass counted from O0, K].
const HOT_STARS = [[5, 41000], [9, 33000], [10, 30000], [11, 25000], [12, 21000], [13, 18500], [15, 15500], [18, 12000]];
// Red dwarfs: molecular bands in their spectra throw the colour formulas off,
// so radius and temperature come from measured values along the main sequence
// (Pecaut & Mamajek): [absolute visual magnitude, radius in Suns, K].
const RED_DWARF_RADIUS = [[9, 0.59], [10.3, 0.45], [11.1, 0.36], [12.8, 0.27], [14.3, 0.2], [16.6, 0.14]];
const RED_DWARF_TEMP = [[9, 3850], [10.3, 3550], [11.1, 3400], [12.8, 3200], [14.3, 3050], [16.6, 2800]];

/** Temperature (K) and radius (km) of a catalogue star, by the method that suits its kind. */
function temperatureAndRadius(star, bv) {
  const spect = star.spect ?? '';
  if (/^(sd|d)?M/i.test(spect) || bv > 1.4) {
    if (star.absmag > 8) {
      return { temperature: lookup(RED_DWARF_TEMP, star.absmag), radius: lookup(RED_DWARF_RADIUS, star.absmag) * SUN_RADIUS_KM };
    }
  }
  const hot = /^([OB])(\d(?:\.\d)?)/.exec(spect);
  if (hot) {
    const sub = (hot[1] === 'O' ? 0 : 10) + Number(hot[2]);
    if (sub <= 18) {
      const temperature = lookup(HOT_STARS, sub);
      return { temperature, radius: estimateRadiusKm(star.absmag, bv, temperature) };
    }
  }
  return { temperature: temperatureFromBV(bv), radius: estimateRadiusKm(star.absmag, bv) };
}

let nextId = 0;

/** @param star entry of stars-named.json: { name, x, y, z, dist, mag, absmag, ci, spect } */
export function makeStarBody(star) {
  const bv = THREE.MathUtils.clamp(star.ci ?? 0.65, -0.4, 2.0);
  const { temperature, radius } = temperatureAndRadius(star, bv);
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
    temperature,
    spect: star.spect,
    star, // the catalogue entry, for the information card
    frameRadius: Math.max(1e10, radius * 30),
    pos,
    quat: new THREE.Quaternion(),
    north: new THREE.Vector3(0, 1, 0),
    rel: new THREE.Vector3(),
    discPx: 0,
  };
}
