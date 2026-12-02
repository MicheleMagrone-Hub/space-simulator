"""Build normalised equirectangular moon / Pluto textures from raw downloads.

Output convention (every file):
  * equirectangular, 360 x 180 degrees, north up;
  * longitude 0 at the horizontal centre, EAST longitude increasing to the
    right, +/-180 at both edges (planetocentric, IAU east-positive system,
    which for the synchronous moons puts the sub-planet point at 0).

Usage:
  python -I tools/build_moon_textures.py <raw_root> <out_dir> [--preview DIR] [body ...]

  raw_root  folder with one sub-folder per body (see fetch_moon_textures.py)
  out_dir   where 2k_<id>.jpg / 4k_<id>.jpg are written
  --preview DIR   also write 1024x512 previews annotated with IAU gazetteer
                  features (read from <raw_root>/gazetteer/<BODY>.kmz) so the
                  longitude convention can be checked by eye.

Per-body source conventions are recorded in BODIES below together with the
evidence for them.  Prints a JSON summary (fill fraction etc.) at the end.
"""
import json
import os
import re
import sys
import zipfile

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

Image.MAX_IMAGE_PIXELS = None

# src: how to load.  "wms" = 2x2 / 1x1 WMS tile grid fetched in 0..360 east
#      (bbox longitudes are IAU east-positive; verified against features),
#      otherwise a single file name.
# left: longitude at the LEFT edge of the source in its own numbering.
# dir:  "E" if longitude numbers increase to the right in east-positive
#       terms, "W" if the source is west-positive (numbers increase to the
#       right but they are WEST longitudes).
# k4:   also write a 4k texture (source has >= ~4096 px of real detail).
# nodata: pixel values <= this (all channels) in large connected regions are
#       treated as "no data" and filled.
# minblob: minimum connected no-data area (fraction of image) to count.
# sat:  colour saturation factor applied after loading (1 = unchanged).  The
#       Cassini 2014 colour maps (Schenk/LPI) are IR-green-UV "enhanced"
#       colour; desaturating keeps their real albedo pattern while moving the
#       hues towards the near-neutral natural colour of these icy moons.
# white: also treat pure-white regions as no data (some WMS layers).
# Convention evidence (IAU gazetteer, planetarynames.wr.usgs.gov KMZ, east lon):
#  WMS layers (bbox 0..360 east): Io Pele 104.7E / Loki; Europa Pwyll 88.6E,
#    Tyre, Callanish; Ganymede Osiris, Tros, Gilgamesh; Callisto Valhalla
#    ~57W, Asgard; Charon Nemo/Sadko/Revati/Cora; Triton Ruach Planitia,
#    Mazomba, Leviathan Patera.
#  PIA11707 Pluto: caption puts Sputnik Planitia at centre; 0E at left edge,
#    east to the right (Sputnik 178.7E, Tartarus Dorsa, Elliot all match).
#  PIA18434-18439 (Cassini 2014 colour maps): 0E at left edge, east right
#    (Herschel 112W, Odysseus, Penelope, Evander, Dido, Obatala, Ali Baba,
#    Shahrazad, Engelier, Gerin, Turgis; Iapetus dark side centred ~90W).
#  NASA 3D-resource maps (Uranian moons, Deimos): 0 at centre, east right
#    (Miranda Verona Rupes/Inverness/Arden, Ariel Laica/Kachina, Umbriel
#    Wunda 273.6E, Titania Ursula/Messina, Oberon Hamlet/Othello, Deimos
#    Voltaire/Swift).
#  Phobos Viking mosaic: label CenterLongitude 0 PositiveEast; Stickney 311E.
BODIES = {
    "io":        dict(src="wms", left=0, dir="E", k4=True),
    "europa":    dict(src="wms", left=0, dir="E", k4=True),
    "ganymede":  dict(src="wms", left=0, dir="E", k4=True),
    "callisto":  dict(src="wms", left=0, dir="E", k4=True),
    "pluto":     dict(src="PIA11707.tif", left=0, dir="E", k4=True, nodata=6),
    "charon":    dict(src="wms", left=0, dir="E", k4=True, white=True),
    "triton":    dict(src="wms", left=0, dir="E", k4=True, white=True),
    "mimas":     dict(src="PIA18437.jpg", left=0, dir="E", k4=True, sat=0.3),
    "enceladus": dict(src="PIA18435.jpg", left=0, dir="E", k4=True, sat=0.3),
    "tethys":    dict(src="PIA18439.jpg", left=0, dir="E", k4=True, sat=0.3),
    "dione":     dict(src="PIA18434.jpg", left=0, dir="E", k4=True, sat=0.3),
    "rhea":      dict(src="PIA18438.jpg", left=0, dir="E", k4=True, sat=0.3),
    "iapetus":   dict(src="PIA18436.jpg", left=0, dir="E", k4=True, sat=0.8),
    "miranda":   dict(src="Uranus_-_Miranda.tif", left=-180, dir="E", k4=False),
    "ariel":     dict(src="Uranus_-_Ariel.jpg", left=-180, dir="E", k4=False, nodata=8),
    "umbriel":   dict(src="Uranus_-_Umbriel.tif", left=-180, dir="E", k4=False),
    "titania":   dict(src="Uranus_-_Titania.tif", left=-180, dir="E", k4=False),
    "oberon":    dict(src="Uranus_-_Oberon.tif", left=-180, dir="E", k4=False),
    "phobos":    dict(src="Phobos_Viking_Mosaic_40ppd_DLRcontrol.tif", left=-180, dir="E", k4=True),
    "deimos":    dict(src="Mars_-_Deimos.tif", left=-180, dir="E", k4=False),
}

