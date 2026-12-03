// Analytic positions of moons from mean orbital elements with secular
// precession (JPL "Planetary Satellite Mean Elements", checked against JPL
// Horizons). Plain math only, so it can also be run from Node for testing.
// The reference implementation of the same model is tools/moon_orbits_check.py.

const DEG = Math.PI / 180;

/**
 * Optional piecewise form. A moon whose motion one set of mean elements
 * cannot follow (the co-orbitals Janus/Epimetheus swap orbits every ~4 years;
 * distant irregular moons are pulled around by the Sun; some resonant moons
 * jump chaotically) carries el.segments = [{ fromJD, toJD, ...fields }, ...].
 * The segment with fromJD <= jd < toJD is used; outside all segments the
 * nearest one (by distance to its interval) is used. Fields present in the
 * segment replace the top-level fields of the same name; absent fields
 * (pole, periodic term) are taken from the top level.
 * Returns the segment to use, or the element set itself if it has none.
 *
 * The co-orbital pair also carries el.foldDays: the length of one full cycle of
 * their orbit swaps. A date outside the fitted years is moved back into them by
 * a whole number of cycles (see foldDate), so the two moons go on swapping
 * instead of ploughing through each other on their last fitted orbits.
 */
function foldDate(el, jd) {
  const segs = el.segments;
  if (!el.foldDays || !segs || segs.length === 0) return jd;
  const first = segs[0].fromJD;
  const last = segs[segs.length - 1].toJD;
  if (jd >= last) return jd - el.foldDays * Math.ceil((jd - last + 1e-9) / el.foldDays);
  if (jd < first) return jd + el.foldDays * Math.ceil((first - jd) / el.foldDays);
  return jd;
}

function selectSegment(el, jd) {
  const segs = el.segments;
  if (!segs || segs.length === 0) return el;
  let chosen = null;
  let best = Infinity;
  for (const seg of segs) {
    if (seg.fromJD <= jd && jd < seg.toJD) return seg;
    const gap = jd < seg.fromJD ? seg.fromJD - jd : jd - seg.toJD;
    if (gap < best) { chosen = seg; best = gap; }
  }
  return chosen;
}

// Field `key` of segment `seg`, falling back to the top-level element set.
function field(seg, el, key) {
  const v = seg[key];
  return v !== undefined ? v : el[key];
}

/**
 * @param el  elements: epochJD, a (km), e, i, w, node, M (deg), n, wRate, nodeRate (deg/day),
 *            poleRA, poleDec (deg) of the reference plane; optional periodic term
 *            lonAmp, lonPhase (deg), lonRate (deg/day); optional segments (see above)
 * @param jd  Julian date (TDB/TT)
 * @param pos out: planet-centred position, km, equatorial J2000 axes
 * @param nrm out: unit orbit normal (direction of orbital angular momentum), same axes
 */
export function moonPositionEqj(el, jd, pos, nrm) {
  jd = foldDate(el, jd);
  const s = selectSegment(el, jd);
  const dt = jd - field(s, el, 'epochJD');
  const w = (field(s, el, 'w') + field(s, el, 'wRate') * dt) * DEG;
  const node = (field(s, el, 'node') + field(s, el, 'nodeRate') * dt) * DEG;
  const inc = field(s, el, 'i') * DEG;
  const e = field(s, el, 'e');
  const a = field(s, el, 'a');

  // Mean anomaly (n is the rate of mean anomaly). A few moons locked in
  // orbital resonances (Mimas, Enceladus, Tethys, Miranda, Hyperion, ...) also
  // need a slow periodic swing, otherwise they drift by several degrees.
  let Mdeg = field(s, el, 'M') + field(s, el, 'n') * dt;
  const lonAmp = field(s, el, 'lonAmp');
  if (lonAmp) Mdeg += lonAmp * Math.sin((field(s, el, 'lonPhase') + field(s, el, 'lonRate') * dt) * DEG);

  // Mean anomaly -> eccentric anomaly (Newton) -> true anomaly.
  const M = (Mdeg * DEG) % (2 * Math.PI);
  let E = M;
  for (let k = 0; k < 12; k++) {
    const dE = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    E -= dE;
    if (Math.abs(dE) < 1e-13) break;
  }
  const nu = 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
  const r = a * (1 - e * Math.cos(E));
  const u = w + nu;

  // Position in the reference-plane frame.
  const cu = Math.cos(u), su = Math.sin(u);
  const cn = Math.cos(node), sn = Math.sin(node);
  const ci = Math.cos(inc), si = Math.sin(inc);
  const xr = r * (cn * cu - sn * su * ci);
  const yr = r * (sn * cu + cn * su * ci);
  const zr = r * (su * si);
  const hx = si * sn, hy = -si * cn, hz = ci;

  // Reference-plane axes in equatorial J2000:
  // Z = pole, X = ascending node of the plane on the J2000 equator, Y = Z x X.
  const ra = field(s, el, 'poleRA') * DEG, dec = field(s, el, 'poleDec') * DEG;
  const Zx = Math.cos(dec) * Math.cos(ra), Zy = Math.cos(dec) * Math.sin(ra), Zz = Math.sin(dec);
  const Xx = -Math.sin(ra), Xy = Math.cos(ra), Xz = 0;
  const Yx = Zy * Xz - Zz * Xy, Yy = Zz * Xx - Zx * Xz, Yz = Zx * Xy - Zy * Xx;

  pos.x = xr * Xx + yr * Yx + zr * Zx;
  pos.y = xr * Xy + yr * Yy + zr * Zy;
  pos.z = xr * Xz + yr * Yz + zr * Zz;
  if (nrm) {
    nrm.x = hx * Xx + hy * Yx + hz * Zx;
    nrm.y = hx * Xy + hy * Yy + hz * Zy;
    nrm.z = hx * Xz + hy * Yz + hz * Zz;
  }
  return pos;
}
