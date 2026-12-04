// Touch devices: an on-screen stick to fly by hand, and help text for fingers.
// Looking round, pinching for speed and twisting to roll are in ship.js; the
// map's gestures are in map.js.
import { TOUCH } from './device.js';

const STICK_REACH = 46; // how far the knob can travel from the centre, in CSS pixels

export function setupTouch(ship, map) {
  const body = document.body;
  // Shown on a phone or tablet from the start, and on any other device as
  // soon as a finger touches the screen.
  const useTouch = () => body.classList.add('touch');
  if (TOUCH) useTouch();
  // Safari on iPhone zooms the whole page on a pinch even where it is told not
  // to; the page is a game screen, so it never zooms.
  document.addEventListener('gesturestart', (e) => e.preventDefault());
  window.addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') useTouch(); }, { capture: true });

  const hint = document.querySelector('#speedbar .hint');
  const mouseHint = hint.textContent;
  const touchHint = 'Tap a name or a star to lock a destination, tap it again to jump · ' +
    'Drag to look around · Stick to fly · Pinch for speed · Twist two fingers to roll';
  new MutationObserver(() => { hint.textContent = body.classList.contains('touch') ? touchHint : mouseHint; })
    .observe(body, { attributes: true, attributeFilter: ['class'] });
  if (body.classList.contains('touch')) hint.textContent = touchHint;

  // The stick: push the knob away from the centre to fly that way (up is
  // forward). It springs back when let go.
  const stick = document.createElement('div');
  stick.id = 'stick';
  stick.innerHTML = '<i></i>';
  body.appendChild(stick);
  const knob = stick.firstChild;
  let held = null; // pointer id of the finger on it
  let centre = { x: 0, y: 0 };
  const place = (dx, dy) => {
    const d = Math.hypot(dx, dy);
    const k = d > STICK_REACH ? STICK_REACH / d : 1;
    dx *= k;
    dy *= k;
    knob.style.transform = `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px)`;
    // A small dead zone round the centre, so resting a thumb does not drift.
    const x = dx / STICK_REACH;
    const y = -dy / STICK_REACH;
    const m = Math.hypot(x, y);
    const live = m < 0.12 ? 0 : (m - 0.12) / 0.88 / m;
    ship.stick.x = x * live;
    ship.stick.y = y * live;
    if (live) ship.settle = null;
  };
  const release = (e) => {
    if (e.pointerId !== held) return;
    held = null;
    stick.classList.remove('held');
    place(0, 0);
  };
  stick.addEventListener('pointerdown', (e) => {
    if (held !== null) return;
    e.preventDefault();
    held = e.pointerId;
    stick.setPointerCapture(e.pointerId);
    stick.classList.add('held');
    const r = stick.getBoundingClientRect();
    centre = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    place(e.clientX - centre.x, e.clientY - centre.y);
  });
  stick.addEventListener('pointermove', (e) => {
    if (e.pointerId === held) place(e.clientX - centre.x, e.clientY - centre.y);
  });
  stick.addEventListener('pointerup', release);
  stick.addEventListener('pointercancel', release);
  // Let go when the map opens or the page is put away.
  document.addEventListener('visibilitychange', () => { if (document.hidden && held !== null) release({ pointerId: held }); });
  return {
    update() {
      stick.style.display = map.open ? 'none' : '';
      if (map.open && held !== null) release({ pointerId: held });
    },
  };
}