CONFIG_FILE = "build_config.json"  # optional per-body override in raw folder


def load_source(d, spec):
    if spec["src"] == "wms":
        with open(os.path.join(d, "manifest.json"), encoding="utf-8") as f:
            man = json.load(f)
        cols, rows = man["wms"]["grid"]
        tiles = {}
        for e in man["files"]:
            if "row" in e:
                tiles[(e["row"], e["col"])] = np.asarray(Image.open(os.path.join(d, e["file"])).convert("RGB"))
        th, tw = tiles[(0, 0)].shape[:2]
        img = np.zeros((th * rows, tw * cols, 3), np.uint8)
        for (r, c), t in tiles.items():
            img[r * th:(r + 1) * th, c * tw:(c + 1) * tw] = t
        return repair_wrap_columns(img)
    im = Image.open(os.path.join(d, spec["src"]))
    return np.asarray(im.convert("RGB"))


def repair_wrap_columns(img, k=8):
    """The WMS renders a few blank/half-covered columns at the 0/360 edge of
    some layers (source raster edge).  Replace such columns by interpolating
    across the wrap between the nearest good columns."""
    h, w = img.shape[:2]
    g = img.astype(np.float32).mean(axis=2)
    bad = []
    for side, cols, ref in (("L", range(0, k), k + 2), ("R", range(w - k, w), w - k - 3)):
        refm = g[:, ref].mean()
        for c in cols:
            col = g[:, c]
            if (col >= 254).mean() > 0.3 or (col <= 1).mean() > 0.3 or abs(col.mean() - refm) > 0.1 * max(refm, 1):
                bad.append(c)
    if not bad:
        return img
    badset = set(bad)
    left_good = min(c for c in range(0, k + 1) if c not in badset)          # first good col from left
    right_good = max(c for c in range(w - k - 1, w) if c not in badset)     # last good col from right
    a = img[:, right_good].astype(np.float32)
    b = img[:, left_good].astype(np.float32)
    span = (w - right_good) + left_good
    out = img.copy()
    for c in bad:
        t = ((c - right_good) % w) / span
        out[:, c] = np.clip(a * (1 - t) + b * t + 0.5, 0, 255).astype(np.uint8)
    return out


def to_standard(img, left, direction):
    """Re-index columns so that output col centre lon = -180..180 east."""
    h, w = img.shape[:2]
    lon_out = -180.0 + 360.0 * (np.arange(w) + 0.5) / w
    src_lon = lon_out if direction == "E" else -lon_out
    xs = np.floor(((src_lon - left) / 360.0) % 1.0 * w).astype(int) % w
    return img[:, xs]


def nodata_mask(img, thr, minblob, white=False):
    m = img.max(axis=2) <= thr
    if white:  # some WMS layers render "no data" as pure white
        m |= img.min(axis=2) >= 255 - thr
    lab, n = ndimage.label(m)
    if n == 0:
        return m
    sizes = ndimage.sum(m, lab, index=np.arange(1, n + 1))
    keep = np.zeros(n + 1, bool)
    keep[1:] = sizes >= minblob * m.size
    m = keep[lab]
    # swallow the anti-aliased / limb-darkened rim of the gap
    return ndimage.binary_dilation(m, iterations=max(3, int(m.shape[1] * 0.0015)))


