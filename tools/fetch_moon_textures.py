"""Download raw source maps for moon / Pluto textures into data-raw/textures/<id>/.

Sources (all official NASA / JPL / USGS):
  * USGS Astrogeology planetary WMS (planetarymaps.usgs.gov/cgi-bin/mapserv)
    - requested in EPSG:4326 with bbox in 0..360 degrees; the server caps each
      request at 4096 px, so large maps are fetched as a grid of tiles.
  * USGS mosaic files (planetarymaps.usgs.gov/mosaic/..., redirects to the
    USGS-run asc-pds-services S3 bucket) and their ISIS/PDS labels.
  * NASA Photojournal / NASA 3D Resources assets (assets.science.nasa.gov).

Usage:
  python -I tools/fetch_moon_textures.py <raw_root> [body ...]

Each body gets its own folder; a manifest.json is written alongside with the
exact URLs fetched.  Files that already exist are not downloaded again.
"""
import json
import os
import sys
import time
import urllib.request

WMS = "https://planetarymaps.usgs.gov/cgi-bin/mapserv"
MOSAIC = "https://planetarymaps.usgs.gov/mosaic/"
NASA3D = "https://assets.science.nasa.gov/content/dam/science/cds/3d/resources/image/"
PJ = "https://assets.science.nasa.gov/content/dam/science/psd/photojournal/pia/"

MAX_BYTES = 150 * 1024 * 1024

# grid = (cols, rows) of 4096x2048-ish WMS tiles covering 0..360 x -90..90
BODIES = {
    "io": dict(wms=("/maps/jupiter/io_simp_cyl.map", "SSI_VGR_color"), grid=(2, 2),
               labels=["Io_GalileoSSI-Voyager_Global_Mosaic_ClrMerge_1km.lbl"]),
    "europa": dict(wms=("/maps/jupiter/europa_simp_cyl.map", "GALILEO_VOYAGER"), grid=(2, 2),
                   labels=["Europa_Voyager_GalileoSSI_global_mosaic_500m.lbl"]),
    "ganymede": dict(wms=("/maps/jupiter/ganymede_simp_cyl.map", "GALILEO_VOYAGER"), grid=(2, 2),
                     labels=["Ganymede_Voyager_GalileoSSI_global_mosaic_1km.lbl"]),
    "callisto": dict(wms=("/maps/jupiter/callisto_simp_cyl.map", "GALILEO_VOYAGER"), grid=(2, 2),
                     labels=["Callisto_Voyager_GalileoSSI_global_mosaic_1km.lbl"]),
    "pluto": dict(files=[PJ + "pia11/pia11707/PIA11707.tif"],
                  labels=["Pluto_NewHorizons_Global_Mosaic_300m_Jul2017_8bit.lbl"]),
    "charon": dict(wms=("/maps/pluto/charon_simp_cyl.map", "NEWHORIZONS_CHARON_MOSAIC"), grid=(2, 2),
                   labels=["Charon_NewHorizons_Global_Mosaic_300m_Jul2017_8bit.lbl"]),
    "triton": dict(wms=("/maps/neptune/triton_simp_cyl.map", "TRITON_VOYAGER2"), grid=(2, 2),
                   labels=["Triton_Voyager2_ClrMosaic_GlobalFill_600m.lbl"]),
    # PIA17214 "Mimas Global Map - June 2017" (16 ppd, NASA/JPL-Caltech/SSI).
    # The USGS WMS layers (CASSINI_VOYAGER, CASSINI_MIMAS_MOSAIC) were also
    # inspected but are lower quality / DLR-credited respectively.
    "mimas": dict(files=[PJ + "pia18/pia18437/PIA18437.jpg", PJ + "pia17/pia17214/PIA17214.tif"]),
    "enceladus": dict(files=[PJ + "pia18/pia18435/PIA18435.jpg"],
                      labels=["Enceladus_Cassini_mosaic_global_110m.lbl"]),
    "tethys": dict(files=[PJ + "pia18/pia18439/PIA18439.jpg"],
                   labels=["Tethys_Cassini_mosaic_global_293m.lbl"]),
    "dione": dict(files=[PJ + "pia18/pia18434/PIA18434.jpg"],
                  labels=["Dione_Cassini_Voyager_mosaic_global_154m.lbl"]),
    "rhea": dict(files=[PJ + "pia18/pia18438/PIA18438.jpg"],
                 labels=["Rhea_Cassini_Voyager_mosaic_global_417m.lbl"]),
    "iapetus": dict(files=[PJ + "pia18/pia18436/PIA18436.jpg"],
                    labels=["Iapetus_Cassini_Voyager_mosaic_global_783m.lbl"]),
    "miranda": dict(files=[NASA3D + "uranus---miranda/Uranus%20-%20Miranda.tif"]),
    "ariel": dict(files=[NASA3D + "uranus---ariel/Uranus%20-%20Ariel.jpg"]),
    "umbriel": dict(files=[NASA3D + "uranus---umbriel/Uranus%20-%20Umbriel.tif"]),
    "titania": dict(files=[NASA3D + "uranus---titania/Uranus%20-%20Titania.tif"]),
    "oberon": dict(files=[NASA3D + "uranus---oberon/Uranus%20-%20Oberon.tif"]),
    "phobos": dict(files=[MOSAIC + "Phobos_Viking_Mosaic_40ppd_DLRcontrol.tif"],
                   labels=["Phobos_Viking_Mosaic_40ppd_DLRcontrol.lbl"]),
    "deimos": dict(files=[NASA3D + "mars---deimos/Mars%20-%20Deimos.tif"]),
}

