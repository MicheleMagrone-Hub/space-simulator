// HUD, destination list, time controls and the floating body labels.
import * as THREE from 'three';
import { TOUCH } from './device.js';
import { formatDistance, formatSpeed, formatSpeedShort, formatDate, typingInField } from './format.js';
import { MIN_SPEED, MAX_SPEED } from './ship.js';
import { describeBody } from './info.js';
import { PC_KM, LY_KM } from './constants.js';
import { catalogScenePosition } from './render/stars.js';

const $ = (id) => document.getElementById(id);

const TIME_RATES = [
  { label: 'Pause', rate: 0 },
  { label: 'Real time', rate: 1 },
  { label: '5 min/s', rate: 300 },
  { label: '1 hour/s', rate: 3600 },
  { label: '1 day/s', rate: 86400 },
  { label: '1 month/s', rate: 86400 * 30 },
];

export function createUI({ bodies, byId, ship, drive, sim, toggles, audio }) {
  // Distances are quoted to a planet's or star's surface, but to the centre of
  // a nebula or galaxy (which is what its catalogued distance means).
  const surfaceOf = (b) => (b.cloud ? 0 : b.radius);

  // Clicking a destination locks it; clicking the locked one again engages the drive.
  function pick(b) {
    if (drive.busy) return;
    if (ship.target === b) drive.engage();
    else ship.selectTarget(b);
  }
  $('engage').addEventListener('click', () => drive.engage());

  // --- destinations ---
  const list = $('destList');
  // Planets get a full-width row; their moons sit underneath as compact chips.
  const moonBoxes = {};
  for (const b of bodies) {
    const row = document.createElement('button');
    row.textContent = b.name;
    row.addEventListener('click', () => pick(b));
    if (b.cloud) {
      row.className = 'dest starRow';
      row.innerHTML = '<span></span><span class="ly"></span>';
      row.firstChild.textContent = b.name;
      row.lastChild.textContent = b.distanceLy >= 1e6
        ? `${(b.distanceLy / 1e6).toLocaleString('en-GB', { maximumSignificantDigits: 3 })} million ly`
        : `${Math.round(b.distanceLy).toLocaleString('en-GB')} ly`;
      $(b.kind === 'galaxy' ? 'galaxyList' : 'nebulaList').appendChild(row);
    } else if (b.parent && moonBoxes[b.parent]) {
      row.className = 'dest moon';
      moonBoxes[b.parent].appendChild(row);
    } else {
      row.className = 'dest';
      list.appendChild(row);
      const box = document.createElement('div');
      box.className = 'moons';
      list.appendChild(box);
      moonBoxes[b.id] = box;
    }
    b._row = row;
  }

  const travel = $('travelTime');
  travel.value = String(ship.travelTime);
  travel.addEventListener('change', () => { ship.travelTime = Number(travel.value); });

  // --- speed slider (logarithmic) ---
  const speed = $('speed');
  speed.min = String(Math.log10(MIN_SPEED));
  speed.max = String(Math.log10(MAX_SPEED));
  const showSpeed = (v) => {
    speed.value = String(Math.log10(v));
    $('speedLabel').textContent = formatSpeed(v);
  };
  speed.addEventListener('input', () => ship.setMaxSpeed(Math.pow(10, Number(speed.value))));
  ship.onSpeedChange = showSpeed;
  showSpeed(ship.maxSpeed);

  // --- time controls ---
  const rates = $('rates');
  const rateButtons = TIME_RATES.map((r) => {
    const btn = document.createElement('button');
    btn.textContent = r.label;
    btn.addEventListener('click', () => { sim.rate = r.rate; refreshRates(); });
    rates.appendChild(btn);
    return btn;
  });
  const now = document.createElement('button');
  now.textContent = 'Now';
  now.addEventListener('click', () => { sim.timeMs = Date.now(); sim.rate = 1; refreshRates(); });
  rates.appendChild(now);
  function refreshRates() {
    rateButtons.forEach((btn, i) => btn.classList.toggle('on', TIME_RATES[i].rate === sim.rate));
    // The current speed of time, shown under the clock on a phone.
    const r = TIME_RATES.find((x) => x.rate === sim.rate);
    $('rateNow').textContent = r ? (r.rate === 1 ? 'Time: real' : `Time: ${r.label}`) : '';
  }
  refreshRates();

  // --- toggles ---
  const bindToggle = (id, key, code) => {
    const el = $(id);
    el.checked = toggles[key];
    el.addEventListener('change', () => { toggles[key] = el.checked; });
    window.addEventListener('keydown', (e) => {
      if (e.code !== code || typingInField(e)) return;
      toggles[key] = !toggles[key];
      el.checked = toggles[key];
    });
  };
  bindToggle('tLabels', 'labels', 'KeyL');
  bindToggle('tOrbits', 'orbits', 'KeyO');

  // Sound on/off
  const soundBox = $('tSound');
  soundBox.checked = audio.enabled;
  const setSound = (on) => { soundBox.checked = on; audio.setEnabled(on); };
  soundBox.addEventListener('change', () => setSound(soundBox.checked));
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyM' && !typingInField(e)) setSound(!audio.enabled);
  });

  // --- information card for the locked destination ---
  const infoBox = $('tInfo');
  // On until the player turns it off (the choice is remembered). On a phone or
  // tablet it starts off: there it would cover the middle of the screen, the
  // very star just tapped.
  const savedInfo = localStorage.getItem('spacesim.info2');
  let infoOn = savedInfo ? savedInfo !== 'off' : !TOUCH;
  let infoBody = null;
  let infoLive = [];
  infoBox.checked = infoOn;
  const setInfo = (on) => {
    infoOn = on;
    infoBox.checked = on;
    localStorage.setItem('spacesim.info2', on ? 'on' : 'off');
    updateInfo();
  };
  infoBox.addEventListener('change', () => setInfo(infoBox.checked));
  $('infoClose').addEventListener('click', () => setInfo(false));
  $('infoBtn').addEventListener('click', () => setInfo(!infoOn));
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyI' && !typingInField(e)) setInfo(!infoOn);
  });
  function updateInfo() {
    // Out of the way while the drive is running: that is a moment to watch.
    const body = infoOn && !drive.busy ? ship.target : null;
    $('infoBtn').classList.toggle('on', infoOn);
    $('infoBtn').disabled = !ship.target;
    $('info').classList.toggle('show', !!body);
    if (body !== infoBody) {
      infoBody = body;
      infoLive = [];
      if (body) {
        const card = describeBody(body, { ship, byId });
        $('infoTitle').textContent = card.title;
        $('infoSub').textContent = card.subtitle;
        $('infoNote').textContent = card.note;
        // Its page in the catalogue (the catalogue lists the Sun's worlds, the
        // nebulae and the galaxies; a star's page is found by its name there).
        const section = body.cloud ? (body.kind === 'galaxy' ? 'galaxies' : 'nebulae') : body.catalogStar ? null : 'solar';
        const more = $('infoMore');
        more.hidden = !section;
        if (section) more.href = `./catalogue/index.html#${section}/${encodeURIComponent(body.id)}`;
        const box = $('infoRows');
        box.textContent = '';
        const addRow = (label, value) => {
          const row = document.createElement('div');
          row.appendChild(document.createElement('span')).textContent = label;
          const cell = row.appendChild(document.createElement('span'));
          cell.textContent = value;
          box.appendChild(row);
          return cell;
        };
        for (const [label, read] of card.live) infoLive.push([addRow(label, read()), read]);
        for (const [label, value] of card.rows) addRow(label, value);
      }
    }
    for (const [cell, read] of infoLive) cell.textContent = read();
  }

  // --- credits: hidden behind a small button ---
  $('creditsBtn').addEventListener('click', () => {
    const open = $('credits').classList.toggle('show');
    $('creditsBtn').classList.toggle('on', open);
  });
  window.addEventListener('sim:liveclouds', (e) => {
    $('creditClouds').textContent = e.detail.ok
      ? ' · Earth clouds: live, contains modified EUMETSAT data'
      : '';
  });

  // --- labels ---
  const layer = $('labels');
  function addBody(b) {
    const el = document.createElement('div');
    el.className = b.kind === 'star' ? 'label star' : b.cloud ? `label ${b.kind}` : 'label';
    el.textContent = b.name;
    el.addEventListener('click', () => pick(b));
    layer.appendChild(el);
    b._label = el;
  }
  function removeBody(b) {
    b._label?.remove();
    b._label = null;
  }
  for (const b of bodies) addBody(b);

  // --- stars: point at one in the sky to pick it, or search by name ---
  // (The same goes for the nebulae and galaxies too small on screen to carry
  // a name of their own.)
  // With a mouse, a named star lights up as the pointer passes over it and a
  // click locks it as the destination. With a finger there is no "passing
  // over": a tap on a star lights it up and locks it, and it stays lit (with its
  // constellation) until the next tap; a second tap on it starts the jump, as a
  // second click does.
  const canvas = $('view');
  const hoverEl = $('starHover');
  const pointer = { x: 0, y: 0, inside: false, downX: 0, downY: 0, moved: false, fingers: 0 };
  let navStars = [];
  let pickStar = null;
  let hovered = null;
  let tapped = null; // the star a finger last tapped (touch only)
  let tapAt = null; // a tap waiting to be looked at in the next frame
  let usingTouch = false;
  let constellationName = null; // (star) => name of its constellation, when its figure is being drawn
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'touch') {
      if ((e.buttons & 1) && Math.hypot(e.clientX - pointer.downX, e.clientY - pointer.downY) > 10) pointer.moved = true;
      return;
    }
    usingTouch = false;
    pointer.x = e.clientX;
    pointer.y = e.clientY;
    pointer.inside = true;
    if ((e.buttons & 1) && Math.hypot(e.clientX - pointer.downX, e.clientY - pointer.downY) > 5) pointer.moved = true;
  });
  canvas.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') pointer.inside = false; });
  canvas.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'touch') {
      usingTouch = true;
      pointer.inside = false;
      pointer.fingers++;
      if (pointer.fingers > 1) { pointer.moved = true; return; } // a pinch or a twist, not a tap
    }
    pointer.downX = e.clientX;
    pointer.downY = e.clientY;
    pointer.moved = false;
  });
  const fingerUp = (e) => { if (e.pointerType === 'touch') pointer.fingers = Math.max(0, pointer.fingers - 1); };
  canvas.addEventListener('pointercancel', (e) => { fingerUp(e); pointer.moved = true; });
  canvas.addEventListener('pointerup', (e) => {
    if (e.pointerType === 'touch') {
      fingerUp(e);
      if (!pointer.moved && !drive.busy) tapAt = { x: e.clientX, y: e.clientY };
      return;
    }
    // A click without dragging on a highlighted star locks it as the destination.
    if (e.button === 0 && !pointer.moved && hovered && !drive.busy) pickObject(hovered);
  });
  /** Lock a star or a nebula/galaxy as the destination (on the locked one: jump). */
  const pickObject = (o) => (o.cloud ? pick(o) : pickStar?.(o));

  const camPc = new THREE.Vector3();
  const starDir = new THREE.Vector3();
  const starView = new THREE.Vector3();
  const LY_PER_PC = 3.26156;
  const seenAt = { x: 0, y: 0, d: 0, km: 0 };

  /** Where star s is on screen (into seenAt); false if it is behind, too faint or hidden by a body. */
  function placeStar(s, camera, width, height, f) {
    starDir.copy(s._pc).sub(camPc);
    const d = starDir.length();
    if (d < 1e-5) return false; // the star we are parked at
    if (s.absmag + 5 * Math.log10(d) - 5 > 7.5) return false; // too faint to see from here
    starView.copy(starDir).applyQuaternion(invQ);
    if (starView.z >= 0) return false;
    seenAt.x = ((((starView.x / -starView.z) * f) / camera.aspect) * 0.5 + 0.5) * width;
    seenAt.y = (1 - ((starView.y / -starView.z) * f * 0.5 + 0.5)) * height;
    seenAt.d = d;
    seenAt.km = d * PC_KM;
    return true;
  }

  /**
   * Where a nebula or galaxy is on screen (into seenAt); false if it is
   * behind, not being drawn, or already big enough to show its own name.
   */
  function placeCloud(b, camera, width, height, f) {
    // (The locked destination always counts, so a second tap on it starts the jump.)
    if ((b.fade ?? 1) < 0.3 || (b._label?.style.display === 'block' && b !== ship.target)) return false;
    starView.copy(b.rel).applyQuaternion(invQ);
    if (starView.z >= 0) return false;
    seenAt.x = ((((starView.x / -starView.z) * f) / camera.aspect) * 0.5 + 0.5) * width;
    seenAt.y = (1 - ((starView.y / -starView.z) * f * 0.5 + 0.5)) * height;
    seenAt.d = 0;
    seenAt.km = b.rel.length();
    return true;
  }
  const place = (o, camera, width, height, f) => (o.cloud ? placeCloud(o, camera, width, height, f) : placeStar(o, camera, width, height, f));

  /** Not if a planet or the Sun is in the way. */
  function inPlainView(s) {
    if (s.cloud) starDir.copy(s.rel);
    else starDir.copy(s._pc).sub(camPc);
    for (const b of bodies) {
      if (b.cloud || b.star === s) continue; // (a locked star is also a body: it does not hide itself)
      const bd = b.rel.length();
      const angle = Math.atan2(cross.crossVectors(starDir, b.rel).length(), starDir.dot(b.rel));
      if (angle < Math.asin(Math.min(1, b.radius / bd))) return false;
    }
    return true;
  }

  /** The named star nearest to screen point (px, py), within `reach` pixels; brighter ones win ties. */
  function starAt(px, py, reach, camera, width, height, f) {
    let best = Infinity;
    let found = null;
    for (const s of navStars) {
      if (!placeStar(s, camera, width, height, f)) continue;
      const dist2 = (seenAt.x - px) ** 2 + (seenAt.y - py) ** 2;
      if (dist2 > reach * reach) continue;
      const mag = s.absmag + 5 * Math.log10(seenAt.d) - 5;
      const score = dist2 + Math.max(0, mag) * 8;
      if (score < best) { best = score; found = s; }
    }
    for (const b of bodies) {
      if (!b.cloud || !placeCloud(b, camera, width, height, f)) continue;
      const dist2 = (seenAt.x - px) ** 2 + (seenAt.y - py) ** 2;
      if (dist2 < reach * reach && dist2 < best) { best = dist2; found = b; }
    }
    return found && inPlainView(found) ? found : null;
  }

  function updateStarHover(camera, width, height) {
    hovered = null;
    if (!drive.busy && navStars.length) {
      camPc.copy(ship.worldPos(tmp)).multiplyScalar(1 / PC_KM);
      invQ.copy(camera.quaternion).invert();
      const f = 1 / Math.tan((camera.fov * Math.PI) / 360);
      if (tapAt) {
        // A fingertip is broad: look a little farther round the tap.
        tapped = starAt(tapAt.x, tapAt.y, 30, camera, width, height, f);
        tapAt = null;
        if (tapped) pickObject(tapped); // locks it; on the locked one, starts the jump
      }
      if (usingTouch) hovered = tapped;
      else if (pointer.inside) hovered = starAt(pointer.x, pointer.y, 18, camera, width, height, f);
      if (hovered && !place(hovered, camera, width, height, f)) hovered = null;
    }
    // The locked destination already has its name under its brackets (and the
    // constellation's beside it there): no second label for it here.
    if (hovered && ship.target?.star !== hovered && ship.target !== hovered) {
      hoverEl.style.display = 'block';
      hoverEl.style.transform = `translate(${seenAt.x.toFixed(1)}px, ${seenAt.y.toFixed(1)}px)`;
      const figure = constellationName?.(hovered);
      // The constellation's name in the colour of its lines.
      const label = hoverEl.lastElementChild;
      // Rounded as everywhere else (the drive panel, the HUD): three figures.
      const main = `${hovered.name} · ${formatDistance(seenAt.km).replace(' light-years', ' ly')}`;
      if (label.dataset.main !== main || label.dataset.figure !== (figure ?? '')) {
        label.dataset.main = main;
        label.dataset.figure = figure ?? '';
        const con = document.createElement('b');
        con.className = 'con';
        con.textContent = figure ?? '';
        label.replaceChildren(main, ...(figure ? [' · ', con] : []));
      }
      canvas.style.cursor = usingTouch ? '' : 'pointer';
    } else {
      hoverEl.style.display = 'none';
      canvas.style.cursor = hovered && !usingTouch ? 'pointer' : '';
    }
  }

  // --- stars: search by name, nearest first ---
  function setStars(list, onPick) {
    const stars = list
      .filter((s) => s.name && Number.isFinite(s.dist) && s.dist > 0 && s.dist < 50000)
      .sort((a, b) => a.dist - b.dist);
    for (const s of stars) s._pc = catalogScenePosition(s.x, s.y, s.z, new THREE.Vector3());
    navStars = stars;
    pickStar = onPick;
    const box = $('starList');
    const search = $('starSearch');
    function render() {
      const q = search.value.trim().toLowerCase();
      const found = (q ? stars.filter((s) => s.name.toLowerCase().includes(q)) : stars).slice(0, 8);
      box.replaceChildren(...found.map((s) => {
        const row = document.createElement('button');
        row.className = 'dest starRow';
        const ly = s.dist * LY_PER_PC;
        row.innerHTML = '<span></span><span class="ly"></span>';
        row.firstChild.textContent = s.name;
        row.lastChild.textContent = `${ly < 100 ? ly.toFixed(1) : Math.round(ly)} ly`;
        row.addEventListener('click', () => onPick(s));
        return row;
      }));
      if (!found.length) box.textContent = 'No star with that name';
    }
    search.addEventListener('input', render);
    search.disabled = false;
    render();
  }

  const view = new THREE.Vector3();
  const cross = new THREE.Vector3();
  const invQ = new THREE.Quaternion();
  const screen = new Map();
  const placed = [];

  /** True when a nearer body's disc covers this body's centre. */
  function isOccluded(b, relOf) {
    const rb = relOf(b);
    const db = rb.length();
    for (const o of bodies) {
      if (o === b || o.cloud) continue; // you can see through a nebula or a galaxy
      const ro = relOf(o);
      const d = ro.length();
      if (d >= db) continue;
      // atan2 of cross and dot stays accurate for the tiny angles you get
      // when looking back at the solar system from light-years away.
      const angle = Math.atan2(cross.crossVectors(rb, ro).length(), rb.dot(ro));
      if (angle < Math.asin(Math.min(1, o.radius / d))) return true;
    }
    return false;
  }

  const milkyWay = bodies.find((x) => x.isMilkyWay);
  let outsideGalaxy = false; // the ship is out among the other galaxies
  let figureLabel = null; // the star body whose label also names its constellation
  function labelPlacement(b, width, height, relOf, discPxOf) {
    const p = screen.get(b);
    if (!p || p.x < -50 || p.x > width + 50 || p.y < -30 || p.y > height + 30) return null;
    const disc = discPxOf(b);
    // The body fills the view: no label needed. A nebula or galaxy keeps its
    // name far longer: it is a faint patch with no outline, and some (the
    // Coalsack) span a quarter of the sky even from the Sun.
    if (disc > height * (b.cloud ? 1.2 : 0.2)) return null;
    // Distant nebulae and galaxies are tiny smudges: name them only once they
    // are a visible patch.
    if (b.cloud && b !== ship.target && disc < 8) return null;
    // Seen from outside our galaxy, the planets and the nearby stars are lost
    // inside the Milky Way: only the Sun keeps a label, "Sun – Milky Way", which
    // names the galaxy too (so the galaxy's own label steps aside).
    if (outsideGalaxy && b !== ship.target) {
      if (b.isMilkyWay) return null;
      if (!b.cloud && b.id !== 'sun') return null;
    }
    if (isOccluded(b, relOf)) return null;
    if (b.parent) {
      // Hide a moon's label while it is visually on top of its planet.
      const pp = screen.get(byId[b.parent]);
      if (pp && Math.hypot(pp.x - p.x, pp.y - p.y) < 28) return null;
    }
    const pos = { x: p.x, y: p.y + Math.min(disc, 400) + 8 };
    for (const q of placed) {
      if (Math.abs(q.x - pos.x) < 56 && Math.abs(q.y - pos.y) < 15) return null;
    }
    return pos;
  }

  /** Position the labels. `relOf` gives each body's camera-relative position. */
  function updateLabels(camera, width, height, relOf, discPxOf) {
    outsideGalaxy = (milkyWay?.fade ?? 0) > 0.5;
    const sun = byId.sun;
    const sunName = outsideGalaxy ? 'Sun – Milky Way' : sun.name;
    if (sun._label && sun._label.textContent !== sunName) sun._label.textContent = sunName;
    invQ.copy(camera.quaternion).invert();
    const f = 1 / Math.tan((camera.fov * Math.PI) / 360);
    screen.clear();
    placed.length = 0;
    if (toggles.labels) {
      for (const b of bodies) {
        view.copy(relOf(b)).applyQuaternion(invQ);
        if (view.z >= 0) continue; // behind the camera
        const x = ((view.x / -view.z) * f) / camera.aspect;
        const y = (view.y / -view.z) * f;
        screen.set(b, { x: (x * 0.5 + 0.5) * width, y: (1 - (y * 0.5 + 0.5)) * height });
      }
    }
    const place = (b) => {
      const pos = labelPlacement(b, width, height, relOf, discPxOf);
      const el = b._label;
      if (pos) {
        placed.push(pos);
        el.style.display = 'block';
        el.style.transform = `translate(${pos.x.toFixed(1)}px, ${pos.y.toFixed(1)}px) translateX(-50%)`;
      } else {
        el.style.display = 'none';
      }
    };
    // A locked star under the pointer (or tapped): its constellation's name joins
    // its own label, in the colour of the figure's lines.
    const t = ship.target;
    const figureFor = t?.star && hovered === t.star ? constellationName?.(t.star) ?? null : null;
    if (figureLabel && (figureLabel !== t || figureLabel._label?.dataset.figure !== figureFor)) {
      if (figureLabel._label) {
        figureLabel._label.replaceChildren(figureLabel.name);
        delete figureLabel._label.dataset.figure;
      }
      figureLabel = null;
    }
    if (figureFor && t._label && !figureLabel) {
      const con = document.createElement('b');
      con.className = 'con';
      con.textContent = figureFor;
      t._label.replaceChildren(t.name, ' · ', con);
      t._label.dataset.figure = figureFor;
      figureLabel = t;
    }
    // The destination gets first pick, then stars and planets, then moons.
    if (ship.target?._label) place(ship.target);
    for (const b of bodies) if (!b.parent && b !== ship.target) place(b);
    for (const b of bodies) if (b.parent && b !== ship.target) place(b);
  }

  // --- navigation overlay: destination brackets, off-screen pointer, drive panel ---
  const mark = $('targetMark');
  const arrow = $('targetArrow');
  const info = $('targetInfo');
  const drivePanel = $('drive');
  const engageBtn = $('engage');
  const navView = new THREE.Vector3();
  const navTmp = new THREE.Vector3();

  function updateNav(camera, width, height) {
    const target = ship.target;
    updateStarHover(camera, width, height);
    // Labels get out of the way while the stars are streaking.
    layer.style.opacity = String(Math.max(0, 1 - drive.warp * 3 - drive.tunnel * 3));

    // Drive panel
    drivePanel.classList.toggle('active', drive.busy);
    $('driveStatus').textContent = drive.status;
    let detail = '';
    let fill = 0;
    if (drive.state === 'aligning') {
      detail = `${((drive.alignAngle ?? 0) * 180 / Math.PI).toFixed(0)}° off target`;
    } else if (drive.state === 'charging') {
      detail = `${Math.round(drive.charge * 100)}%`;
      fill = drive.charge;
    } else if (drive.state === 'jump') {
      detail = formatSpeedShort(ship.measuredSpeed);
      fill = drive.progress;
    } else if (target && drive.atDestination) {
      detail = target.name;
    } else if (target) {
      const d = Math.max(0, ship.distanceTo(target) - surfaceOf(target));
      detail = `${target.name} · ${formatDistance(d)}`;
    }
    $('driveDetail').textContent = detail;
    $('driveFill').style.width = `${(fill * 100).toFixed(1)}%`;
    const canEngage = !!target && !drive.busy && !drive.atDestination;
    engageBtn.disabled = !canEngage;
    engageBtn.classList.toggle('ready', canEngage);

    if (!target || drive.tunnel > 0.5 || drive.atDestination) {
      mark.style.display = 'none';
      arrow.style.display = 'none';
      return;
    }

    // Where is the destination on screen?
    invQ.copy(camera.quaternion).invert();
    navView.copy(navTmp.copy(target.pos).sub(ship.worldPos(tmp))).applyQuaternion(invQ);
    const f = 1 / Math.tan((camera.fov * Math.PI) / 360);
    const inFront = navView.z < 0;
    const nx = inFront ? ((navView.x / -navView.z) * f) / camera.aspect : 0;
    const ny = inFront ? (navView.y / -navView.z) * f : 0;
    const onScreen = inFront && Math.abs(nx) < 0.96 && Math.abs(ny) < 0.96;

    if (onScreen) {
      const x = (nx * 0.5 + 0.5) * width;
      const y = (1 - (ny * 0.5 + 0.5)) * height;
      const size = Math.max(30, target.discPx * 2 + 18);
      if (size > Math.min(width, height) * 0.85) {
        mark.style.display = 'none'; // we have arrived: the body fills the view
      } else {
        mark.style.display = 'block';
        mark.style.width = mark.style.height = `${size.toFixed(1)}px`;
        mark.style.transform = `translate(${(x - size / 2).toFixed(1)}px, ${(y - size / 2).toFixed(1)}px)`;
        mark.classList.toggle('aligned', drive.aligned);
        const d = Math.max(0, navView.length() - surfaceOf(target));
        info.textContent = formatDistance(d);
      }
      arrow.style.display = 'none';
    } else {
      // Off screen: an arrow on a ring around the aim point shows which way to turn.
      mark.style.display = 'none';
      const ang = Math.atan2(navView.x, navView.y); // 0 = up, clockwise positive
      const ring = Math.min(width, height) * 0.32;
      const ax = width / 2 + Math.sin(ang) * ring;
      const ay = height / 2 - Math.cos(ang) * ring;
      arrow.style.display = 'block';
      arrow.style.transform = `translate(${ax.toFixed(1)}px, ${ay.toFixed(1)}px) rotate(${ang.toFixed(3)}rad)`;
    }
  }

  const tmp = new THREE.Vector3();
  function updateHud() {
    $('clock').textContent = formatDate(sim.timeMs);
    $('hudSpeed').textContent = formatSpeed(ship.measuredSpeed);
    // More than a light-year from any planet or star (out among the nebulae
    // and galaxies), the nearest solid body is meaningless (from Andromeda it
    // would be whichever planet came first): name the nebula or galaxy the
    // ship is in or nearest to instead.
    let near = ship.nearest;
    let height = ship.altitude;
    if (height > LY_KM) {
      for (const b of bodies) {
        if (!b.cloud) continue;
        const h = b.rel.length() - b.radius;
        if (h < height) { height = h; near = b; }
      }
    }
    $('hudRef').textContent = near ? near.name : '—';
    $('hudAlt').textContent = near?.cloud && height <= 0 ? 'inside it' : formatDistance(Math.max(0, height));
    if (ship.target) {
      const d = ship.worldPos(tmp).distanceTo(ship.target.pos) - surfaceOf(ship.target);
      const state = ship.auto ? ' — travelling' : '';
      $('hudTarget').textContent = `${ship.target.name}, ${formatDistance(Math.max(0, d))}${state}`;
    } else {
      $('hudTarget').textContent = '—';
    }
    for (const b of bodies) b._row?.classList.toggle('on', b === ship.target);
    updateInfo();
  }

  return {
    updateLabels, updateHud, updateNav, addBody, removeBody, setStars, pick,
    /** The named star under the pointer, if any. */
    get hoveredStar() { return hovered; },
    setConstellationNames(fn) { constellationName = fn; },
  };
}
