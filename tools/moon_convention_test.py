"""Empirically determine the convention of the JPL mean-element table.

Usage:
    python -I tools/moon_convention_test.py data-raw/moons/jpl_sats_elem_table.json data-raw/moons/horizons_cache

Propagates the JPL table elements (epoch 2000-01-01.5 TDB) to J2000 + 0..365 d
under every combination of
  * n = 360/P is the rate of the mean anomaly ("M") or of the mean longitude
    node+w+M ("L"),
  * sign of the argument-of-periapsis precession (w rate = +-360/Papsis),
  * sign of the node precession (node rate = +-360/Pnode),
  * reference-plane X axis = ascending (+) or descending (-) node of the
    reference plane on the ICRF equator,
and compares with Horizons. Prints the best variants per moon.
"""
import itertools
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from moon_orbits_check import moon_position, ang_sep_deg  # noqa: E402

NAME = {401: "phobos", 402: "deimos", 601: "mimas", 602: "enceladus",
        603: "tethys", 604: "dione", 605: "rhea", 606: "titan",
        608: "iapetus", 701: "ariel", 702: "umbriel", 703: "titania",
        704: "oberon", 705: "miranda", 801: "triton", 901: "charon",
        505: "amalthea", 514: "thebe", 506: "himalia",
        607: "hyperion", 609: "phoebe", 610: "janus", 611: "epimetheus",
        616: "prometheus", 617: "pandora"}

# IAU WGCCRE 2015 (Archinal et al. 2018) planet poles at J2000, used for the
# rows whose frame is "equatorial" (the table leaves RA/Dec blank for them).
_N = math.radians(357.85)
# Uranus: the IAU "north" pole (257.311, -15.175) is the negative pole of the
# rotation; JPL's equatorial elements (i ~ 0 for Ariel) are referred to the
# opposite pole (RA+180, -Dec), verified against Horizons.
IAU_POLE = {"Uranus": (257.311 - 180.0, 15.175),
            "Neptune": (299.36 + 0.70 * math.sin(_N), 43.46 - 0.51 * math.cos(_N)),
            "Pluto": (132.993, -6.163)}

# Rows whose frame is "ecliptic" (e.g. Himalia): reference plane = J2000
# ecliptic, pole RA 270, Dec 90 - 23.4392911 (IAU 1976 obliquity at J2000).
ECLIPTIC_POLE = (270.0, 90.0 - 23.4392911)

J2000 = 2451545.0
YEAR = 365.25


def table_pole(row):
    """Reference-plane pole (RA, Dec) in ICRF for a row of the JPL table."""
    if row["poleRA_deg"]:
        return float(row["poleRA_deg"]), float(row["poleDec_deg"])
    if row["frame"].lower() == "ecliptic":
        return ECLIPTIC_POLE
    return IAU_POLE[row["planet"]]


def table_elements(row, ntype, ws, ns, xsign):
    P = float(row["P_days"])
    wrate = 0.0 if row["Papsis_yr"] in ("-", "") or float(row["Papsis_yr"]) == 0 \
        else ws * 360.0 / (float(row["Papsis_yr"]) * YEAR)
    nrate = 0.0 if row["Pnode_yr"] in ("-", "") or float(row["Pnode_yr"]) == 0 \
        else ns * 360.0 / (float(row["Pnode_yr"]) * YEAR)
    n = 360.0 / P
    if ntype == "L":
        n = n - wrate - nrate
    ra, dec = table_pole(row)
    node = float(row["node_deg"])
    if xsign < 0:
        node += 180.0
    return {"epochJD": J2000, "a": float(row["a_km"]), "e": float(row["e"]),
            "w": float(row["w_deg"]), "M": float(row["M_deg"]),
            "i": float(row["i_deg"]), "node": node, "n": n,
            "wRate": wrate, "nodeRate": nrate, "poleRA": ra, "poleDec": dec}


def main():
    with open(sys.argv[1]) as f:
        rows = json.load(f)["rows"]
    cache = sys.argv[2]
    offsets = [0.0, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 365]
    for row in rows:
        name = NAME[int(row["naif"])]
        with open(os.path.join(cache, name + ".json")) as f:
            hz = json.load(f)
        res = []
        for ntype, ws, ns, xs in itertools.product("ML", (1, -1), (1, -1), (1, -1)):
            el = table_elements(row, ntype, ws, ns, xs)
            errs = []
            for d in offsets:
                t = hz["%.6f" % (J2000 + d)][:3]
                errs.append(ang_sep_deg(moon_position(el, J2000 + d), t))
            res.append((max(errs[-4:]), errs, "n=%s w%+d node%+d X%+d" % (ntype, ws, ns, xs)))
        res.sort()
        print("%-10s (P=%s Papsis=%s Pnode=%s)" % (name, row["P_days"], row["Papsis_yr"], row["Pnode_yr"]))
        for r in res[:4]:
            print("   %-24s err(deg) at +%s d: %s" % (r[2], "/".join("%g" % o for o in offsets[:1] + offsets[-4:]),
                                                     " ".join("%.2f" % e for e in r[1][:1] + r[1][-4:])))


if __name__ == "__main__":
    main()
