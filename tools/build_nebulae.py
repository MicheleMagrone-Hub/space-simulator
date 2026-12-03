"""Build data-raw/nebulae/nebulae.json from the curated table below,
data-raw/nebulae/distances.json (literature distances) and image-page metadata
fetched by tools/nebula_images.py / tools/nebula_commons.py (cached pages).
Sends HEAD requests for the chosen image files (no image download).

  python -I tools/build_nebulae.py
"""
import json
import math
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nebula_images as NI  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "data-raw", "nebulae")
PC_TO_LY = 3.261564

# id, name, catalog, type, raDeg, decDeg, coordSrc, [maj,min] arcmin, sizeSrc, colours, notes, image
# image: ("dj", "archive:id", coversWhole, colourNote, imageNote)  or
#        ("commons", "File:...", coversWhole, colourNote, imageNote)
S = "SIMBAD"
O = "OpenNGC"
TABLE = [
    # ---------------- emission / H II ----------------
    ("orion", "Orion Nebula", ["M42", "NGC 1976"], "emission", 83.8201, -5.3876, S, [90, 60], O + " (LBN)",
     "red H-alpha with green-teal O III core around the Trapezium, blue reflection fringes",
     "M43 (NGC 1982) is the detached northern lobe.",
     ("dj", "eso:eso1723a", False, "near-natural colour (g, r + H-alpha)",
      "Covers M42 and M43 but not the faintest outer loop of the 90 arcmin LBN extent.")),
    ("lagoon", "Lagoon Nebula", ["M8", "NGC 6523", "NGC 6530"], "emission", 270.904, -24.387, S, [45, 30], O,
     "pink-red H-alpha with dark dust lanes, bright 'Hourglass' core",
     "Faint outer emission extends to ~90 x 40 arcmin in deep images.",
     ("dj", "eso:eso1403a", True, "near-natural colour (u, g, r, i + H-alpha)", "")),
    ("eagle", "Eagle Nebula", ["M16", "NGC 6611", "IC 4703"], "emission", 274.6880, -13.7920, S, [35, 28], "SEDS Messier catalogue (approx.)",
     "red H-alpha with dark pillars (Pillars of Creation), blue-white cluster stars",
     "Angular size is the commonly quoted visual extent; deep images show emission to ~70 arcmin.",
     ("dj", "eso:eso0926a", True, "natural colour (B, V, R)", "")),
    ("omega", "Omega / Swan Nebula", ["M17", "NGC 6618"], "emission", 275.196, -16.172, S, [11, 11], "SEDS Messier catalogue",
     "bright pink-red H-alpha bar with white core, faint red halo",
     "Coordinates are SIMBAD's for the NGC 6618 cluster (M17 resolves to it). Fainter emission extends to ~40 arcmin.",
     ("dj", "eso:eso1119a", True, "near-natural colour (g, r, i)", "")),
    ("trifid", "Trifid Nebula", ["M20", "NGC 6514"], "emission", 270.675, -22.972, S, [28, 28], O,
     "red H-alpha emission split by three dark lanes, blue reflection nebula to the north",
     "Combined emission + reflection nebula.",
     ("dj", "noirlab:noirlab2521ah", False, "near-natural colour (u, g, r, i)",
      "24.9 arcmin field: covers the emission lobe and most of the blue reflection part, edges of the 28 arcmin extent cut.")),
    ("carina", "Carina Nebula", ["NGC 3372"], "emission", 161.25929, -59.69994, S, [120, 120], O,
     "red-orange H-alpha with dark dust lanes (Keyhole), strong O III teal near Eta Carinae",
     "One of the largest and brightest H II regions in the Galaxy.",
     ("dj", "eso:eso0905b", True, "approximate natural colour from DSS2 blue + near-infrared plates",
      "Wide DSS2 field (4.6 x 4.8 deg); higher-detail VST image eso1250a covers only the central 62 x 66 arcmin.")),
    ("rosette", "Rosette Nebula", ["NGC 2237", "NGC 2238", "NGC 2239", "NGC 2246", "NGC 2244"], "emission", 97.65042, 4.98072, S, [80, 60], "Wikipedia/OpenNGC (approx.)",
     "deep red H-alpha ring with central cavity, faint teal O III inside",
     "NGC 2244 is the central cluster that hollowed out the ring.",
     ("dj", "noirlab:noirlab2424a", True, "narrowband false colour (S II, O III, H-alpha)",
      "Only whole-object Rosette in the allowed archives with coordinates; a natural-colour CC0/CC BY-SA option exists on Commons (e.g. 'Rosette nebula tõrva.jpg', Taavi Niittee, CC BY-SA 4.0) but has no astrometry.")),
    ("north-america", "North America Nebula", ["NGC 7000", "Caldwell 20"], "emission", 314.696, 44.330, S, [120, 100], "Wikipedia (approx.)",
     "red H-alpha 'continent' with a dark 'Gulf of Mexico' dust lane",
     "The Pelican Nebula (IC 5070) is part of the same H II complex, separated by the dark cloud L935.",
     ("dj", "noirlab:noao-n7000mosblock", True, "natural colour (RGB)", "Includes the Pelican Nebula.")),
    ("tarantula", "Tarantula Nebula", ["NGC 2070", "30 Doradus"], "emission", 84.675, -69.100, S, [16, 16], O + " (bright nebula; faint outer filaments extend to ~40 x 25 arcmin)",
     "pink-red H-alpha filaments around the blue super-cluster R136, teal O III core",
     "In the Large Magellanic Cloud; distance is the LMC distance (depth offset of 30 Dor ignored).",
     ("dj", "eso:eso1816a", True, "near-natural colour (g, r + H-alpha)", "")),
    ("heart", "Heart Nebula", ["IC 1805", "Sh2-190"], "emission", 38.2100, 61.4711, S, [150, 150], "Wikipedia (approx.)",
     "red H-alpha heart shape around the Melotte 15 cluster",
     "",
     ("commons", "File:Heart Nebula (2020-08-11).jpg", True, "narrowband false colour (H-alpha, O III, S II)",
      "Wikimedia Commons, amateur image: no sky position / orientation / field of view given. NOIRLab noao-ic1805 has astrometry but only covers the central 36 arcmin.")),
    ("cats-paw", "Cat's Paw Nebula", ["NGC 6334"], "emission", 260.21842, -36.13067, S, [35, 20], "approx. visual extent (no reliable catalogue value)",
     "red H-alpha 'paw pads' with dark dust",
     "OpenNGC lists it wrongly as SNR with 8.4 arcmin; the angular size here is approximate.",
     ("dj", "eso:eso1003a", True, "natural colour (B, V, R + H-alpha)", "")),
    ("lobster", "Lobster / War and Peace Nebula", ["NGC 6357"], "emission", 261.185, -34.203, S, [40, 30], "approx. visual extent (no reliable catalogue value)",
     "red H-alpha with bright bubbles around Pismis 24, dark lanes",
     "Coordinates are SIMBAD's for the cluster; angular size approximate.",
     ("dj", "noirlab:noirlab2221a", True, "near-natural colour (g, i + H-alpha)", "")),
    ("flame", "Flame Nebula", ["NGC 2024"], "emission", 85.429, -1.842, S, [30, 30], O,
     "orange-yellow glow crossed by a dark branching dust lane",
     "Next to Alnitak; the Horsehead lies 0.6 deg to the south.",
     ("commons", "File:Horsehead Nebula and Flame Nebula.jpg", True, "natural colour (amateur RGB, likely with H-alpha)",
      "Wikimedia Commons, no sky position / orientation / field of view given. Image also contains the Horsehead and IC 434. ESO's eso0949n covers it with astrometry but is infrared false colour.")),
    ("california", "California Nebula", ["NGC 1499", "Sh2-220"], "emission", 60.825, 36.422, S, [160, 40], O,
     "faint red H-alpha strip",
     "Ionised by Xi Persei.",
     ("dj", "noirlab:noao-n1499block", True, "natural colour (RGB)", "Small image (1172 x 1743 px).")),
    ("running-chicken", "Running Chicken Nebula", ["IC 2944", "IC 2948", "Gum 42"], "emission", 174.58333, -63.37278, S, [75, 60], "approx. visual extent",
     "red-pink H-alpha with small dark Thackeray's globules",
     "Angular size approximate.",
     ("dj", "eso:eso2320a", True, "near-natural colour (u, g, r + H-alpha)", "")),
    ("elephant-trunk", "IC 1396 / Elephant's Trunk", ["IC 1396", "IC 1396A", "Sh2-131"], "emission", 324.7450, 57.5139, S, [170, 140], "Wikipedia (approx.)",
     "red H-alpha with a dark, bright-rimmed dust trunk",
     "The Elephant's Trunk (IC 1396A) is one globule at the western edge of the large IC 1396 H II region.",
     ("dj", "noirlab:noao-ic1396", False, "near-natural colour (B, i + H-alpha)",
      "PARTIAL: covers only the Elephant's Trunk (22 arcmin) of the ~170 arcmin region; centre is offset from the region centre.")),
    ("bubble", "Bubble Nebula", ["NGC 7635", "Sh2-162"], "emission", 350.2012, 61.2017, S, [15, 8], O,
     "blue-white wind-blown bubble inside red H-alpha cloud",
     "Blown by the O star BD+60 2522.",
     ("dj", "noirlab:noao1207a", True, "natural colour (g, r, i)", "")),
    # ---------------- reflection ----------------
    ("pleiades", "Pleiades reflection nebulosity", ["M45", "Melotte 22", "NGC 1435 (Merope Nebula)"], "reflection", 56.6008, 24.1139, S, [110, 110], "cluster diameter (approx.)",
     "blue starlight scattered by dust, wispy streaks around Merope and Maia",
     "The dust is an unrelated cloud the cluster is passing through.",
     ("dj", "noirlab:noao-m45", False, "natural colour (B, V, I)",
      "69 x 50 arcmin: covers the bright stars and the Merope/Maia nebulosity, not the full cluster.")),
    ("witch-head", "Witch Head Nebula", ["IC 2118", "NGC 1909"], "reflection", 76.2310, -7.2656, O, [180, 60], "Wikipedia (approx.)",
     "faint blue reflection lit by Rigel",
     "Coordinates from OpenNGC (IC 2118).",
     ("dj", "noirlab:noao-ic2118calvert", False, "natural colour (RGB)",
      "88 x 131 arcmin: covers the 'head' and most of the body; small image (967 x 1437 px).")),
    ("m78", "Messier 78", ["M78", "NGC 2068"], "reflection", 86.6908, 0.0792, S, [8, 6], "SEDS Messier catalogue",
     "blue reflection with dark dust lanes",
     "Part of Orion B.",
     ("dj", "eso:eso1105a", True, "natural colour (B, V, R)", "")),
    ("iris", "Iris Nebula", ["NGC 7023", "Caldwell 4"], "reflection", 315.4037, 68.1633, S, [18, 18], "Wikipedia (OpenNGC: 10 x 8)",
     "blue reflection around HD 200775 with brown-red dust and faint red fluorescence",
     "",
     ("dj", "noirlab:noao-ngc7023", True, "natural colour (B, V, ...)", "")),
    ("rho-oph", "Rho Ophiuchi Nebula", ["IC 4604"], "reflection", 246.3799, -23.4366, O, [60, 25], O,
     "blue reflection around rho Oph, next to yellow (Antares) and red emission in the wider complex",
     "Coordinates from OpenNGC.",
     ("dj", "eso:eso1604d", True, "approximate natural colour from DSS2 plates",
      "Wide DSS2 field (2.6 deg) includes the dark cloud complex.")),
    # ---------------- planetary ----------------
    ("ring", "Ring Nebula", ["M57", "NGC 6720"], "planetary", 283.3962365, 33.0291342, S, [1.4, 1.0], "main ring (halo ~3.8')",
     "teal-green O III interior, red N II / H-alpha outer ring",
     "A faint outer halo extends to ~3.8 arcmin.",
     ("dj", "hubble:heic1310a", True, "narrowband, close to natural (O III blue-green, H-alpha/N II red)",
      "Covers the main ring; the faint outer halo is cut.")),
    ("helix", "Helix Nebula", ["NGC 7293", "Caldwell 63"], "planetary", 337.4106059, -20.8371520, S, [16.3, 16.3], O,
     "blue-teal O III centre, red H-alpha / N II ring",
     "Outer arcs extend to ~25 arcmin.",
     ("dj", "eso:eso0907a", True, "natural colour (B, V, R + narrowband)", "")),
    ("dumbbell", "Dumbbell Nebula", ["M27", "NGC 6853"], "planetary", 299.9015133, 22.7211977, S, [8.0, 5.7], "Wikipedia",
     "red H-alpha 'apple core' with teal O III, faint outer halo",
     "",
     ("dj", "noirlab:noao-m27-kpno-mayall-4-m", True, "narrowband false colour (O III, S II, H-alpha)",
      "ESO eso9846a (natural-ish VLT) only covers 6.8 arcmin.")),
    ("cats-eye", "Cat's Eye Nebula", ["NGC 6543"], "planetary", 269.6391832, 66.6329863, S, [0.62, 0.54], "SIMBAD (bright core; halo ~5.8')",
     "teal-green O III core with red N II knots, faint red halo",
     "Bright core only 0.6 arcmin; a faint halo of ~5.8 arcmin surrounds it.",
     ("dj", "hubble:heic0414b", True, "narrowband false colour (O III, N II)",
      "Nordic Optical Telescope image showing core and outer halo.")),
    ("owl", "Owl Nebula", ["M97", "NGC 3587"], "planetary", 168.6988012, 55.0190230, S, [3.4, 3.3], "SIMBAD",
     "pale green-teal O III disc with two dark 'eyes'",
     "",
     ("dj", "noirlab:geminiann10008a", True, "near-natural colour (g, r, i + narrowband)", "Small file (651 KB, 2339 px).")),
    ("butterfly", "Butterfly / Bug Nebula", ["NGC 6302"], "planetary", 258.4354, -37.1031, S, [2.0, 0.8], "approx. lobe extent from Hubble/Gemini images",
     "red-brown H-alpha / N II lobes, white-blue hot core, dark dust torus",
     "Angular size approximate (SIMBAD 0.47', OpenNGC 0.74' refer to the bright core).",
     ("dj", "noirlab:noirlab2530a", True, "narrowband (O III, H-alpha, ...)", "")),
    ("southern-ring", "Southern Ring Nebula", ["NGC 3132", "Eight-Burst Nebula"], "planetary", 151.7573568, -40.4364251, S, [1.4, 0.9], "Wikipedia (approx.)",
     "blue-teal O III interior, orange-red outer shell",
     "",
     ("dj", "eso:ngc3132-cc", True, "visible light, filters not stated by ESO",
      "ESO page gives no filter list or instrument. Webb weic2207b has full metadata but is infrared false colour.")),
    ("eskimo", "Eskimo / Clown-face Nebula", ["NGC 2392", "Caldwell 39"], "planetary", 112.2948631, 20.9117986, S, [0.8, 0.8], "OpenNGC (0.86')",
     "blue-teal O III inner shell, orange-red N II filaments in the outer 'hood'",
     "",
     ("dj", "hubble:heic9910a", True, "narrowband false colour (He II, O III, H-alpha, N II)", "Small file (1500 px).")),
    ("ant", "Ant Nebula", ["Mz 3", "Menzel 3", "PN G331.7-01.0"], "planetary", 244.3057981, -51.9863089, S, [0.42, 0.2], "SIMBAD (approx.)",
     "red-orange H-alpha / N II bipolar lobes",
     "",
     ("dj", "hubble:heic0101a", True, "narrowband false colour (O III, H-alpha, N II, S II)", "Small image (1072 x 708 px).")),
    # ---------------- supernova remnants ----------------
    ("crab", "Crab Nebula", ["M1", "NGC 1952"], "supernova remnant", 83.6324, 22.0174, S, [7, 5], S,
     "orange-red filaments (H-alpha, S II) around a blue-white synchrotron glow",
     "Remnant of SN 1054; Crab pulsar at centre.",
     ("dj", "eso:eso9948f", True, "near-natural colour (B, R + S II)", "")),
    ("veil", "Veil Nebula / Cygnus Loop", ["NGC 6960", "NGC 6992", "NGC 6995", "IC 1340"], "supernova remnant", 312.75, 30.67, S, [230, 160], S,
     "thin filaments: red H-alpha and teal-blue O III",
     "Coordinates are the SIMBAD centre of the Cygnus Loop.",
     ("dj", "noirlab:noao1209a", True, "narrowband false colour (O III, S II, H-alpha)",
      "173 x 174 arcmin field: covers nearly all of the loop.")),
    ("vela", "Vela Supernova Remnant", ["SNR G263.9-03.3"], "supernova remnant", 128.50, -45.83, S, [255, 255], S,
     "faint red H-alpha and teal O III filaments",
     "Vela pulsar inside. Overlaps with the more distant Puppis A remnant.",
     ("dj", "eso:velasnrlasilla", False, "natural colour (amateur astrophotograph, filters not stated)",
      "216 x 145 arcmin field covers most of the ~4 deg remnant. ESO quotes orientation as '361.5 deg left', normalised here to -1.5.")),
    ("cas-a", "Cassiopeia A", ["Cas A", "3C 461", "SNR G111.7-02.1"], "supernova remnant", 350.8584, 58.8113, S, [5, 5], S,
     "faint optical knots (red/orange S II, O III); bright in X-ray and radio",
     "Optically faint; famous in X-ray/radio images.",
     ("dj", "webb:weic2311c", True, "broadband false colour (Hubble R, I, Z mapped to blue/green/red)", "")),
    ("simeis-147", "Simeis 147 / Spaghetti Nebula", ["Sh2-240", "SNR G180.0-01.7"], "supernova remnant", 84.75, 27.833333, S, [180, 180], S,
     "faint red H-alpha filaments",
     "Very faint, ~3 deg wide.",
     ("commons", "File:Simeis 147.jpg", True, "natural colour with H-alpha enhancement (amateur)",
      "Wikimedia Commons (Rogelio Bernal Andreo), no sky position / orientation / field of view given.")),
    # ---------------- dark ----------------
    ("horsehead", "Horsehead Nebula", ["Barnard 33", "in IC 434"], "dark", 85.2458, -2.4583, S, [6, 4], S,
     "black dust silhouette against red H-alpha of IC 434",
     "",
     ("dj", "eso:eso0202a", True, "natural colour (B, V, R)", "")),
    ("coalsack", "Coalsack Nebula", ["Caldwell 99"], "dark", 187.829, -63.743, S, [420, 300], "Wikipedia (approx. 7 x 5 deg)",
     "dark patch against the Milky Way star field",
     "",
     ("dj", "eso:yb_southern_cross_cc", True, "natural colour (wide-field photograph)",
      "Wide-field image (24.6 x 16.3 deg) of Crux; the Coalsack is a small part of the frame.")),
    ("pipe", "Pipe Nebula", ["Barnard 59", "Barnard 65-67", "Barnard 78"], "dark", 262.5, -25.0, S, [240, 180], S,
     "dark dust lanes against dense Milky Way star fields",
     "SIMBAD coordinates are rounded (to 0.5 deg).",
     ("dj", "eso:yb", True, "natural colour (wide-field photograph)",
      "No coordinates, field of view or orientation on the ESO page.")),
    ("barnard-68", "Barnard 68", ["B68", "LDN 57"], "dark", 260.6592, -23.8261, S, [4, 4], "approx.",
     "opaque black globule with reddened stars at its edge",
     "",
     ("dj", "eso:eso0102a", True, "natural colour (B, V, I)", "")),
]


