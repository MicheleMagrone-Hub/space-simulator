"""Turn each nebula's (or galaxy's) reference photograph into the square texture
the game wraps into a 3D cloud.

Usage: python -I tools/build_nebula_textures.py data-raw/nebulae/nebulae.json \
           data-raw/nebulae/images public/textures/nebulae data-raw/nebulae/textures.json

Every output is 2048x2048, centred on the nebula's catalogue position, north
up and east to the left, spanning SPAN times its catalogued size. The photo is
placed on the sky using the position, field of view and orientation published
with it; where a source gives none (marked "placement": "assumed"), the image
is taken to be centred on the nebula, north up, and to span a bit more than it.

Clean-up: the sky background is subtracted so empty space is black, and the
edge of the photograph is faded out along an irregular line. Nothing else is altered. Dark nebulae keep
their background: there it is the bright backdrop that makes the dust visible.

Galaxies (a catalogue file with a "galaxies" list) go through the same steps.
Those with a disc and a known tilt get one more: the photograph is stretched
back along the disc's short axis, so the texture shows the galaxy face-on and
the game can lay it flat on a disc tilted in space the way the real one is.
"""
import io
import json
import os
import sys
import zlib

import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt, gaussian_filter, grey_erosion, map_coordinates

Image.MAX_IMAGE_PIXELS = None
SRC, IMG_DIR, OUT_DIR, MANIFEST = sys.argv[1:5]
# Optional 5th argument: comma-separated ids to rebuild; the others are kept as they are.
ONLY = set(sys.argv[5].split(',')) if len(sys.argv) > 5 else None
N_STANDARD = 2048
N_HIGH = 4096  # for nebulae whose full-resolution original is in images_hi/
HI_DIR = os.path.join(os.path.dirname(os.path.abspath(IMG_DIR)), 'images_hi')
SPAN = 1.25  # texture width / catalogued major axis
GALAXY_SPAN = 1.4  # galaxies fade out well beyond their catalogued size
DISC_TYPES = ('spiral', 'barred spiral', 'lenticular')
# Beyond this tilt a disc is so nearly edge-on that stretching its picture back
# to face-on would smear it into nonsense (the central bulge, which is not flat,
# suffers first); it is treated as tilted this much.
MAX_TILT = 66
# ... except where a sharp, whole-galaxy photograph makes more worthwhile.
TILT_LIMIT = {'andromeda': 75}
# Not classed as spirals in the catalogue, but discs all the same.
FORCE_DISC = {'lmc'}
# A spiral in name, but nearly all bulge: turned face-on it would be an egg.
NEVER_DISC = {'sombrero'}
# Small galaxies photographed against the glow of a big neighbour: that glow is
# measured around them and taken away.
LOCAL_BACKGROUND = {'m32'}
# A disc this close to face-on may be laid flat without knowing which way its
# long axis points (the catalogue has no position angle for some of them).
FLAT_ENOUGH = 35
DEG = np.pi / 180
ARCMIN = DEG / 60
os.makedirs(OUT_DIR, exist_ok=True)


def tangent_to_sky(xi, eta, ra0, dec0):
    """Gnomonic offsets (radians, east and north) about (ra0, dec0) -> RA, Dec."""
    rho = np.hypot(xi, eta)
    c = np.arctan(rho)
    sin_c, cos_c = np.sin(c), np.cos(c)
    with np.errstate(invalid='ignore', divide='ignore'):
        dec = np.arcsin(np.clip(cos_c * np.sin(dec0) + np.where(rho > 0, eta * sin_c * np.cos(dec0) / rho, 0), -1, 1))
    ra = ra0 + np.arctan2(xi * sin_c, rho * np.cos(dec0) * cos_c - eta * np.sin(dec0) * sin_c)
    return ra, dec