def fill_gaps(img, mask, feather_frac=0.02):
    """Fill mask with mean colour of mapped area and feather the boundary."""
    h, w = mask.shape
    lat = np.deg2rad(90.0 - 180.0 * (np.arange(h) + 0.5) / h)
    wgt = np.cos(lat)[:, None] * np.ones((1, w))
    area_frac = float((wgt * mask).sum() / wgt.sum())
    px_frac = float(mask.mean())
    if not mask.any():
        return img, px_frac, area_frac, None
    valid = ~mask
    mean = (img[valid].astype(np.float64)).mean(axis=0)
    out = img.astype(np.float32)
    out[mask] = mean
    sigma = max(2.0, feather_frac * w)
    # wrap horizontally so the feather crosses the +/-180 seam correctly
    soft = ndimage.gaussian_filter(mask.astype(np.float32), sigma=sigma, mode=("nearest", "wrap"))
    # 2x so the weight is ~1 at the gap edge (no step) and fades out over ~2 sigma
    soft = np.maximum(np.clip(2.0 * soft, 0, 1), mask.astype(np.float32))
    out = out * (1 - soft[..., None]) + mean[None, None, :] * soft[..., None]
    return np.clip(out + 0.5, 0, 255).astype(np.uint8), px_frac, area_frac, mean.round(1).tolist()


def read_gazetteer(raw_root, body):
    p = os.path.join(raw_root, "gazetteer", body.upper() + ".kmz")
    if not os.path.exists(p):
        return []
    z = zipfile.ZipFile(p)
    kml = z.read([n for n in z.namelist() if n.endswith(".kml")][0]).decode("utf-8", "replace")
    feats = []
    for pm in re.findall(r"<Placemark.*?</Placemark>", kml, re.S):
        def g(k):
            m = re.search(r'<SimpleData name="%s">([^<]*)<' % k, pm)
            return m.group(1) if m else None
        try:
            feats.append(dict(name=g("clean_name"), lon=float(g("center_lon")), lat=float(g("center_lat")),
                              diam=float(g("diameter") or 0), type=g("type")))
        except (TypeError, ValueError):
            pass
    return feats


CHECKS = dict(
    io=["Pele", "Loki Patera", "Prometheus", "Tvashtar Paterae"],
    europa=["Pwyll", "Conamara Chaos", "Tyre", "Callanish"],
    ganymede=["Galileo Regio", "Osiris", "Tros", "Gilgamesh"],
    callisto=["Valhalla", "Asgard", "Adlinda"],
    pluto=["Sputnik Planitia", "Tombaugh Regio", "Cthulhu Macula", "Tartarus Dorsa"],
    charon=["Mordor Macula", "Vulcan Planitia", "Dorothy", "Serenity Chasma"],
    triton=["Cipango Planum", "Ruach Planitia", "Leviathan Patera", "Tuonela Planitia"],
    mimas=["Herschel"], enceladus=["Damascus Sulcus", "Samarkand Sulci", "Ali Baba"],
    tethys=["Odysseus", "Ithaca Chasma", "Penelope"], dione=["Evander", "Aeneas", "Padua Chasmata"],
    rhea=["Tirawa", "Inktomi", "Mamaldi"], iapetus=["Cassini Regio", "Turgis", "Engelier", "Roncevaux Terra"],
    miranda=["Inverness Corona", "Arden Corona", "Elsinore Corona", "Verona Rupes"],
    ariel=["Yangoor", "Kachina Chasmata", "Laica"], umbriel=["Wunda", "Vuver", "Skynd"],
    titania=["Gertrude", "Messina Chasmata", "Ursula"], oberon=["Hamlet", "Othello", "Mommur Chasma"],
    phobos=["Stickney", "Hall", "Roche"], deimos=["Voltaire", "Swift"],
)


