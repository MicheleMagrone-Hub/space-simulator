// Analytic positions of moons from mean orbital elements with secular
// precession (JPL "Planetary Satellite Mean Elements", checked against JPL
// Horizons). Plain math only, so it can also be run from Node for testing.

const DEG = Math.PI / 180;

/**
 * @param el  elements: epochJD, a (km), e, i, w, node, M (deg), n, wRate, nodeRate (deg/day),
 *            poleRA, poleDec (deg) of the reference plane
 * @param jd  Julian date (TDB/TT)
 * @param pos out: planet-centred position, km, equatorial J2000 axes
 * @param nrm out: unit orbit normal (direction of orbital angular momentum), same axes
 */
export function moonPositionEqj(el, jd, pos, nrm) {
  const dt = jd - el.epochJD;
  const w = (el.w + el.wRate * dt) * DEG;
  const node = (el.node + el.nodeRate * dt) * DEG;
  const inc = el.i * DEG;
  const e = el.e;

  // Mean anomaly (n is the rate of mean anomaly). A few moons locked in
  // orbital resonances (Mimas, Enceladus, Tethys, Miranda) also need a slow
  // periodic swing, otherwise they drift by several degrees.
  let Mdeg = el.M + el.n * dt;
  if (el.lonAmp) Mdeg += el.lonAmp * Math.sin((el.lonPhase + el.lonRate * dt) * DEG);

  // Mean anomaly -> eccentric anomaly (Newton) -> true anomaly.
  const M = (Mdeg * DEG) % (2 * Math.PI);
  let E = M;
  for (let k = 0; k < 12; k++) {
    const dE = (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E));
    E -= dE;
    if (Math.abs(dE) < 1e-13) break;
  }
  const nu = 2 * Math.atan2(Math.sqrt(1 + e) * Math.sin(E / 2), Math.sqrt(1 - e) * Math.cos(E / 2));
  const r = el.a * (1 - e * Math.cos(E));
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
  const ra = el.poleRA * DEG, dec = el.poleDec * DEG;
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
