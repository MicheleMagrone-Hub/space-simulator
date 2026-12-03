// Nebulae as travel destinations: real sky position and distance, each shown as
// its photograph (see photoFrame.js and render/photoCloud.js).
import * as THREE from 'three';
import catalog from './data/nebulae.json';
import { photoFields } from './photoFrame.js';

// Forty well-known nebulae with measured positions, distances and sizes
// (sources per object in tools/build_nebulae.py).
export const NEBULA_CATALOG = catalog.filter((entry) => entry.frame);

export function makeNebulaBody(entry) {
  const picture = photoFields(entry.frame, entry.distanceLy);
  return {
    id: entry.id,
    name: entry.name,
    kind: 'nebula',
    cloud: true, // a patch of light you can fly through, not a solid body
    nebulaType: entry.type,
    entry, // the catalogue entry, for the information card
    textureDir: 'nebulae',
    image: entry.image,
    thumbRect: entry.thumbRect,
    distanceLy: entry.distanceLy,
    sizeLy: entry.sizeLy,
    color: [0.9, 0.6, 0.75],
    ...picture,
    frameRadius: picture.radius * 3,
    quat: new THREE.Quaternion(),
    north: picture.photoUp.clone(),
    rel: new THREE.Vector3(),
    discPx: 0,
  };
}
