"""Print a one-line summary per entry of a JSON file produced by
`nebula_images.py info`.  Usage: python -I tools/nebula_images_summary.py <file.json>"""
import json
import sys

sys.stdout.reconfigure(encoding="utf-8")
for r in json.load(open(sys.argv[1], encoding="utf-8")):
    if "error" in r:
        print(r["id"], "ERROR", r["error"])
        continue
    pj = [(f["label"], f["size"]) for f in r["formats"]
          if f["label"] in ("Publication JPEG", "Large JPEG", "Screensize JPEG")]
    print(f"{r['archive']}:{r['id']} | {(r['title'] or '')[:55]} | {r.get('origW')}x{r.get('origH')} "
          f"| fov {r.get('fovArcmin')} | N {r.get('northAngleDeg')} | {r.get('centreRaDeg')} {r.get('centreDecDeg')} "
          f"| {pj} | {(r['filters'] or '')[:140]} | {r['credit']}")
