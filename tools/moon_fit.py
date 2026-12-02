"""Fit mean elements of the analytic moon model to Horizons vectors (2020-2041).

Usage:
    python -I tools/moon_fit.py data-raw/moons/jpl_sats_elem_table.json \
        data-raw/moons/horizons_cache data-raw/moons/elements.json \
        data-raw/moons/reference_vectors.json [--fit-pole moon1,moon2] [--only moon1,...]
        [--lib mimas=70.5,miranda]   (periodic mean-anomaly term; fixed period in
                                      years, or grid-searched 3..100 yr if no value)

Final run used to produce elements.json:
    --lib mimas=<P>,tethys=<P>,enceladus=<P>,miranda=<P>
with the periods determined from a 1900-2150 Horizons fit (see report).

Needs numpy + scipy (fitting only; the model itself is in moon_orbits_check.py).

The fitted model is exactly the one in moon_orbits_check.moon_position:
Kepler ellipse with linearly precessing w and node in a fixed reference plane.
Internally the fit uses non-singular variables
    k = e cos(pomega), h = e sin(pomega), pomega = node + w
    p = tan(i/2) sin(node), q = tan(i/2) cos(node)
    lam = node + w + M  (and its rate nlam), pomegadot, nodedot
then converts back to (e, w, M, i, node, n = nlam - pomegadot (mean-anomaly
rate), wRate = pomegadot - nodedot, nodeRate = nodedot).
"""
import json
import math
import os
import sys

import numpy as np
from scipy.optimize import least_squares

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from moon_orbits_check import moon_position, ang_sep_deg  # noqa: E402
from moon_convention_test import NAME, IAU_POLE  # noqa: E402
from moon_horizons_fetch import TRUTH_JD, MOONS  # noqa: E402

D2R = math.pi / 180.0
EPOCH = 2462683.5  # 2030-07-01 TDB, middle of the 2020-2041 fit span
FIT_START, FIT_STOP = 2458849.5 - 1, 2466520.5 + 1
YEAR = 365.25


def frame_axes(ra, dec):
    ra, dec = ra * D2R, dec * D2R
    X = np.array([-math.sin(ra), math.cos(ra), 0.0])
    Z = np.array([math.cos(dec) * math.cos(ra), math.cos(dec) * math.sin(ra), math.sin(dec)])
    Y = np.cross(Z, X)
    return X, Y, Z


def kepler_E(M, e):
    E = M.copy()
    for _ in range(25):
        E = E - (E - e * np.sin(E) - M) / (1 - e * np.cos(E))
    return E


def model(params, t, ra0, dec0, fit_pole, nu=None):
    a, k, h, lam0, p, q, nlam, pdot, odot = params[:9]
    ra, dec = (ra0 + params[9], dec0 + params[10]) if fit_pole else (ra0, dec0)
    dt = t - EPOCH
    lib = 0.0
    if nu is not None:
        amp, ph = params[-2], params[-1]
        lib = amp * D2R * np.sin((ph + nu * dt) * D2R)
    e = math.hypot(k, h)
    pom0 = math.atan2(h, k)
    node0 = math.atan2(p, q)
    inc = 2 * math.atan(math.hypot(p, q))
    lam = lam0 * D2R + nlam * D2R * dt
    pom = pom0 + pdot * D2R * dt
    node = node0 + odot * D2R * dt
    M = lam - pom + lib
    w = pom - node
    E = kepler_E(np.mod(M, 2 * np.pi), e)
    xo = a * (np.cos(E) - e)
    yo = a * math.sqrt(1 - e * e) * np.sin(E)
    cO, sO, cw, sw = np.cos(node), np.sin(node), np.cos(w), np.sin(w)
    ci, si = math.cos(inc), math.sin(inc)
    xr = (cO * cw - sO * sw * ci) * xo + (-cO * sw - sO * cw * ci) * yo
    yr = (sO * cw + cO * sw * ci) * xo + (-sO * sw + cO * cw * ci) * yo
    zr = (sw * si) * xo + (cw * si) * yo
    X, Y, Z = frame_axes(ra, dec)
    return np.outer(xr, X) + np.outer(yr, Y) + np.outer(zr, Z)


def to_elements(params, ra0, dec0, fit_pole, nu=None):
    a, k, h, lam0, p, q, nlam, pdot, odot = params[:9]
    e = math.hypot(k, h)
    pom = math.degrees(math.atan2(h, k))
    node = math.degrees(math.atan2(p, q))
    inc = math.degrees(2 * math.atan(math.hypot(p, q)))
    w = (pom - node) % 360.0
    M = (lam0 - pom) % 360.0
    ra, dec = (ra0 + params[9], dec0 + params[10]) if fit_pole else (ra0, dec0)
    el = {"epochJD": EPOCH, "a": a, "e": e, "w": w, "M": M, "i": inc,
          "node": node % 360.0, "n": nlam - pdot, "wRate": pdot - odot,
          "nodeRate": odot, "poleRA": ra, "poleDec": dec}
    if nu is not None:
        amp, ph = params[-2], params[-1]
        if amp < 0:
            amp, ph = -amp, ph + 180.0
        el.update({"lonAmp": amp, "lonPhase": ph % 360.0, "lonRate": nu})
    return el