def sky_to_tangent(ra, dec, ra0, dec0):
    cos_c = np.sin(dec0) * np.sin(dec) + np.cos(dec0) * np.cos(dec) * np.cos(ra - ra0)
    xi = np.cos(dec) * np.sin(ra - ra0) / cos_c
    eta = (np.cos(dec0) * np.sin(dec) - np.sin(dec0) * np.cos(dec) * np.cos(ra - ra0)) / cos_c
    return xi, eta, cos_c > 0


def find_image(nid):
    """(path, is_full_resolution): the full-resolution original wins when there is one."""
    for folder, high in ((HI_DIR, True), (IMG_DIR, False)):
        if not os.path.isdir(folder):
            continue
        for name in os.listdir(folder):
            if os.path.splitext(name)[0] == nid:
                return os.path.join(folder, name), high
    return None, False


data = json.load(io.open(SRC, encoding='utf-8'))
IS_GALAXY = 'galaxies' in data
catalogue = data['galaxies'] if IS_GALAXY else data['nebulae']
if IS_GALAXY:
    SPAN = GALAXY_SPAN
manifest = json.load(io.open(MANIFEST, encoding='utf-8')) if ONLY and os.path.exists(MANIFEST) else {}
for n in catalogue:
    if ONLY and n['id'] not in ONLY:
        continue
    path, high = find_image(n['id'])
    if not path:
        print('%-16s no image' % n['id'])
        continue
    img = Image.open(path)
    W0, H0 = img.size  # the photograph as published, before any shrinking
    meta = n['image']
    major = max(n['angularSizeArcmin'])
    half = major / 2 * SPAN * ARCMIN  # half-width of the texture on the sky, radians
    placed = all(meta.get(k) is not None for k in ('fovArcmin', 'centreRaDeg', 'centreDecDeg', 'northAngleDeg'))
    # How many of the photograph's own pixels lie across the texture.
    if placed:
        source_px = 2 * half / (meta['fovArcmin'][0] * ARCMIN / W0)
    else:
        source_px = 2 * half * max(W0, H0) / (major * 1.1 * ARCMIN)
    N = N_HIGH if high or (IS_GALAXY and source_px >= 3000) else N_STANDARD
    # A disc galaxy with a known tilt and a placed photograph is turned face-on.
    incl, pa_deg = n.get('inclinationDeg'), n.get('positionAngleDeg')
    disc = bool(IS_GALAXY and placed and incl is not None and n['id'] not in NEVER_DISC
                and (n['type'] in DISC_TYPES or n['id'] in FORCE_DISC)
                and (pa_deg is not None or incl <= FLAT_ENOUGH))
    tilt = (min(incl, TILT_LIMIT.get(n['id'], MAX_TILT)) if pa_deg is not None else 0) if disc else 0
    pa_deg = (pa_deg or 0) if disc else 0
    # Very large JPEGs are decoded directly at a reduced size (never below what
    # is needed), which saves gigabytes of memory on the biggest originals.
    img.draft('RGB', (N * 2 + 200, N * 2 + 200))
    img = img.convert('RGB')
    # Keep about twice the output size at most: more would only cost memory.
    limit = N * 2 + 200
    if max(img.size) > limit:
        img.thumbnail((limit, limit), Image.LANCZOS)
    W, H = img.size
    src = np.asarray(img, dtype=np.float32) / 255.0

    # Output grid: x to the right (west), y up (north).
    axis = (np.arange(N) + 0.5) / N * 2 - 1
    X, Y = np.meshgrid(axis, -axis)
    xi, eta = -X * half, Y * half
    if disc:
        # Face-on grid instead: x along the major axis, y along the minor axis
        # (a quarter-turn further east), which on the sky is foreshortened by
        # the cosine of the tilt.
        pa = pa_deg * DEG
        along, across = X * half, Y * half * np.cos(tilt * DEG)
        xi = along * np.sin(pa) + across * np.cos(pa)   # east
        eta = along * np.cos(pa) - across * np.sin(pa)  # north

    if placed:
        ra, dec = tangent_to_sky(xi, eta, n['raDeg'] * DEG, n['decDeg'] * DEG)
        xi2, eta2, front = sky_to_tangent(ra, dec, meta['centreRaDeg'] * DEG, meta['centreDecDeg'] * DEG)
        a = meta['northAngleDeg'] * DEG  # north is this far clockwise of image-up
        u = -xi2 * np.cos(a) + eta2 * np.sin(a)  # to the right in the photo
        v = xi2 * np.sin(a) + eta2 * np.cos(a)  # up in the photo
        fov_w, fov_h = [f * ARCMIN for f in meta['fovArcmin']]
        px = W / 2 + u / fov_w * W
        py = H / 2 - v / fov_h * H
    else:
        # No published placement: centred on the nebula, north up, slightly wider than it.
        scale = max(W, H) / (major * 1.1 * ARCMIN)
        px = W / 2 - xi * scale
        py = H / 2 - eta * scale
        front = np.ones_like(px, dtype=bool)

    valid = front & (px >= 0) & (px <= W - 1) & (py >= 0) & (py <= H - 1)
    out = np.stack([map_coordinates(src[:, :, c], [py, px], order=1, mode='constant', cval=0.0) for c in range(3)], axis=-1)
    covered = float(valid.mean())

    dark = n['type'] == 'dark'
    if valid.any():
        pixels = out[valid]
        if dark:
            # Keep the backdrop; fill whatever the photo does not cover with its typical colour.
            out[~valid] = np.median(pixels, axis=0)
        else:
            floor = np.percentile(pixels, 8, axis=0)  # sky background per channel
            out = np.clip(out - floor, 0, None)
            out[~valid] = 0
        # A galaxy's core is far brighter than its disc and the photographer has
        # already balanced the two: scale by (nearly) the very brightest pixels so
        # that balance is kept, instead of pushing a wide area of the core to white.
        peak = np.percentile(out[valid], 99.95 if IS_GALAXY else 99.6)
        out = np.clip(out / max(peak, 1e-3), 0, 1)

    # A galaxy's photograph also shows the stars of our own galaxy that happen
    # to lie in front of it and around it. Laid on the galaxy's disc they would
    # become a sheet of stars hanging in space where there is nothing. So the
    # picture is kept only where the galaxy's own glow is: the glow is found by
    # wiping out everything small (stars) and blurring what is left, and the
    # picture fades out where that glow does. Stars in front of the bright
    # parts stay; they cannot be told from the galaxy's own knots.
    if n['id'] in LOCAL_BACKGROUND and valid.any():
        # Fit a tilted plane to the ring around the galaxy (ignoring stars) and
        # subtract it, so the neighbour's glow goes and the galaxy itself stays.
        ring = valid & (np.hypot(X, Y) > 0.72) & (np.hypot(X, Y) < 0.97)
        A = np.stack([X[ring], Y[ring], np.ones(ring.sum())], axis=1)
        for c in range(3):
            v = out[:, :, c][ring]
            ok = v <= np.percentile(v, 70)  # the faint 70%: sky and glow, not stars
            coef = np.linalg.lstsq(A[ok], v[ok], rcond=None)[0]
            out[:, :, c] = np.clip(out[:, :, c] - (coef[0] * X + coef[1] * Y + coef[2]), 0, None)
        out = np.clip(out / max(float(np.percentile(out[valid], 99.6)), 1e-3), 0, 1)
    if IS_GALAXY and valid.any():
        # Other galaxies of the catalogue that fall inside this picture (Andromeda's
        # two companions, for instance) are separate objects in the game: painted
        # onto this galaxy's disc they would appear twice. Each is smoothed away,
        # filled in from the light around it.
        for other in catalogue:
            if other['id'] == n['id'] or max(other['angularSizeArcmin']) >= major:
                continue
            oxi, oeta, ofront = sky_to_tangent(other['raDeg'] * DEG, other['decDeg'] * DEG, n['raDeg'] * DEG, n['decDeg'] * DEG)
            if not ofront:
                continue
            reach = 0.75 * max(other['angularSizeArcmin']) * ARCMIN  # one and a half times its catalogued half-length
            if disc:
                tx = (oxi * np.sin(pa) + oeta * np.cos(pa)) / half
                ty = (oxi * np.cos(pa) - oeta * np.sin(pa)) / (half * np.cos(tilt * DEG))
                rx, ry = reach / half, reach / (half * np.cos(tilt * DEG))
            else:
                tx, ty, rx, ry = -oxi / half, oeta / half, reach / half, reach / half
            if abs(tx) > 1 + rx or abs(ty) > 1 + ry:
                continue
            # Work in a window around it (three times its reach), not the whole texture.
            col, row = (tx + 1) / 2 * N, (1 - ty) / 2 * N
            wx, wy = 3 * rx * N / 2, 3 * ry * N / 2
            c0, c1 = int(max(0, col - wx)), int(min(N, col + wx))
            r0, r1 = int(max(0, row - wy)), int(min(N, row + wy))
            if c1 - c0 < 8 or r1 - r0 < 8:
                continue
            win = (slice(r0, r1), slice(c0, c1))
            inside = np.clip(1.6 - 1.6 * np.hypot((X[win] - tx) / rx, (Y[win] - ty) / ry), 0, 1)  # 1 in the middle, soft rim
            sigma = (0.5 * rx * N / 2, 0.5 * ry * N / 2)[::-1]  # (rows, columns)
            weight = gaussian_filter(1 - inside, sigma) + 1e-6
            for c in range(3):
                patch = out[:, :, c][win]
                fill = gaussian_filter(patch * (1 - inside), sigma) / weight
                out[:, :, c][win] = patch * (1 - inside) + fill * inside
            print('%-16s   removed %s from the picture' % ('', other['id']), flush=True)
        k = max(3, N // 128) | 1
        # The faintest colour channel is used: a galaxy's starlight is whitish,
        # while the hydrogen haze of our own galaxy in front of it is pure red.
        glow = gaussian_filter(grey_erosion(out.min(axis=2), size=(k, k)), N / 100)
        # Measured above the sky's own residual glow (the faintest fifth of the
        # frame), which is not always neutral or flat.
        sky = float(np.percentile(glow[valid], 20))
        level = (glow - sky) / max(float(np.percentile(glow[valid], 99.5)) - sky, 1e-4)
        keep = np.clip((level - 0.015) / 0.07, 0, 1)
        out *= (keep * keep * (3 - 2 * keep))[:, :, None]

    # Foreground stars are left in. An earlier version painted them out, but
    # that covered the picture in small square patches; and since the glowing
    # gas is a thin skin, a star is just a point on it, not a column.

    # Where the photograph ends inside the texture it must not stop at a
    # straight line: that shows as a frame around the nebula. The picture fades
    # out over a broad band whose width wanders irregularly along the edge, so
    # what is left looks like the ragged rim of a cloud, not a rectangle.
    if not valid.all() and valid.any():
        depth = distance_transform_edt(valid)  # pixels in from the photograph's edge
        rng = np.random.default_rng(zlib.crc32(n['id'].encode()))

        def blobs(cells, blur):
            # Smooth random field, spread evenly over 0..1 so that wide and
            # narrow stretches of the band are equally common.
            field = gaussian_filter(rng.random((cells, cells)), blur, mode='wrap')
            field = field.ravel().argsort().argsort().reshape(field.shape) / (field.size - 1.0)
            return np.clip(np.asarray(Image.fromarray(field.astype(np.float32), 'F').resize((N, N), Image.BICUBIC)), 0, 1)

        wobble = 0.65 * blobs(40, 2.2) + 0.35 * blobs(96, 2.0)
        band = min(0.13 * N, 0.5 * depth.max()) * (0.2 + 1.6 * wobble)
        feather = np.clip(depth / np.maximum(band, 1.0), 0, 1)
        feather = feather * feather * (3 - 2 * feather)
        # A ragged rectangle is still a rectangle. If the photograph's frame
        # falls inside the part of the texture the game shows (a disc), also
        # round it off: keep a lumpy blob inside the frame, corners gone.
        shown = np.hypot(X, Y) < 0.9
        if valid[shown].mean() < 0.995:
            r = (np.abs((px - W / 2) / (W / 2)) ** 3 + np.abs((py - H / 2) / (H / 2)) ** 3) ** (1 / 3)
            rim = 0.74 + 0.26 * blobs(14, 1.6)  # where the blob ends, as a fraction of the frame
            # A long, gentle fall-off: bright gas that runs right up to the
            # frame must melt into the sky, not stop at a visible outline.
            # ... and not evenly: finer and finer noise frays the fall-off, so
            # the gas ends in wisps and tatters the way a cloud does, instead
            # of in a smooth gradient that reads as a cut-out photograph.
            fray = 0.45 * blobs(22, 1.5) + 0.33 * blobs(60, 1.5) + 0.22 * blobs(150, 1.5)
            # The noise only ever pulls the edge inwards, and never reaches the
            # middle of the picture.
            t = np.clip(((rim - r) - 0.3 * (1 - fray)) / 0.3, 0, 1)
            feather = feather * t * t * (3 - 2 * t)
        feather = feather[:, :, None]
        edge_fill = np.median(out[valid], axis=0) if dark else 0.0
        out = out * feather + edge_fill * (1 - feather)

    # How far from the centre the picture actually reaches (1 = the edge of
    # the texture): the radius holding 96% of its light, with a little margin.
    # A photograph of only the bright core gives a small value, and the game
    # then stops closer, so the cloud you see still fills the view.
    extent = 1.0
    if not dark:
        light = out.sum(axis=2).ravel()
        order = np.argsort(np.hypot(X, Y).ravel())
        cumulative = np.cumsum(light[order])
        if cumulative[-1] > 0:
            reach = np.hypot(X, Y).ravel()[order][np.searchsorted(cumulative, 0.96 * cumulative[-1])]
            extent = float(np.clip(reach * 1.12, 0.3, 1.0))

    name = n['id'] + '.jpg'
    Image.fromarray((out * 255 + 0.5).astype(np.uint8)).save(os.path.join(OUT_DIR, name), quality=86)
    manifest[n['id']] = {
        'file': name,
        'span': SPAN,
        'extent': round(extent, 3),
        'disc': disc,
        'tiltDeg': tilt,
        'paDeg': pa_deg,
        # How many pixels of real detail lie across the texture: the game stops
        # far enough away that the picture is never enlarged beyond this.
        'detailPx': int(min(N, source_px)),
        'covered': round(covered, 3),
        'placement': 'published' if placed else 'assumed',
        'credit': meta.get('credit'),
        'licence': meta.get('licence'),
        'pageUrl': meta.get('pageUrl'),
        'colourNote': meta.get('colourNote'),
    }
    print('%-16s %4dx%-4d  covered %3.0f%%  %s  %6d bytes' % (
        n['id'], W, H, covered * 100, 'placed ' if placed else 'ASSUMED', os.path.getsize(os.path.join(OUT_DIR, name))), flush=True)

# Our own galaxy, for the view from outside: an artist's map, placed by where the
# galactic centre and the Sun are in it (tools/milky_way_calibration.json).
MW_PATH = os.path.join(os.path.dirname(os.path.abspath(IMG_DIR)), 'milkyway', 'milky-way.jpg')
if IS_GALAXY and os.path.exists(MW_PATH) and (not ONLY or 'milky-way' in ONLY):
    cal = json.load(io.open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'milky_way_calibration.json'), encoding='utf-8'))
    PAD = 1.3  # the texture is this much wider than the map, so its outer arms are not lost in the cloud's faded rim
    N = N_HIGH
    img = Image.open(MW_PATH).convert('RGB')
    assert list(img.size) == cal['imageSizePx'], 'calibration was measured on a different image size'
    (cx, cy), (sx, sy) = cal['centrePx'], cal['sunPx']
    half_px = min(cx, cy, img.size[0] - cx, img.size[1] - cy)  # largest square centred on the galactic centre
    inner = int(round(N / PAD))
    crop = img.crop((int(round(cx - half_px)), int(round(cy - half_px)), int(round(cx + half_px)), int(round(cy + half_px))))
    crop = np.asarray(crop.resize((inner, inner), Image.LANCZOS), dtype=np.float32) / 255.0
    # Fade the map's own rim so its square frame never shows.
    ax = (np.arange(inner) + 0.5) / inner * 2 - 1
    rr = np.hypot(*np.meshgrid(ax, ax))
    rim = np.clip((1.0 - rr) / 0.12, 0, 1)
    crop *= (rim * rim * (3 - 2 * rim))[:, :, None]
    out = np.zeros((N, N, 3), dtype=np.float32)
    o = (N - inner) // 2
    out[o:o + inner, o:o + inner] = crop
    Image.fromarray((out * 255 + 0.5).astype(np.uint8)).save(os.path.join(OUT_DIR, 'milky-way.jpg'), quality=88)
    ly_per_px = cal['sunDistanceLy'] / np.hypot(sx - cx, sy - cy)
    manifest['milky-way'] = {
        'file': 'milky-way.jpg',
        'span': 1,
        'extent': round(1 / PAD, 3),
        'detailPx': int(min(N, 2 * half_px * PAD)),
        'disc': True,
        # Where the Sun is, seen from the centre: angle anticlockwise from the picture's right.
        'sunAngleDeg': round(float(np.degrees(np.arctan2(-(sy - cy), sx - cx))), 3),
        'spanLy': round(float(2 * half_px * PAD * ly_per_px)),
    }
    print('milky-way        map %.2f ly/px, texture spans %d ly, Sun at %.2f deg' % (
        ly_per_px, manifest['milky-way']['spanLy'], manifest['milky-way']['sunAngleDeg']), flush=True)

