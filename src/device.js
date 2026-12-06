// What kind of device the page runs on, and the limits that follow from it.
//
// Phones and tablets (a finger as the main pointer) get touch controls and
// smaller pictures: a single 8192-pixel map takes about 170 MB of graphics
// memory once loaded, enough to make a phone browser reload the page.
import * as THREE from 'three';

/** A finger is the main pointer: a phone or a tablet. */
export const TOUCH = window.matchMedia('(pointer: coarse)').matches;

/** A VR headset's own browser (Meta Quest, Pico, Wolvic): a phone's graphics chip. */
export const HEADSET = /OculusBrowser|Quest|Pico|Wolvic/i.test(navigator.userAgent);

/** Keep graphics memory low (phones, tablets and headsets). */
export const LOW_MEMORY = TOUCH || HEADSET;

/** Largest side of a photograph (nebula, galaxy) on a low-memory device. */
const PHOTO_MAX = 2048;

// Maps wider than 4096 pixels, of which public/textures/small/ holds a copy
// 4096 pixels wide.
const HAS_SMALL = new Set([
  '8k_earth_clouds.jpg', '8k_earth_daymap.jpg', '8k_earth_nightmap.jpg', '8k_mars.jpg',
  '8k_moon.jpg', '8k_stars_milky_way.jpg', '8k_saturn_ring_alpha.png',
]);

/** Address of a map in public/textures/, the reduced copy on a low-memory device. */
export function textureUrl(name) {
  const dir = LOW_MEMORY && HAS_SMALL.has(name) ? 'textures/small/' : 'textures/';
  return `${import.meta.env.BASE_URL}${dir}${name}`;
}

/**
 * Load a photograph as a texture, reduced to PHOTO_MAX on a low-memory device.
 * Calls onLoad(texture) like THREE.TextureLoader.
 */
export function loadPhoto(url, onLoad, onError) {
  if (!LOW_MEMORY) {
    new THREE.TextureLoader().load(url, onLoad, undefined, onError);
    return;
  }
  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    const k = Math.min(1, PHOTO_MAX / Math.max(img.naturalWidth, img.naturalHeight));
    if (k === 1) {
      const tex = new THREE.Texture(img);
      tex.needsUpdate = true;
      onLoad(tex);
      return;
    }
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, c.width, c.height);
    img.src = ''; // let the full-size picture go
    const tex = new THREE.Texture(c);
    tex.needsUpdate = true;
    onLoad(tex);
  };
  img.onerror = onError ?? null;
  img.src = url;
}
