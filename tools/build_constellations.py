"""Build the constellation figures for the simulator (stdlib only).

Usage: python -I tools/build_constellations.py <hygdata.csv[.gz]> <stellarium index.json> <out.json>

The figures (which stars are joined by a line) come from Stellarium's
"modern_iau" sky culture, keyed by Hipparcos number. Each star is placed at its
measured position from the HYG catalogue, the same one the star field uses, so
a line ends exactly on its star. A star with no measured distance is not in the
star field, so the lines to it are left out.

Output: {"Ori": {"name": "Orion", "lines": [[x,y,z, x,y,z, ...], ...]}, ...}
        x/y/z in parsecs, equatorial J2000 (as in stars.bin); each inner list
        is one unbroken chain of stars.
"""
import io
import json
import sys

sys.path.insert(0, __import__("os").path.dirname(__file__))
from build_stars import fnum, open_csv  # noqa: E402


def main():
    hyg, figures, out = sys.argv[1:4]
    place = {}
    with open_csv(hyg) as f:
        import csv
        for row in csv.DictReader(f):
            hip = (row.get("hip") or "").strip()
            if not hip:
                continue
            dist = fnum(row.get("dist"))
            xyz = [fnum(row.get(k)) for k in ("x", "y", "z")]
            if dist is None or dist <= 0 or dist >= 100000 or None in xyz or fnum(row.get("absmag")) is None:
                continue
            place[int(hip)] = xyz

    data = json.load(io.open(figures, encoding="utf-8"))
    result = {}
    kept = dropped = 0
    for con in data["constellations"]:
        abbr = con["id"].split()[-1]
        chains = []
        for line in con.get("lines", []):
            chain = []
            for star in line:
                xyz = place.get(star) if isinstance(star, int) else None
                if xyz is None:
                    # Break the chain here: both lines that met at this star go.
                    dropped += 1
                    if len(chain) >= 6:
                        chains.append(chain)
                    chain = []
                    continue
                chain.extend(float("%.7g" % v) for v in xyz)
            if len(chain) >= 6:
                chains.append(chain)
        kept += sum(len(c) // 3 - 1 for c in chains)
        if chains:
            result[abbr] = {"name": con["common_name"]["native"], "lines": chains}
    with io.open(out, "w", encoding="utf-8", newline="\n") as f:
        json.dump(result, f, ensure_ascii=False, separators=(",", ":"))
    print("%d constellations, %d lines; %d star references without a measured place"
          % (len(result), kept, dropped))


if __name__ == "__main__":
    main()