# One small sheet with a thumbnail of every nebula, for when they are tiny on
# screen. thumbRect is [x, y, width, height] in texture coordinates (y up).
TILE, COLS = 128, 8
rows = (len(manifest) + COLS - 1) // COLS
atlas = Image.new('RGB', (COLS * TILE, rows * TILE))
for i, (nid, entry) in enumerate(manifest.items()):
    col, row = i % COLS, i // COLS
    tile = Image.open(os.path.join(OUT_DIR, entry['file'])).resize((TILE, TILE), Image.LANCZOS)
    atlas.paste(tile, (col * TILE, row * TILE))
    inset = 0.5 / TILE
    entry['thumbRect'] = [round((col + inset) / COLS, 5), round(1 - (row + 1 - inset) / rows, 5),
                          round((1 - 2 * inset) / COLS, 5), round((1 - 2 * inset) / rows, 5)]
atlas.save(os.path.join(OUT_DIR, 'atlas.jpg'), quality=88)

io.open(MANIFEST, 'w', encoding='utf-8', newline='\n').write(json.dumps(manifest, ensure_ascii=False, indent=1) + '\n')
total = sum(os.path.getsize(os.path.join(OUT_DIR, f)) for f in os.listdir(OUT_DIR))
print('atlas %dx%d, %d bytes' % (atlas.size[0], atlas.size[1], os.path.getsize(os.path.join(OUT_DIR, 'atlas.jpg'))))
print('%d textures, %.1f MB' % (len(manifest), total / 1e6))