def write_preview(img, feats, path, radius_km, n=14, checks=()):
    pv = Image.fromarray(img).resize((1024, 512), Image.LANCZOS).convert("RGB")
    d = ImageDraw.Draw(pv)
    for i in range(13):
        x = i * 1024 / 12
        d.line([(x, 0), (x, 511)], fill=(0, 160, 160))
        d.text((x + 2, 500), str(-180 + 30 * i), fill=(0, 255, 255))
    for j in range(1, 6):
        d.line([(0, j * 512 / 6), (1023, j * 512 / 6)], fill=(0, 100, 100))
    skip = ("Linea", "Chasma", "Fossa", "Sulc", "Catena", "Dors", "Rupes", "Fluct", "Mons", "Montes")
    big = sorted([f for f in feats if f["diam"] > 0 and not any(s in (f["type"] or "") for s in skip)
                  and f["name"] not in checks], key=lambda f: -f["diam"])[:n]
    named = [f for f in feats if f["name"] in checks]
    for f in big + named:
        lon = ((f["lon"] + 180) % 360) - 180
        x = (lon + 180) / 360 * 1024
        y = (90 - f["lat"]) / 180 * 512
        r = max(3, f["diam"] / 2 / (2 * np.pi * radius_km) * 1024) if radius_km else 5
        col = (255, 0, 255) if f in named else (255, 0, 0)
        d.ellipse([x - r, y - r * 1, x + r, y + r], outline=col)
        if f in named:
            d.line([(x - 6, y), (x + 6, y)], fill=col)
            d.line([(x, y - 6), (x, y + 6)], fill=col)
        d.text((x + 3, y - 10), f["name"], fill=(255, 255, 0) if f not in named else (255, 128, 255))
    pv.save(path)


RADII_KM = dict(io=1821.5, europa=1560.8, ganymede=2631.2, callisto=2410.3, pluto=1188.3, charon=606,
                triton=1353.4, mimas=198.2, enceladus=252.1, tethys=531.0, dione=561.4, rhea=763.5,
                iapetus=734.5, miranda=235.8, ariel=578.9, umbriel=584.7, titania=788.9, oberon=761.4,
                phobos=11.1, deimos=6.2)


def main():
    args = sys.argv[1:]
    preview = None
    if "--preview" in args:
        i = args.index("--preview")
        preview = args[i + 1]
        del args[i:i + 2]
        os.makedirs(preview, exist_ok=True)
    no_write = "--no-write" in args
    if no_write:
        args.remove("--no-write")
    raw_root, out_dir = args[0], args[1]
    names = args[2:] or list(BODIES)
    summary = {}
    for name in names:
        spec = dict(BODIES[name])
        d = os.path.join(raw_root, name)
        cfg = os.path.join(d, CONFIG_FILE)
        if os.path.exists(cfg):
            with open(cfg, encoding="utf-8") as f:
                spec.update(json.load(f))
        img = load_source(d, spec)
        native = img.shape[1], img.shape[0]
        img = to_standard(img, spec["left"], spec["dir"])
        if spec.get("sat", 1.0) != 1.0:
            f = img.astype(np.float32)
            lum = (f @ np.array([0.299, 0.587, 0.114], np.float32))[..., None]
            img = np.clip(lum + spec["sat"] * (f - lum) + 0.5, 0, 255).astype(np.uint8)
        mask = nodata_mask(img, spec.get("nodata", 2), spec.get("minblob", 0.0005), spec.get("white", False))
        img, pxf, areaf, mean = fill_gaps(img, mask)
        grey = bool(np.abs(img[..., 0].astype(int) - img[..., 2]).max() <= 2 and
                    np.abs(img[..., 0].astype(int) - img[..., 1]).max() <= 2)
        full = Image.fromarray(img)
        outs = []
        sizes = [] if no_write else [(2048, 1024)] + ([(4096, 2048)] if spec["k4"] else [])
        for w, h in sizes:
            tag = "2k" if w == 2048 else "4k"
            p = os.path.join(out_dir, f"{tag}_{name}.jpg")
            full.resize((w, h), Image.LANCZOS).save(p, "JPEG", quality=90, optimize=True)
            outs.append([os.path.basename(p), os.path.getsize(p)])
        if preview:
            write_preview(img, read_gazetteer(raw_root, name), os.path.join(preview, f"pv_{name}.png"),
                          RADII_KM.get(name), checks=CHECKS.get(name, ()))
        summary[name] = dict(native=native, grey=grey, fill_px=round(pxf, 4), fill_area=round(areaf, 4),
                             fill_rgb=mean, outputs=outs, left=spec["left"], dir=spec["dir"])
        print(name, json.dumps(summary[name]), flush=True)
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main()
