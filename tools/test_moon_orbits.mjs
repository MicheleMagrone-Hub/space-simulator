// Checks the JavaScript moon model against JPL Horizons reference vectors.
// Usage: node tools/test_moon_orbits.mjs <elements.json> <reference_vectors.json>
import { readFileSync } from 'node:fs';
import { moonPositionEqj } from '../src/moonOrbits.js';

const [elementsPath, refPath] = process.argv.slice(2);
if (!elementsPath || !refPath) {
  console.error('usage: node tools/test_moon_orbits.mjs <elements.json> <reference_vectors.json>');
  process.exit(2);
}
const elements = JSON.parse(readFileSync(elementsPath, 'utf8')).moons;
const reference = JSON.parse(readFileSync(refPath, 'utf8'));

let worst = 0;
const pos = {};
console.log('moon        max angle (deg)   max distance error (km)   samples');
for (const [id, samples] of Object.entries(reference)) {
  const el = elements[id];
  if (!el) { console.log(`${id.padEnd(12)}NO ELEMENTS`); worst = Infinity; continue; }
  let maxAngle = 0;
  let maxDist = 0;
  for (const s of samples) {
    moonPositionEqj(el, s.jd, pos, null);
    const rm = Math.hypot(pos.x, pos.y, pos.z);
    const rt = Math.hypot(s.x, s.y, s.z);
    const cos = (pos.x * s.x + pos.y * s.y + pos.z * s.z) / (rm * rt);
    maxAngle = Math.max(maxAngle, (Math.acos(Math.min(1, Math.max(-1, cos))) * 180) / Math.PI);
    maxDist = Math.max(maxDist, Math.abs(rm - rt));
  }
  worst = Math.max(worst, maxAngle);
  console.log(`${id.padEnd(12)}${maxAngle.toFixed(3).padStart(10)}${maxDist.toFixed(0).padStart(24)}${String(samples.length).padStart(14)}`);
}
console.log(`\nworst angular error: ${worst.toFixed(3)} deg`);
process.exit(worst < 1.5 ? 0 : 1);
