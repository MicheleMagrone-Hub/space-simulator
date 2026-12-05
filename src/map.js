// The 3D map: every object the simulator knows, at its real position, in a
// view you can spin and zoom from the scale of the inner planets out to
// thousands of light-years. Click anything to make it the destination.
//
// Map space is the same frame as the flight view (ecliptic-aligned), measured
// in parsecs and always drawn relative to a movable "focus" point, so it stays
// precise whether you are looking at Mercury's orbit or at the Orion Nebula.
import * as THREE from 'three';
import { PC_KM, LY_KM, AU_KM } from './constants.js';
import { formatDistance, typingInField } from './format.js';

const LY_PER_PC = PC_KM / LY_KM;
const MIN_RANGE = 3e-6; // parsecs: about 0.6 AU across
const MAX_RANGE = 2.5e8; // far enough to take in the farthest galaxy of the catalogue (about 600 million light-years)
const PLANETS_BELOW = 2.5e-3; // show planets and orbits when the view is smaller than this (pc)
const NEBULAE_BELOW = 1.2e5; // show nebulae when the view is smaller than this (pc)
const MAX_STAR_LABELS = 26;
const NEAREST_STAR_LABELS = 12;

const starVert = /* glsl */ `
attribute float absmag;
attribute vec3 starColor;
uniform vec3 uFocus;
uniform float uRange;
uniform float uPixelRatio;
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec3 rel = position - uFocus;
  float d = length(rel);
  // Only the neighbourhood of the focus is drawn, fading out with distance,
  // otherwise 110,000 stars pile up into a featureless blob.
  float fade = 1.0 - smoothstep(uRange * 1.3, uRange * 2.8, d);
  float lum = clamp((8.0 - absmag) / 12.0, 0.0, 1.0); // true brightness, not apparent
  // Zoomed far out, tens of thousands of stars overlap: each one is drawn
  // fainter and smaller so the cloud keeps its shape instead of burning white.
  float far = smoothstep(25.0, 450.0, uRange);
  float crowd = mix(1.0, 0.05, far);
  vAlpha = fade * (0.25 + 0.75 * lum) * crowd;
  vColor = starColor;
  gl_Position = projectionMatrix * viewMatrix * vec4(rel, 1.0);
  gl_PointSize = (1.6 + 5.5 * lum) * mix(1.0, 0.5, far) * uPixelRatio;
}`;

