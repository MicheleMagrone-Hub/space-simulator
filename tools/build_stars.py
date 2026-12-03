"""Build star data for the simulator from the HYG database CSV (stdlib only).

Usage: python -I tools/build_stars.py <hygdata.csv[.gz]> <output_dir>

Outputs:
  stars.bin         little-endian float32, 5 per star: x, y, z, absmag, ci
                    (x/y/z parsecs, equatorial J2000, +X vernal equinox, +Z north pole)
  stars-named.json  [{name, x, y, z, dist, mag, absmag, ci, spect, con}, ...]
"""
import csv
import gzip
import io
import json
import math
import os
import struct
import sys

DEFAULT_CI = 0.65


def fnum(s):
    s = (s or "").strip()
    if not s:
        return None
    try:
        v = float(s)
    except ValueError:
        return None
    return v if math.isfinite(v) else None


def open_csv(path):
    if path.lower().endswith(".gz"):
        return io.TextIOWrapper(gzip.open(path, "rb"), encoding="utf-8", newline="")
    return open(path, "r", encoding="utf-8", newline="")


# Spectral types the catalogue gives in a form that reads wrongly on the card.
# Capella: the catalogue has "M1: comp" (a composite spectrum); it is a pair of
# yellow giants, G8III and G0III.
SPECT_FIXES = {"Capella": "G8III+G0III"}


def main():
    src, out_dir = sys.argv[1], sys.argv[2]
    os.makedirs(out_dir, exist_ok=True)
    pack = struct.Struct("<5f").pack
    count = skipped = placeholder = 0
    named = []
    with open_csv(src) as f, open(os.path.join(out_dir, "stars.bin"), "wb") as out:
        for row in csv.DictReader(f):
            proper = (row.get("proper") or "").strip()
            dist = fnum(row.get("dist"))
            if proper == "Sol" or dist == 0.0:
                continue
            x, y, z = fnum(row.get("x")), fnum(row.get("y")), fnum(row.get("z"))
            absmag = fnum(row.get("absmag"))
            if None in (x, y, z, absmag):
                skipped += 1
                continue
            # No measured distance: the catalogue files such stars at a
            # placeholder 100,000 parsecs. Their true place is unknown, so they
            # are left out rather than drawn somewhere they are not.
            if dist is None or dist >= 100000:
                placeholder += 1
                continue
            # A star with no measured colour is drawn with a Sun-like one, but
            # the named list keeps the gap (None) so the information card does
            # not show a temperature and radius worked out from a made-up colour.
            raw_ci = fnum(row.get("ci"))
            ci = DEFAULT_CI if raw_ci is None else raw_ci
            out.write(pack(x, y, z, absmag, ci))
            count += 1
            if proper:
                named.append({
                    "name": proper,
                    "x": x, "y": y, "z": z,
                    "dist": dist,
                    "mag": fnum(row.get("mag")),
                    "absmag": absmag,
                    "ci": raw_ci,
                    "spect": SPECT_FIXES.get(proper, (row.get("spect") or "").strip()),
                    "con": (row.get("con") or "").strip(),
                })
    with open(os.path.join(out_dir, "stars-named.json"), "w", encoding="utf-8") as f:
        json.dump(named, f, ensure_ascii=False, separators=(",", ":"))
    print(f"stars written: {count}  skipped (missing data): {skipped}  "
          f"left out (no measured distance): {placeholder}  named: {len(named)}")
    for s in named:
        if s["name"] in ("Sirius", "Vega", "Polaris", "Betelgeuse"):
            print(f"  {s['name']}: dist={s['dist']} mag={s['mag']} absmag={s['absmag']} "
                  f"ci={s['ci']} xyz=({s['x']}, {s['y']}, {s['z']})")


if __name__ == "__main__":
    main()
