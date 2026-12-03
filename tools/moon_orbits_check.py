"""Reference implementation of the analytic moon-orbit model + error check.

Usage:
    python -I tools/moon_orbits_check.py data-raw/moons/elements.json data-raw/moons/reference_vectors.json [validation_dir]

validation_dir (optional), e.g. data-raw/moons/horizons_validation: extra
off-grid Horizons vectors (not used in the fit) for an independent check.

Pure Python (no numpy) so it can be ported line by line to JavaScript.

Model (all angles in degrees in the JSON, converted to radians here):
    dt   = jd_tdb - epochJD                       (days, TDB)
    M    = M0    + n        * dt                  (n = rate of MEAN ANOMALY)
           + lonAmp * sin(lonPhase + lonRate * dt)   (optional; 0 for most moons)
    w    = w0    + wRate    * dt                  (argument of periapsis)
    node = node0 + nodeRate * dt                  (longitude of ascending node)
    Solve Kepler  E - e sin E = M  (Newton).
    Orbit-plane position:  xo = a (cos E - e),  yo = a sqrt(1-e^2) sin E
    Rotate into the reference plane frame (P = Rz(node) Rx(i) Rz(w)):
        xr = (cos node cos w - sin node sin w cos i) xo + (-cos node sin w - sin node cos w cos i) yo
        yr = (sin node cos w + cos node sin w cos i) xo + (-sin node sin w + cos node cos w cos i) yo
        zr = (sin w sin i) xo + (cos w sin i) yo
    Reference-plane axes in ICRF from pole (RA=alpha, Dec=delta):
        Z = (cos d cos a, cos d sin a, sin d)          (pole)
        X = (-sin a, cos a, 0)   (ascending node of reference plane on ICRF equator)
        Y = Z x X = (-sin d cos a, -sin d sin a, cos d)
    r_icrf = xr X + yr Y + zr Z

Optional piecewise form ("segments"), for moons that one set of mean
elements cannot follow (co-orbital swaps of Janus/Epimetheus, Sun-perturbed
irregular moons, chaotic resonant moons):
    el["segments"] = [{"fromJD": ..., "toJD": ..., <element fields>}, ...]
    The segment with fromJD <= jd < toJD is used; if jd is outside every
    segment, the nearest segment (by distance to its interval) is used.
    The fields present in that segment replace the top-level fields of the
    same name; fields absent from it (e.g. poleRA/poleDec, the periodic
    lonAmp/lonPhase/lonRate term) are taken from the top level.
    Without "segments" the model is unchanged.
"""
import json
import math
import sys

D2R = math.pi / 180.0


def solve_kepler(M, e):
    """Return eccentric anomaly E (rad) for mean anomaly M (rad)."""
    M = math.fmod(M, 2.0 * math.pi)
    E = M if e < 0.8 else math.pi
    for _ in range(30):
        f = E - e * math.sin(E) - M
        dE = f / (1.0 - e * math.cos(E))
        E -= dE
        if abs(dE) < 1e-14:
            break
    return E


def select_segment(el, jd_tdb):
    """Element set valid at jd_tdb: the top-level set, or (if the moon has
    "segments") that set overridden by the segment containing jd_tdb, or by
    the nearest segment when jd_tdb lies outside all of them."""
    segs = el.get("segments")
    if not segs:
        return el
    chosen, best = None, None
    for seg in segs:
        if seg["fromJD"] <= jd_tdb < seg["toJD"]:
            chosen = seg
            break
        gap = seg["fromJD"] - jd_tdb if jd_tdb < seg["fromJD"] else jd_tdb - seg["toJD"]
        if best is None or gap < best:
            chosen, best = seg, gap
    merged = dict(el)
    merged.update(chosen)
    return merged


def fold_date(el, jd_tdb):
    """For the co-orbital pair (el["foldDays"] = one full cycle of their orbit
    swaps): a date outside the fitted years is moved back into them by a whole
    number of cycles, so the two moons go on swapping. Same rule as foldDate in
    src/moonOrbits.js."""
    segs = el.get("segments")
    fold = el.get("foldDays")
    if not fold or not segs:
        return jd_tdb
    first, last = segs[0]["fromJD"], segs[-1]["toJD"]
    if jd_tdb >= last:
        return jd_tdb - fold * math.ceil((jd_tdb - last + 1e-9) / fold)
    if jd_tdb < first:
        return jd_tdb + fold * math.ceil((first - jd_tdb) / fold)
    return jd_tdb