const starFrag = /* glsl */ `
varying vec3 vColor;
varying float vAlpha;
void main() {
  vec2 c = gl_PointCoord - 0.5;
  float r2 = dot(c, c) * 4.0;
  if (r2 > 1.0) discard;
  gl_FragColor = vec4(vColor, vAlpha * exp(-r2 * 3.5));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function rangeLabel(pc) {
  return formatDistance(pc * PC_KM);
}

/** A "nice" round distance (1, 2 or 5 times a power of ten) not above x. */
function niceBelow(x) {
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  const m = x / p;
  return (m >= 5 ? 5 : m >= 2 ? 2 : 1) * p;
}

export function createGalaxyMap({ renderer, bodies, ship, drive, orbitGroup, onPickStar, onPickBody }) {
  const layer = document.getElementById('mapLayer');
  const labelBox = document.getElementById('mapLabels');
  const info = document.getElementById('mapScale');
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x02040a);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.01, 1000);

  let open = false;
  const focus = new THREE.Vector3(); // parsecs, scene frame
  let range = 12; // parsecs: roughly the half-width of what is in view
  let rangeGoal = range; // where a zoom shortcut is taking it
  let lastMs = 0;
  let yaw = 0.6;
  let pitch = 0.5;
  let namedStars = [];
  let starPoints = null;

  // --- reference rings on the ecliptic plane through the focus ---
  const ringGeo = new THREE.BufferGeometry().setFromPoints(
    Array.from({ length: 129 }, (_, i) => new THREE.Vector3(Math.cos((i / 128) * Math.PI * 2), 0, Math.sin((i / 128) * Math.PI * 2))),
  );
  const rings = [0, 1].map((i) => {
    const line = new THREE.Line(ringGeo, new THREE.LineBasicMaterial({ color: 0x3d5a8a, transparent: true, opacity: i ? 0.55 : 0.3 }));
    scene.add(line);
    return line;
  });

  // --- planet orbits (same geometry as the flight view, rescaled to parsecs) ---
  const orbits = new THREE.Group();
  for (const src of orbitGroup.children) {
    orbits.add(new THREE.LineLoop(src.geometry, new THREE.LineBasicMaterial({ color: src.material.color, transparent: true, opacity: 0.55 })));
  }
  orbits.scale.setScalar(1 / PC_KM);
  scene.add(orbits);

  // --- thin stems from each labelled star down to the reference plane, and the course line ---
  const stemGeo = new THREE.BufferGeometry();
  stemGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_STAR_LABELS * 6), 3));
  const stems = new THREE.LineSegments(stemGeo, new THREE.LineBasicMaterial({ color: 0x33496e, transparent: true, opacity: 0.6 }));
  stems.frustumCulled = false;
  scene.add(stems);
  const courseGeo = new THREE.BufferGeometry();
  courseGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
  const course = new THREE.Line(courseGeo, new THREE.LineBasicMaterial({ color: 0x7dffb0, transparent: true, opacity: 0.85 }));
  course.frustumCulled = false;
  scene.add(course);

  function setStarGeometry(geometry) {
    starPoints = new THREE.Points(geometry, new THREE.ShaderMaterial({
      vertexShader: starVert,
      fragmentShader: starFrag,
      uniforms: {
        uFocus: { value: new THREE.Vector3() },
        uRange: { value: range },
        uPixelRatio: { value: renderer.getPixelRatio() },
      },
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthTest: false,
      depthWrite: false,
    }));
    starPoints.frustumCulled = false;
    scene.add(starPoints);
  }

  function setNamedStars(list) {
    namedStars = list.filter((s) => s._pc);
  }

  // --- markers: plain HTML elements placed over the 3D view ---
  const pool = [];
  let used = 0;
  function marker() {
    let el = pool[used];
    if (!el) {
      el = document.createElement('div');
      el.innerHTML = '<i></i><span></span>';
      // (The second click of a double-click only centres the view: it must not
      // also count as "click the locked destination again", which engages the drive.)
      el.addEventListener('click', (e) => { e.stopPropagation(); if (e.detail > 1) return; el._item?.pick?.(); });
      el.addEventListener('dblclick', (e) => { e.stopPropagation(); if (el._item) focus.copy(el._item.pos); });
      labelBox.appendChild(el);
      pool.push(el);
    }
    used++;
    return el;
  }

  const shipPc = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const proj = new THREE.Vector3();
  const items = [];

  function gatherItems() {
    items.length = 0;
    ship.worldPos(shipPc).multiplyScalar(1 / PC_KM);
    const showPlanets = range < PLANETS_BELOW;
    const target = ship.target;
    for (const b of bodies) {
      if (b.kind === 'star' && b.catalogStar) continue; // covered by the named-star list
      const isSun = b.id === 'sun';
      const isNebula = !!b.cloud;
      if (!isSun && !isNebula && (!showPlanets || b.parent)) continue;
      // Among the galaxies, our own galaxy's nebulae would all pile up on one spot.
      if (b.kind === 'nebula' && range > NEBULAE_BELOW) continue;
      const pos = new THREE.Vector3().copy(b.pos).multiplyScalar(1 / PC_KM);
      if (pos.distanceTo(focus) > range * 2.8 + (isNebula ? b.radius / PC_KM : 0)) continue;
      items.push({
        name: b.name, pos, kind: isNebula ? b.kind : isSun ? 'sun' : 'planet',
        color: b.color, radiusPc: isNebula ? b.radius / PC_KM : 0,
        selected: b === target, pick: () => onPickBody(b),
      });
    }
    // Named stars around the focus: the nearest dozen whatever their brightness
    // (so the Sun's faint neighbours such as Proxima Centauri and Barnard's Star
    // are there), then the most luminous of the rest.
    const near = [];
    for (const s of range > NEBULAE_BELOW ? [] : namedStars) {
      const d = s._pc.distanceTo(focus);
      if (d < range * 2.2) near.push([d, s]);
    }
    near.sort((a, b) => a[0] - b[0]);
    const chosen = near.slice(0, NEAREST_STAR_LABELS).map((e) => e[1]);
    const rest = near.slice(NEAREST_STAR_LABELS).map((e) => e[1]).sort((a, b) => a.absmag - b.absmag);
    chosen.push(...rest.slice(0, MAX_STAR_LABELS - chosen.length));
    for (const s of chosen) {
      items.push({
        name: s.name, pos: s._pc, kind: 'star', stem: true,
        selected: !!target && target.catalogStar && target.name === s.name, pick: () => onPickStar(s),
      });
    }
    items.push({ name: 'Ship', pos: shipPc.clone(), kind: 'ship', pick: null });
  }

  const RANK = { ship: 0, sun: 1, galaxy: 2, nebula: 2, planet: 3, star: 4 };
  const placed = [];

  function layout(width, height) {
    used = 0;
    let stemCount = 0;
    const stemPos = stemGeo.attributes.position;
    // Names are written in order of importance; a name that would land on top
    // of one already written is left out (its marker still shows).
    items.sort((a, b) => (a.selected ? -1 : RANK[a.kind]) - (b.selected ? -1 : RANK[b.kind]));
    placed.length = 0;
    for (const it of items) {
      proj.copy(it.pos).sub(focus).project(camera);
      if (proj.z > 1 || proj.z < -1) continue;
      const x = (proj.x * 0.5 + 0.5) * width;
      const y = (1 - (proj.y * 0.5 + 0.5)) * height;
      if (x < -60 || x > width + 60 || y < -40 || y > height + 40) continue;
      const el = marker();
      el._item = it;
      el.className = `mapItem ${it.kind}${it.selected ? ' selected' : ''}`;
      el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      // Where two names would overlap (a close pair of stars), the second goes
      // on the line below, the third below that
      // (or, failing that, the line above).
      const w = 14 + it.name.length * 6.3; // roughly how wide the name is drawn
      const clashes = (yy) => placed.some((p) => x < p.x + p.w && p.x < x + w && Math.abs(p.y - yy) < 12);
      const line = [0, 1, 2, -1].find((k) => !clashes(y + k * 13));
      const clash = line === undefined;
      if (!clash) placed.push({ x, y: y + line * 13, w });
      el.lastChild.textContent = clash ? '' : it.name;
      el.lastChild.style.top = line ? `${-8 + line * 13}px` : '';
      el.title = it.name;
      const dot = el.firstChild;
      if (it.kind === 'nebula' || it.kind === 'galaxy') {
        // Drawn at its true size once that is bigger than a dot.
        tmp.copy(it.pos).sub(focus).applyMatrix4(camera.matrixWorldInverse);
        const px = (it.radiusPc / Math.max(1e-12, -tmp.z)) / Math.tan((camera.fov * Math.PI) / 360) * (height / 2);
        const size = Math.max(12, Math.min(px * 2, 900));
        dot.style.width = dot.style.height = `${size.toFixed(0)}px`;
        dot.style.margin = `${(-size / 2).toFixed(0)}px 0 0 ${(-size / 2).toFixed(0)}px`;
        dot.style.background = ''; // a marker reused from a planet keeps that planet's colour otherwise
        // A big disc must not swallow the mouse: dragging over it still turns
        // the map, and what lies under it stays clickable (its name still selects it).
        dot.style.pointerEvents = size > 40 ? 'none' : '';
      } else {
        dot.style.width = dot.style.height = dot.style.margin = '';
        dot.style.pointerEvents = '';
        dot.style.background = it.kind === 'planet' ? `rgb(${it.color.map((c) => Math.round(c * 255)).join(',')})` : '';
      }
      if (it.stem && stemCount < MAX_STAR_LABELS) {
        const p = it.pos;
        stemPos.setXYZ(stemCount * 2, p.x - focus.x, p.y - focus.y, p.z - focus.z);
        stemPos.setXYZ(stemCount * 2 + 1, p.x - focus.x, 0, p.z - focus.z);
        stemCount++;
      }
    }
    for (let i = used; i < pool.length; i++) pool[i].className = 'mapItem hidden';
    stemGeo.setDrawRange(0, stemCount * 2);
    stemPos.needsUpdate = true;
  }

  function update(width, height) {
    if (!open) return;
    if (drive.busy) { setOpen(false); return; } // watch the jump, not the map

    // Glide towards the scale a zoom shortcut asked for (evenly in powers of ten).
    const now = performance.now();
    const dt = Math.min(0.1, (now - lastMs) / 1000);
    lastMs = now;
    // Keys move the centre of the view: W/S away and back, A/D sideways (both
    // level with the reference plane), R/F up and down. The pace follows the
    // zoom, so a second of travel is always about the width of the view.
    const ahead = (held.has('KeyW') ? 1 : 0) - (held.has('KeyS') ? 1 : 0);
    const aside = (held.has('KeyD') ? 1 : 0) - (held.has('KeyA') ? 1 : 0);
    const above = (held.has('KeyR') ? 1 : 0) - (held.has('KeyF') ? 1 : 0);
    if (ahead || aside || above) {
      const step = range * 1.1 * dt;
      focus.x += (-Math.sin(yaw) * ahead + Math.cos(yaw) * aside) * step;
      focus.z += (-Math.cos(yaw) * ahead - Math.sin(yaw) * aside) * step;
      focus.y += above * step;
    }
    if (Math.abs(Math.log(rangeGoal / range)) > 0.002) {
      range *= Math.pow(rangeGoal / range, 1 - Math.exp(-dt * 4));
    } else {
      range = rangeGoal;
    }

    camera.aspect = width / height;
    camera.near = range * 0.02;
    camera.far = range * 80;
    camera.updateProjectionMatrix();
    const dist = range * 2.4;
    camera.position.set(
      dist * Math.cos(pitch) * Math.sin(yaw),
      dist * Math.sin(pitch),
      dist * Math.cos(pitch) * Math.cos(yaw),
    );
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();

    if (starPoints) {
      starPoints.material.uniforms.uFocus.value.copy(focus);
      starPoints.material.uniforms.uRange.value = range;
    }
    // Two rings at round distances, sized to the current zoom.
    const outer = niceBelow(range * LY_PER_PC * 1.2) / LY_PER_PC;
    rings[1].scale.setScalar(outer);
    rings[0].scale.setScalar(outer / 2);

    orbits.visible = range < PLANETS_BELOW;
    orbits.position.copy(focus).negate(); // the Sun sits at the map origin

    gatherItems();
    layout(width, height);

    const cp = courseGeo.attributes.position;
    const target = ship.target;
    course.visible = !!target;
    if (target) {
      tmp.copy(target.pos).multiplyScalar(1 / PC_KM).sub(focus);
      cp.setXYZ(0, shipPc.x - focus.x, shipPc.y - focus.y, shipPc.z - focus.z);
      cp.setXYZ(1, tmp.x, tmp.y, tmp.z);
      cp.needsUpdate = true;
    }

    const ringText = rangeLabel(outer);
    info.textContent = target
      ? `Rings: ${rangeLabel(outer / 2)} and ${ringText} · Destination: ${target.name}, ${formatDistance(ship.distanceTo(target))}`
      : `Rings: ${rangeLabel(outer / 2)} and ${ringText} from the centre of the view`;
  }

  function render() {
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
  }

  function focusOn(what) {
    if (what === 'ship') ship.worldPos(focus).multiplyScalar(1 / PC_KM);
    else if (what === 'sun') focus.set(0, 0, 0);
    else if (what === 'target' && ship.target) focus.copy(ship.target.pos).multiplyScalar(1 / PC_KM);
  }

  function setOpen(on) {
    if (on === open) return;
    open = on;
    held.clear();
    document.body.classList.toggle('map-open', open);
    if (open) {
      focusOn('ship');
      // Start at a scale that shows something: the planets when in the solar
      // system, the neighbouring stars when out between them.
      const sunDistPc = focus.length();
      // ... and out between the galaxies, enough to show the way home.
      rangeGoal = range = Math.min(MAX_RANGE, sunDistPc < 3e-4 ? Math.max(sunDistPc * 1.6, 12 * AU_KM / PC_KM) : sunDistPc < 3e4 ? 8 : sunDistPc * 0.7);
    }
  }

  // --- keys: move the centre of the view (the ship itself is on hold) ---
  const held = new Set();
  const MOVE_KEYS = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyR', 'KeyF']);
  window.addEventListener('keydown', (e) => {
    if (open && MOVE_KEYS.has(e.code) && !typingInField(e)) held.add(e.code);
  });
  window.addEventListener('keyup', (e) => held.delete(e.code));
  window.addEventListener('blur', () => held.clear());

  // --- mouse: drag to turn, wheel to zoom ---
  // --- fingers: one drags to turn, two pinch to zoom and slide to move ---
  let dragging = false;
  const fingers = new Map(); // pointer id -> last position
  let pair = null; // spread and midpoint of two fingers, last time they moved
  const measurePair = () => {
    const [a, b] = [...fingers.values()];
    return { spread: Math.hypot(b.x - a.x, b.y - a.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  const turnView = (dx, dy) => {
    yaw -= dx * 0.005;
    pitch = THREE.MathUtils.clamp(pitch + dy * 0.005, -1.5, 1.5);
  };
  layer.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.mapItem, .panel')) return;
    if (e.pointerType === 'touch') {
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      layer.setPointerCapture(e.pointerId);
      pair = fingers.size === 2 ? measurePair() : null;
      return;
    }
    if (e.button !== 0) return;
    dragging = true;
    layer.setPointerCapture(e.pointerId);
  });
  const lift = (e) => {
    if (layer.hasPointerCapture(e.pointerId)) layer.releasePointerCapture(e.pointerId);
    if (e.pointerType === 'touch') {
      fingers.delete(e.pointerId);
      pair = fingers.size === 2 ? measurePair() : null;
    } else {
      dragging = false;
    }
  };
  layer.addEventListener('pointerup', lift);
  layer.addEventListener('pointercancel', lift);
  layer.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') {
      const p = fingers.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      p.x = e.clientX;
      p.y = e.clientY;
      if (fingers.size === 1) turnView(dx, dy);
      else if (fingers.size === 2 && pair) {
        const now = measurePair();
        if (now.spread > 0 && pair.spread > 0) {
          rangeGoal = range = THREE.MathUtils.clamp(range * (pair.spread / now.spread), MIN_RANGE, MAX_RANGE);
        }
        // Slide the plane with the fingers: what was under them stays under them
        // (near enough: measured at the centre of the view).
        const perPx = (range * 2.4 * 2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, layer.clientHeight);
        const mx = (now.x - pair.x) * perPx;
        const my = (now.y - pair.y) * perPx;
        focus.x += -Math.cos(yaw) * mx - Math.sin(yaw) * my;
        focus.z += Math.sin(yaw) * mx - Math.cos(yaw) * my;
        pair = now;
      }
      return;
    }
    if (!dragging) return;
    turnView(e.movementX, e.movementY);
  });
  layer.addEventListener('wheel', (e) => {
    e.preventDefault();
    rangeGoal = range = THREE.MathUtils.clamp(range * Math.pow(1.18, e.deltaY / 100), MIN_RANGE, MAX_RANGE);
  }, { passive: false });
  layer.addEventListener('contextmenu', (e) => e.preventDefault());

  document.getElementById('mapFocusShip').addEventListener('click', () => focusOn('ship'));
  document.getElementById('mapFocusSun').addEventListener('click', () => focusOn('sun'));
  document.getElementById('mapFocusTarget').addEventListener('click', () => focusOn('target'));
  document.getElementById('mapClose').addEventListener('click', () => setOpen(false));
  // Zoom shortcuts: jump straight out to a larger scale (or back in) without
  // turning the wheel through twelve powers of ten.
  for (const btn of document.querySelectorAll('#mapZoom button')) {
    btn.addEventListener('click', () => {
      rangeGoal = Number(btn.dataset.range);
      if (btn.dataset.sun) focusOn('sun');
    });
  }

  return {
    get open() { return open; },
    toggle: () => setOpen(!open),
    close: () => setOpen(false),
    setStarGeometry,
    setNamedStars,
    update,
    render,
    /** Follow a change in the drawing resolution (the stars keep their size). */
    setPixelRatio(pr) { if (starPoints) starPoints.material.uniforms.uPixelRatio.value = pr; },
  };
}
