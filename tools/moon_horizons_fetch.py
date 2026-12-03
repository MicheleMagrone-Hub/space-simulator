"""Fetch planet-centred ICRF state vectors of planetary moons from JPL Horizons.

Usage:
    python -I tools/moon_horizons_fetch.py <cache_dir> [moon ...]
    python -I tools/moon_horizons_fetch.py <validation_dir> --validation [moon ...]
    python -I tools/moon_horizons_fetch.py <cache_dir> --dense <step> moon ...

Default mode: fit samples (truth dates, J2000 + offsets, a geometric cluster
around 2030-07-01 and a 10-day grid 2020-2041).
--validation: the independent check grid used by moon_orbits_check.py, every
53 d from JD 2458854.731 (2020-01-06 05:32) to 2466115.731, off the fit grid.
--dense <step>: add a finer regular grid 2020-2041 (e.g. "1 d") to the cache,
used ("1 d") for the co-orbital moons Janus/Epimetheus (orbit swaps) and for
Hyperion (orbit changed by Titan at every conjunction, ~64 d).

Writes <cache_dir>/<moon>.json = {"<jd>": [x, y, z, vx, vy, vz], ...}
(km, km/s, ICRF/J2000 equatorial axes, centred on the planet body centre,
JD in TDB). Already cached JDs are not requested again. Requests are made
sequentially with pauses; nothing but generic Horizons parameters is sent.
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request

API = "https://ssd.jpl.nasa.gov/api/horizons.api"

MOONS = {
    "phobos": (401, 499), "deimos": (402, 499),
    "mimas": (601, 699), "enceladus": (602, 699), "tethys": (603, 699),
    "dione": (604, 699), "rhea": (605, 699), "titan": (606, 699),
    "iapetus": (608, 699),
    "ariel": (701, 799), "umbriel": (702, 799), "titania": (703, 799),
    "oberon": (704, 799), "miranda": (705, 799),
    "triton": (801, 899), "charon": (901, 999),
    "amalthea": (505, 599), "thebe": (514, 599), "himalia": (506, 599),
    "hyperion": (607, 699), "phoebe": (609, 699), "janus": (610, 699),
    "epimetheus": (611, 699), "prometheus": (616, 699), "pandora": (617, 699),
}

# Truth dates requested by the simulator (00:00 TDB)
TRUTH_JD = [2459001.5,  # 2020-06-01
            2459959.5,  # 2023-01-15
            2461376.5,  # 2026-12-02
            2461479.5,  # 2027-03-15
            2461953.5,  # 2028-07-01
            2462867.5,  # 2031-01-01
            2464946.5]  # 2036-09-10

J2000 = 2451545.0
FIT_CENTER = 2462683.5  # 2030-07-01
GEOM = [0.0, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500,
        1000, 2000, 3800]
EPOCH_TEST = [0.0, 0.25, 0.5, 1, 2, 5, 10, 20, 50, 100, 365]
VALIDATION_JD = [2458854.731 + 53 * k for k in range(138)]


def base_params(naif, center):
    return {
        "format": "json", "COMMAND": "'%d'" % naif, "OBJ_DATA": "'NO'",
        "MAKE_EPHEM": "'YES'", "EPHEM_TYPE": "'VECTORS'",
        "CENTER": "'500@%d'" % center, "REF_PLANE": "'FRAME'",
        "REF_SYSTEM": "'ICRF'", "OUT_UNITS": "'KM-S'", "VEC_TABLE": "'2'",
        "CSV_FORMAT": "'YES'", "TIME_TYPE": "'TDB'",
    }


def request(params):
    url = API + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers={"User-Agent": "python-urllib"})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                data = json.loads(r.read().decode("utf-8"))
            break
        except Exception as exc:  # noqa: BLE001
            print("  retry after error:", exc)
            time.sleep(5 * (attempt + 1))
    else:
        raise RuntimeError("Horizons request failed")
    res = data["result"]
    if "$$SOE" not in res:
        raise RuntimeError("No ephemeris in Horizons output:\n" + res[:2000])
    body = res.split("$$SOE")[1].split("$$EOE")[0]
    out = {}
    for line in body.strip().splitlines():
        f = [s.strip() for s in line.split(",")]
        jd = float(f[0])
        out["%.6f" % jd] = [float(v) for v in f[2:8]]
    return out


def fetch_tlist(naif, center, jds):
    out = {}
    for i in range(0, len(jds), 40):
        chunk = jds[i:i + 40]
        p = base_params(naif, center)
        p["TLIST_TYPE"] = "'JD'"
        p["TLIST"] = " ".join("'%.6f'" % j for j in chunk)
        out.update(request(p))
        time.sleep(1.5)
    return out


def fetch_range(naif, center, start_jd, stop_jd, step):
    p = base_params(naif, center)
    p["START_TIME"] = "'JD %.6f'" % start_jd
    p["STOP_TIME"] = "'JD %.6f'" % stop_jd
    p["STEP_SIZE"] = "'%s'" % step
    out = request(p)
    time.sleep(1.5)
    return out


def main():
    cache = sys.argv[1]
    os.makedirs(cache, exist_ok=True)
    args = sys.argv[2:]
    mode, step = "fit", None
    if args and args[0] == "--validation":
        mode, args = "validation", args[1:]
    elif args and args[0] == "--dense":
        mode, step, args = "dense", args[1], args[2:]
    only = args or list(MOONS)
    for name in only:
        naif, center = MOONS[name]
        path = os.path.join(cache, name + ".json")
        have = {}
        if os.path.exists(path):
            with open(path) as f:
                have = json.load(f)
        if mode == "validation":
            missing = [j for j in VALIDATION_JD if "%.6f" % j not in have]
            print(name, "validation missing:", len(missing))
            if missing:
                have.update(fetch_tlist(naif, center, missing))
            with open(path, "w") as f:
                json.dump(have, f, indent=0, sort_keys=True)
            continue
        if mode == "dense":
            # split into ~2000-line requests to stay well inside API limits
            days = float(step.split()[0])
            span = 2000 * days
            t0 = 2458849.5
            while t0 < 2466520.5:
                t1 = min(t0 + span, 2466520.5)
                n = int(round((t1 - t0) / days))
                if any("%.6f" % (t0 + k * days) not in have for k in range(n + 1)):
                    print(name, "dense grid", step, t0, t1)
                    have.update(fetch_range(naif, center, t0, t1, step))
                t0 = t1
            with open(path, "w") as f:
                json.dump(have, f, indent=0, sort_keys=True)
            print(name, "total samples:", len(have))
            continue
        want = set(TRUTH_JD)
        want |= {J2000 + d for d in EPOCH_TEST}
        want |= {FIT_CENTER + s * d for d in GEOM for s in (1, -1)}
        missing = sorted(j for j in want if "%.6f" % j not in have)
        print(name, "tlist missing:", len(missing))
        if missing:
            have.update(fetch_tlist(naif, center, missing))
        if "%.6f" % 2458849.5 not in have:
            print(name, "fetching 10-day grid 2020-2041")
            have.update(fetch_range(naif, center, 2458849.5, 2466520.5, "10 d"))
        with open(path, "w") as f:
            json.dump(have, f, indent=0, sort_keys=True)
        print(name, "total samples:", len(have))


if __name__ == "__main__":
    main()