UA = {"User-Agent": "Mozilla/5.0 (texture-fetch script)"}


def fetch(url, dest):
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        print("  have", os.path.basename(dest))
        return
    req = urllib.request.Request(url, headers=UA)
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                ctype = r.headers.get("Content-Type", "")
                clen = int(r.headers.get("Content-Length") or 0)
                if clen > MAX_BYTES:
                    raise RuntimeError(f"refusing {clen} bytes > limit: {url}")
                data = b""
                while True:
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    data += chunk
                    if len(data) > MAX_BYTES:
                        raise RuntimeError("download exceeded size limit")
            if "xml" in ctype and dest.endswith(".png"):
                raise RuntimeError("WMS error: " + data[:400].decode("utf-8", "replace"))
            with open(dest + ".part", "wb") as f:
                f.write(data)
            os.replace(dest + ".part", dest)
            print(f"  got  {os.path.basename(dest)} ({len(data)} bytes, {ctype})")
            return
        except RuntimeError:
            raise
        except Exception as e:  # noqa: BLE001  network hiccup -> retry
            print("  retry", attempt + 1, e)
            time.sleep(3)
    raise RuntimeError("failed: " + url)


def wms_url(mapfile, layer, x0, y0, x1, y1, w, h):
    return (f"{WMS}?map={mapfile}&service=WMS&version=1.1.1&request=GetMap&layers={layer}"
            f"&styles=&srs=EPSG:4326&bbox={x0},{y0},{x1},{y1}&width={w}&height={h}&format=image/png")


def main():
    root = sys.argv[1]
    names = sys.argv[2:] or list(BODIES)
    for name in names:
        spec = BODIES[name]
        d = os.path.join(root, name)
        os.makedirs(d, exist_ok=True)
        print(name)
        manifest = {"body": name, "files": []}
        if "wms" in spec:
            mapfile, layer = spec["wms"]
            cols, rows = spec["grid"]
            # every tile is 4096 px wide with square pixels
            tw = 4096
            th = round(4096 * (180 / rows) / (360 / cols))
            for r in range(rows):
                for c in range(cols):
                    x0 = 360 * c / cols
                    x1 = 360 * (c + 1) / cols
                    y1 = 90 - 180 * r / rows
                    y0 = 90 - 180 * (r + 1) / rows
                    url = wms_url(mapfile, layer, f"{x0:g}", f"{y0:g}", f"{x1:g}", f"{y1:g}", tw, th)
                    fn = f"wms_{layer}_r{r}c{c}.png"
                    fetch(url, os.path.join(d, fn))
                    manifest["files"].append({"file": fn, "url": url, "bbox_0_360": [x0, y0, x1, y1],
                                              "row": r, "col": c})
            manifest["wms"] = {"map": mapfile, "layer": layer, "grid": [cols, rows],
                               "tile_px": [tw, th]}
        for url in spec.get("files", []):
            fn = urllib.request.unquote(url.rsplit("/", 1)[1]).replace(" ", "_")
            fetch(url, os.path.join(d, fn))
            manifest["files"].append({"file": fn, "url": url})
        for lbl in spec.get("labels", []):
            fetch(MOSAIC + lbl, os.path.join(d, lbl))
            manifest["files"].append({"file": lbl, "url": MOSAIC + lbl})
        with open(os.path.join(d, "manifest.json"), "w", encoding="utf-8") as f:
            json.dump(manifest, f, indent=2)


if __name__ == "__main__":
    main()