def moon_position(el, jd_tdb):
    """Planet-centred position (km) in ICRF/J2000 equatorial axes."""
    jd_tdb = fold_date(el, jd_tdb)
    el = select_segment(el, jd_tdb)
    dt = jd_tdb - el["epochJD"]
    a = el["a"]
    e = el["e"]
    i = el["i"] * D2R
    # optional periodic (libration / resonance) term in the mean anomaly;
    # lonAmp = 0 (or absent) for most moons
    lib = el.get("lonAmp", 0.0) * math.sin(
        (el.get("lonPhase", 0.0) + el.get("lonRate", 0.0) * dt) * D2R)
    M = (el["M"] + el["n"] * dt + lib) * D2R
    w = (el["w"] + el["wRate"] * dt) * D2R
    node = (el["node"] + el["nodeRate"] * dt) * D2R

    E = solve_kepler(M, e)
    xo = a * (math.cos(E) - e)
    yo = a * math.sqrt(1.0 - e * e) * math.sin(E)

    cO, sO = math.cos(node), math.sin(node)
    cw, sw = math.cos(w), math.sin(w)
    ci, si = math.cos(i), math.sin(i)
    xr = (cO * cw - sO * sw * ci) * xo + (-cO * sw - sO * cw * ci) * yo
    yr = (sO * cw + cO * sw * ci) * xo + (-sO * sw + cO * cw * ci) * yo
    zr = (sw * si) * xo + (cw * si) * yo

    ra = el["poleRA"] * D2R
    dec = el["poleDec"] * D2R
    ca, sa = math.cos(ra), math.sin(ra)
    cd, sd = math.cos(dec), math.sin(dec)
    X = (-sa, ca, 0.0)
    Y = (-sd * ca, -sd * sa, cd)
    Z = (cd * ca, cd * sa, sd)
    return (xr * X[0] + yr * Y[0] + zr * Z[0],
            xr * X[1] + yr * Y[1] + zr * Z[1],
            xr * X[2] + yr * Y[2] + zr * Z[2])


def ang_sep_deg(u, v):
    """Angle between two vectors, robust for small angles (degrees)."""
    cx = u[1] * v[2] - u[2] * v[1]
    cy = u[2] * v[0] - u[0] * v[2]
    cz = u[0] * v[1] - u[1] * v[0]
    cr = math.sqrt(cx * cx + cy * cy + cz * cz)
    dot = u[0] * v[0] + u[1] * v[1] + u[2] * v[2]
    return math.atan2(cr, dot) / D2R


def jd_to_date(jd):
    """Calendar date string (Gregorian) for a JD at 0h."""
    z = int(jd + 0.5)
    f = jd + 0.5 - z
    alpha = int((z - 1867216.25) / 36524.25)
    A = z + 1 + alpha - alpha // 4
    B = A + 1524
    C = int((B - 122.1) / 365.25)
    D = int(365.25 * C)
    Ee = int((B - D) / 30.6001)
    day = B - D - int(30.6001 * Ee) + f
    month = Ee - 1 if Ee < 14 else Ee - 13
    year = C - 4716 if month > 2 else C - 4715
    return "%04d-%02d-%02d" % (year, month, int(day))


def main():
    if len(sys.argv) not in (3, 4):
        print(__doc__)
        sys.exit(1)
    with open(sys.argv[1]) as f:
        elements = json.load(f)["moons"]
    with open(sys.argv[2]) as f:
        refs = json.load(f)

    jds = sorted({p["jd"] for v in refs.values() for p in v})
    head = "%-10s %-19s" % ("moon", "source") + "".join(
        "%12s" % jd_to_date(j) for j in jds)
    print("Angular error seen from planet (deg) / distance error (km)")
    print(head)
    print("-" * len(head))
    summary = []
    worst_all = 0.0
    for mid, el in elements.items():
        pts = {p["jd"]: p for p in refs.get(mid, [])}
        row_a = "%-10s %-19s" % (mid, el.get("source", ""))
        row_d = "%-10s %-19s" % ("", "  dist err km")
        worst = (0.0, None)
        for j in jds:
            if j not in pts:
                row_a += "%12s" % "-"
                row_d += "%12s" % "-"
                continue
            t = (pts[j]["x"], pts[j]["y"], pts[j]["z"])
            m = moon_position(el, j)
            ang = ang_sep_deg(m, t)
            dr = math.sqrt(sum(c * c for c in m)) - math.sqrt(sum(c * c for c in t))
            row_a += "%12.4f" % ang
            row_d += "%12.1f" % dr
            if ang > worst[0]:
                worst = (ang, j)
        print(row_a)
        print(row_d)
        summary.append((mid, worst))
        worst_all = max(worst_all, worst[0])
    print()
    print("Max angular error per moon:")
    for mid, (ang, j) in summary:
        flag = "OK" if ang < 1.0 else "FAIL (>1 deg)"
        print("  %-10s %8.4f deg  at %s  %s" % (mid, ang, jd_to_date(j) if j else "-", flag))
    print("Overall max: %.4f deg" % worst_all)

    # Optional: dense independent validation set (dir of <moon>.json files
    # {"<jd>": [x, y, z, vx, vy, vz]} as written by moon_horizons_fetch.py)
    if len(sys.argv) > 3:
        import os
        print()
        print("Validation over %s:" % sys.argv[3])
        for mid, el in elements.items():
            path = os.path.join(sys.argv[3], mid + ".json")
            if not os.path.exists(path):
                continue
            with open(path) as f:
                hz = json.load(f)
            worst, wj, wdr = 0.0, None, 0.0
            for k, s in hz.items():
                j = float(k)
                m = moon_position(el, j)
                ang = ang_sep_deg(m, s[:3])
                dr = abs(math.sqrt(sum(c * c for c in m)) - math.sqrt(sum(c * c for c in s[:3])))
                wdr = max(wdr, dr)
                if ang > worst:
                    worst, wj = ang, j
            print("  %-10s %4d pts  max %.4f deg at %s   max |dr| %.1f km"
                  % (mid, len(hz), worst, jd_to_date(wj), wdr))


if __name__ == "__main__":
    main()