def initial_guess(row, state, ra, dec, wrate, nrate):
    """Osculating elements of the Horizons state at EPOCH, in the reference frame."""
    X, Y, Z = frame_axes(ra, dec)
    R = np.vstack([X, Y, Z])
    r = R @ np.array(state[:3])
    v = R @ np.array(state[3:6])
    P = float(row["P_days"]) * 86400.0
    a_tab = float(row["a_km"])
    gm = (2 * math.pi / P) ** 2 * a_tab ** 3
    hv = np.cross(r, v)
    nh = hv / np.linalg.norm(hv)
    inc = math.acos(nh[2])
    node = math.atan2(nh[0], -nh[1])
    ev = np.cross(v, hv) / gm - r / np.linalg.norm(r)
    e = float(np.linalg.norm(ev))
    nodev = np.array([math.cos(node), math.sin(node), 0.0])
    def angle_in_plane(u):
        return math.atan2(np.dot(np.cross(nodev, u), nh), np.dot(nodev, u))
    w = angle_in_plane(ev)
    u = angle_in_plane(r)          # argument of latitude
    nu = u - w
    E = 2 * math.atan2(math.sqrt(1 - e) * math.sin(nu / 2), math.sqrt(1 + e) * math.cos(nu / 2))
    M = E - e * math.sin(E)
    pom = node + w
    lam = pom + M
    t = math.tan(inc / 2)
    nlam = 360.0 / float(row["P_days"])
    return [a_tab, e * math.cos(pom), e * math.sin(pom), math.degrees(lam) % 360.0,
            t * math.sin(node), t * math.cos(node), nlam, wrate + nrate, nrate]


def fit_moon(name, row, hz, fit_pole, lib_period_yr=None, wsign=1, nsign=-1):
    if row["poleRA_deg"]:
        ra0, dec0 = float(row["poleRA_deg"]), float(row["poleDec_deg"])
    else:
        ra0, dec0 = IAU_POLE[row["planet"]]
    def rate(col, s):
        v = row[col]
        return 0.0 if v in ("-", "") or float(v) == 0 else s * 360.0 / (float(v) * YEAR)
    wrate, nrate = rate("Papsis_yr", wsign), rate("Pnode_yr", nsign)
    jds = np.array(sorted(float(j) for j in hz if FIT_START <= float(j) <= FIT_STOP))
    pos = np.array([hz["%.6f" % j][:3] for j in jds])
    rn = np.linalg.norm(pos, axis=1)
    x = np.array(initial_guess(row, hz["%.6f" % EPOCH], ra0, dec0, wrate, nrate)
                 + ([0.0, 0.0] if fit_pole else []))
    prior_rates = np.array([wrate + nrate, nrate])

    def resid(params, sel, free_rates, nu=None):
        pp = params.copy()
        if not free_rates:
            pp[7:9] = prior_rates
        m = model(pp, jds[sel], ra0, dec0, fit_pole, nu)
        r = ((m - pos[sel]) / rn[sel, None]).ravel()
        # weak priors keep unobservable rates (e~0 or i~0) near the table values
        pri = 1e-5 * (pp[7:9] - prior_rates) / (np.abs(prior_rates) + 1e-3)
        return np.concatenate([r, pri])

    def lsq(x0, sel, free, nu=None):
        return least_squares(resid, x0, args=(sel, free, nu), method="lm",
                             x_scale="jac", xtol=1e-15, ftol=1e-15, gtol=1e-15,
                             max_nfev=4000).x

    for win in [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000]:
        sel = np.abs(jds - EPOCH) <= win
        free = win >= 200
        if not free:
            x[7:9] = prior_rates
        x = lsq(x, sel, free)
    nu = None
    if lib_period_yr is not None:
        # periodic term in the mean anomaly: grid-search the period (years),
        # fit amplitude/phase and all other elements at each trial period
        allsel = np.ones(len(jds), bool)
        periods = lib_period_yr if isinstance(lib_period_yr, list) else [lib_period_yr]
        best = None
        for P in periods:
            trial_nu = 360.0 / (P * YEAR)
            for ph0 in (0.0, 90.0, 180.0, 270.0):
                xt = lsq(np.concatenate([x, [0.5, ph0]]), allsel, True, trial_nu)
                cost = float(np.sum(resid(xt, allsel, True, trial_nu) ** 2))
                if best is None or cost < best[0]:
                    best = (cost, xt, trial_nu, P)
        _, x, nu, Pbest = best
        print("   %s: libration term period %.2f yr" % (name, Pbest))
    el = to_elements(x, ra0, dec0, fit_pole, nu)
    # residual statistics with the pure-Python reference implementation
    angs, drs = [], []
    for j, p in zip(jds, pos):
        m = moon_position(el, j)
        angs.append(ang_sep_deg(m, p))
        drs.append(math.sqrt(sum(c * c for c in m)) - float(np.linalg.norm(p)))
    return el, max(angs), float(np.sqrt(np.mean(np.square(angs)))), max(abs(d) for d in drs), len(jds)