def pick_format(r):
    fm = {f["label"]: f for f in r["formats"]}
    W, H = r.get("origW"), r.get("origH")
    large = fm.get("Large JPEG")
    pub = fm.get("Publication JPEG")

    def mb(f):
        v, u = f["size"].replace("\xa0", " ").split()
        return float(v) * {"KB": 1e-3, "MB": 1, "GB": 1e3}[u]
    if large and W and max(W, H) <= 4700 and mb(large) <= 15:
        return large, W, H, True
    if pub:
        # djangoplicity "Publication JPEG" assumed resized to 4000 px width (not verified)
        if W and W > 4000:
            return pub, 4000, round(H * 4000 / W), False
        return pub, W, H, False
    return large, W, H, True


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    dist = {d["id"]: d for d in json.load(open(os.path.join(OUT, "distances.json"), encoding="utf-8"))}
    commons = {}
    cpath = os.path.join(OUT, "cache", "commons.jsonl")
    for line in open(cpath, encoding="utf-8"):
        c = json.loads(line)
        commons[c["title"]] = c
    out = []
    for (nid, name, cat, typ, ra, dec, csrc, ang, asrc, colours, notes, img) in TABLE:
        d = dist[nid]
        dly = d["distancePc"] * PC_TO_LY
        uly = d["uncertaintyPc"] * PC_TO_LY if d["uncertaintyPc"] is not None else None
        size = [round(dly * math.radians(a / 60), 1 if dly * math.radians(a / 60) < 10 else 0) for a in ang]
        kind, ref, whole, cnote, inote = img
        notes_l = [n for n in [notes] if n]
        if kind == "dj":
            arch, iid = ref.split(":")
            r = NI.info(arch, iid)
            f, w, h, exact = pick_format(r)
            hd = NI.head(f["url"])
            na = r.get("northAngleDeg")
            if na is not None:
                na = ((na + 180) % 360) - 180
            image = {
                "pageUrl": r["pageUrl"], "fileUrl": f["url"], "format": f["label"],
                "widthPx": w, "heightPx": h, "pxExact": exact,
                "fileSizeBytes": hd.get("bytes") if hd.get("bytes", -1) > 0 else None,
                "fileSizeListed": f["size"].replace("\xa0", " "),
                "credit": r["credit"], "licence": r["licence"],
                "fovArcmin": r.get("fovArcmin"),
                "centreRaDeg": r.get("centreRaDeg"), "centreDecDeg": r.get("centreDecDeg"),
                "northAngleDeg": na, "orientationText": r.get("orientationText"),
                "coversWholeObject": whole, "colourNote": cnote,
                "filters": r.get("filters"), "note": inote or None,
            }
            if not exact:
                image["note"] = ((inote + " ") if inote else "") + \
                    "Pixel size derived from original size assuming the archive's Publication JPEG is 4000 px wide (not verified)."
            if image["centreRaDeg"] is None:
                notes_l.append("Image has no sky position / orientation data on its source page.")
        else:
            c = commons[ref]
            hd = NI.head(c["fileUrl"].split("?")[0])
            image = {
                "pageUrl": c["pageUrl"], "fileUrl": c["fileUrl"].split("?")[0], "format": "original",
                "widthPx": c["width"], "heightPx": c["height"], "pxExact": True,
                "fileSizeBytes": hd.get("bytes") if hd.get("bytes", -1) > 0 else c["bytes"],
                "fileSizeListed": None,
                "credit": c["artist"] + " (Wikimedia Commons)", "licence": c["licence"],
                "fovArcmin": None, "centreRaDeg": None, "centreDecDeg": None, "northAngleDeg": None,
                "orientationText": None,
                "coversWholeObject": whole, "colourNote": cnote, "filters": None, "note": inote or None,
            }
            notes_l.append("Image has no sky position / orientation data (Commons amateur image).")
        if d.get("note"):
            notes_l.append("Distance: " + d["note"])
        if not d.get("verified", True):
            notes_l.append("Distance NOT verified against an opened source.")
        out.append({
            "id": nid, "name": name, "catalog": cat, "type": typ,
            "raDeg": ra, "decDeg": dec, "coordSource": csrc + " (J2000/ICRS)",
            "distanceLy": round(dly), "distanceUncertaintyLy": round(uly) if uly is not None else None,
            "distancePc": d["distancePc"], "distanceMethod": d["method"],
            "distanceSource": d["citation"] + " - " + d["url"], "distanceVerified": d.get("verified", True),
            "angularSizeArcmin": ang, "angularSizeSource": asrc, "sizeLy": size,
            "colours": colours, "notes": " ".join(notes_l), "image": image,
        })
        print(f"{nid:16s} {round(dly):>7d} ly  {size}  {image['fileSizeBytes']}  {image['widthPx']}x{image['heightPx']}")
    meta = {
        "description": "Well-known nebulae with real positions, distances, sizes and one reference image each.",
        "generatedBy": "tools/build_nebulae.py",
        "conventions": {
            "raDeg/decDeg": "J2000 / ICRS degrees",
            "sizeLy": "[major, minor] = distanceLy * angularSize (radians); small-angle approximation",
            "northAngleDeg": "rotation of celestial north from image-up as quoted by the source page "
                             "('North is X deg right of vertical' -> +X, 'left' -> -X), normalised to [-180, 180)",
            "fovArcmin": "[width, height] of the image as given by the source page",
            "pxExact": "false = pixel size derived, see image.note",
        },
    }
    with open(os.path.join(OUT, "nebulae.json"), "w", encoding="utf-8") as fo:
        json.dump({"meta": meta, "nebulae": out}, fo, indent=1, ensure_ascii=False)
    print("written", len(out))


if __name__ == "__main__":
    main()