def main():
    args = sys.argv[1:]
    fit_pole = set()
    only = None
    if "--fit-pole" in args:
        i = args.index("--fit-pole"); fit_pole = set(args[i + 1].split(",")); del args[i:i + 2]
    lib = {}
    if "--lib" in args:
        # --lib mimas,miranda          -> grid-search period 3..100 yr
        # --lib mimas=70.5,miranda     -> fixed period (yr) for mimas
        i = args.index("--lib")
        for item in args[i + 1].split(","):
            if "=" in item:
                k, v = item.split("="); lib[k] = float(v)
            else:
                lib[item] = list(np.geomspace(3.0, 100.0, 70))
        del args[i:i + 2]
    if "--only" in args:
        i = args.index("--only"); only = set(args[i + 1].split(",")); del args[i:i + 2]
    table_path, cache, out_el, out_ref = args
    with open(table_path) as f:
        rows = {NAME[int(r["naif"])]: r for r in json.load(f)["rows"]}
    old = {}
    if os.path.exists(out_el):
        with open(out_el) as f:
            old = json.load(f).get("moons", {})
    moons = dict(old)
    refs = {}
    for name in MOONS:
        with open(os.path.join(cache, name + ".json")) as f:
            hz = json.load(f)
        refs[name] = [{"jd": j, "x": hz["%.6f" % j][0], "y": hz["%.6f" % j][1],
                       "z": hz["%.6f" % j][2]} for j in TRUTH_JD]
        if only and name not in only:
            continue
        row = rows[name]
        el, amax, arms, dmax, ns = fit_moon(name, row, hz, name in fit_pole, lib.get(name))
        print("%-10s fit over %d samples 2020-2041: max %.4f deg, rms %.4f deg, max |dr| %.1f km%s"
              % (name, ns, amax, arms, dmax, "  (pole fitted)" if name in fit_pole else ""))
        rec = {"naif": int(row["naif"]), "parent": row["planet"].lower()}
        rec.update({k: round(v, 10) for k, v in el.items()})
        rec["source"] = "fitted-to-horizons"
        rec["fitStats"] = {"samples": ns, "maxAngDeg": round(amax, 5),
                           "rmsAngDeg": round(arms, 5), "maxDistErrKm": round(dmax, 1),
                           "poleFitted": name in fit_pole,
                           "fitSpanJD": [FIT_START, FIT_STOP],
                           "horizonsSource": "JPL Horizons API vectors, CENTER 500@%d, ICRF, TDB" % MOONS[name][1]}
        moons[name] = rec
    order = list(MOONS)
    moons = {k: moons[k] for k in order if k in moons}
    with open(out_el, "w") as f:
        json.dump({"convention": CONVENTION, "moons": moons}, f, indent=1)
    with open(out_ref, "w") as f:
        json.dump(refs, f, indent=1)


CONVENTION = (
    "Planet-centred position in ICRF/J2000 equatorial axes (km) at time jd (Julian Date, TDB). "
    "dt = jd - epochJD (days). M = M0 + n*dt, where n (deg/day) is the rate of the MEAN ANOMALY "
    "(not of the mean longitude), plus for a few resonant moons an optional periodic term: "
    "M = M0 + n*dt + lonAmp*sin(lonPhase + lonRate*dt) (lonAmp, lonPhase in deg, lonRate in deg/day; "
    "treat a missing lonAmp as 0); w = w0 + wRate*dt; node = node0 + nodeRate*dt (all degrees). "
    "Solve Kepler E - e*sin(E) = M (radians). Orbit-plane coordinates: xo = a*(cos E - e), "
    "yo = a*sqrt(1-e^2)*sin E. Reference-plane coordinates r = Rz(node)*Rx(i)*Rz(w)*(xo, yo, 0), i.e. "
    "xr = (cosO cosw - sinO sinw cosi) xo + (-cosO sinw - sinO cosw cosi) yo; "
    "yr = (sinO cosw + cosO sinw cosi) xo + (-sinO sinw + cosO cosw cosi) yo; "
    "zr = (sinw sini) xo + (cosw sini) yo. Reference plane = plane normal to the fixed pole "
    "(poleRA, poleDec) given in ICRF; its axes in ICRF are Z = (cosDec cosRA, cosDec sinRA, sinDec), "
    "X = (-sinRA, cosRA, 0) (ascending node of the reference plane on the ICRF equator), Y = Z x X = "
    "(-sinDec cosRA, -sinDec sinRA, cosDec). Position = xr*X + yr*Y + zr*Z. "
    "node is thus measured in the reference plane from its ascending node on the ICRF equator; "
    "i is the inclination to the reference plane. wRate and nodeRate are signed deg/day.")


if __name__ == "__main__":
    main()
