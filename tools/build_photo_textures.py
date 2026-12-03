"""Turn each nebula's or galaxy's photograph into the texture the game shows.

Usage: python -I tools/build_photo_textures.py nebulae|galaxies [id,id,...]

The game shows each photograph whole, as a flat picture in space at the
object's real position, size and orientation on the sky. So this step does as
little as possible:

  * the photograph keeps its full frame and its proportions (it is only made
    smaller if its long side is above 4096 pixels);
  * the sky background is subtracted, so that empty sky becomes black and adds
    nothing to the game's own star field (dark nebulae keep theirs: there the
    bright backdrop is what makes the dust visible);
  * nothing is cut out, masked, stretched or re-centred. The soft blending of
    the picture's border into the sky is done by the game when it draws it.

Where the picture sits on the sky comes from the placement published with it
(centre, field of view, orientation). Photographs with none are taken to be
centred on the object, north up, a little wider than its catalogued size.

Reads data-raw/<kind>/<kind>.json and the originals in data-raw/<kind>/images
(and images_hi); writes public/textures/<kind>/<id>.webp, an atlas of small
thumbnails (atlas.jpg) and the manifest data-raw/<kind>/photos.json.
"""
import io
import json
import math
import os
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, grey_erosion

Image.MAX_IMAGE_PIXELS = None
KIND = sys.argv[1]
ONLY = set(sys.argv[2].split(',')) if len(sys.argv) > 2 else None
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = os.path.join(ROOT, 'data-raw', KIND)
OUT_DIR = os.path.join(ROOT, 'public', 'textures', KIND)
MANIFEST = os.path.join(BASE, 'photos.json')
LONG_SIDE = 4096
DEG = math.pi / 180
ARCMIN = DEG / 60
# A small galaxy photographed inside a big neighbour's picture gets a square cut
# from it, this many times its catalogued length across (the only cropping done).
CUT_OUT = {'m32': 3.0}
# Drawn by the older 3D builder (it is an artist's map, laid on a disc); only
# its thumbnail is handled here.
KEEP = {'galaxies': ['milky-way']}
# Catalogued as dark nebulae, but photographed against glowing gas rather than a
# field of stars: their picture is treated like any bright nebula's.
BRIGHT_BACKDROP = {'horsehead'}


def find_image(nid):
    for folder in (os.path.join(BASE, 'images_hi'), os.path.join(BASE, 'images')):
        if os.path.isdir(folder):
            for name in os.listdir(folder):
                if os.path.splitext(name)[0] == nid and not name.endswith('.part'):
                    return os.path.join(folder, name)
    return None


def to_tangent(ra, dec, ra0, dec0):
    c = math.sin(dec0) * math.sin(dec) + math.cos(dec0) * math.cos(dec) * math.cos(ra - ra0)
    return (math.cos(dec) * math.sin(ra - ra0) / c,
            (math.cos(dec0) * math.sin(dec) - math.sin(dec0) * math.cos(dec) * math.cos(ra - ra0)) / c)


data = json.load(io.open(os.path.join(BASE, KIND + '.json'), encoding='utf-8'))
catalogue = data[KIND]
manifest = json.load(io.open(MANIFEST, encoding='utf-8')) if os.path.exists(MANIFEST) else {}
os.makedirs(OUT_DIR, exist_ok=True)

for n in catalogue:
    nid = n['id']
    if ONLY and nid not in ONLY:
        continue
    path = find_image(nid)
    if not path:
        print('%-18s no photograph' % nid)
        continue
    meta = n['image']
    img = Image.open(path)
    W0, H0 = img.size
    major = max(n['angularSizeArcmin'])
    placed = all(meta.get(k) is not None for k in ('fovArcmin', 'centreRaDeg', 'centreDecDeg', 'northAngleDeg'))
    if placed:
        fov = [float(meta['fovArcmin'][0]), float(meta['fovArcmin'][1])]
        centre = [meta['centreRaDeg'], meta['centreDecDeg']]
        north = float(meta['northAngleDeg'])
    else:
        # No published placement: centred on the object, north up, the long side
        # a little wider than the object.
        span = major * 1.1
        fov = [span * W0 / max(W0, H0), span * H0 / max(W0, H0)]
        centre = [n['raDeg'], n['decDeg']]
        north = 0.0

    box = None
    if nid in CUT_OUT and placed:
        # Where the object is in the photograph, and a square around it.
        xi, eta = to_tangent(n['raDeg'] * DEG, n['decDeg'] * DEG, centre[0] * DEG, centre[1] * DEG)
        a = north * DEG
        px = W0 / 2 + (-xi * math.cos(a) + eta * math.sin(a)) / (fov[0] * ARCMIN) * W0
        py = H0 / 2 - (xi * math.sin(a) + eta * math.cos(a)) / (fov[1] * ARCMIN) * H0
        side = CUT_OUT[nid] * major / fov[0] * W0
        box = [int(round(v)) for v in (px - side / 2, py - side / 2, px + side / 2, py + side / 2)]
        box = [max(0, box[0]), max(0, box[1]), min(W0, box[2]), min(H0, box[3])]
        fov = [fov[0] * (box[2] - box[0]) / W0, fov[1] * (box[3] - box[1]) / H0]
        centre = [n['raDeg'], n['decDeg']]
        img = img.convert('RGB').crop(box)
    else:
        img.draft('RGB', (LONG_SIDE, LONG_SIDE))  # huge JPEGs: decode at reduced size
        img = img.convert('RGB')
    if max(img.size) > LONG_SIDE:
        img.thumbnail((LONG_SIDE, LONG_SIDE), Image.LANCZOS)
    W, H = img.size
    out = np.asarray(img, dtype=np.float32) / 255.0

    dark = n.get('type') == 'dark' and nid not in BRIGHT_BACKDROP
    if not dark:
        # The sky's own level, per colour, from the faintest part of the frame;
        # whites stay white.
        floor = np.percentile(out[::4, ::4].reshape(-1, 3), 5, axis=0)
        out = np.clip((out - floor) / np.maximum(1 - floor, 1e-3), 0, 1)

    # WebP: about 40% smaller than JPEG at the same quality, which matters for
    # pictures full of stars.
    if nid in CUT_OUT and box:
        # The square cut from the neighbour's photograph still holds the
        # neighbour's own glow, which the game already shows in the neighbour's
        # picture. It is measured in a ring round the small galaxy (a tilted
        # plane fitted to the fainter pixels, so stars do not count) and removed.
        ys, xs = np.mgrid[0:H, 0:W]
        nx, ny = (xs + 0.5) / W * 2 - 1, (ys + 0.5) / H * 2 - 1
        rr = np.hypot(nx, ny)
        ring = (rr > 0.72) & (rr < 0.97)
        A = np.stack([nx[ring], ny[ring], np.ones(int(ring.sum()))], axis=1)
        for c in range(3):
            v = out[:, :, c][ring]
            ok = v <= np.percentile(v, 70)
            coef = np.linalg.lstsq(A[ok], v[ok], rcond=None)[0]
            out[:, :, c] = np.clip(out[:, :, c] - (coef[0] * nx + coef[1] * ny + coef[2]), 0, None)
        out = np.clip(out / max(float(np.percentile(out, 99.9)), 1e-3), 0, 1)

    if KIND == 'galaxies':
        # A galaxy's photograph is mostly the stars of our own galaxy that happen
        # to lie in front of it. Out between the galaxies, where the game's sky is
        # black, that field of stars would hang there as a visible rectangle. So
        # the picture is blended out where the galaxy's own glow ends: the glow is
        # found by wiping out everything small (stars) and blurring what is left.
        # The galaxy itself is kept whole; nothing is cut to a set size or shape.
        small = np.asarray(Image.fromarray((out * 255).astype(np.uint8)).resize((max(8, W // 4), max(8, H // 4)), Image.BOX), dtype=np.float32) / 255.0
        long_side = max(small.shape[:2])
        k = max(3, long_side // 128) | 1
        # The faintest colour channel: starlight is whitish, the hydrogen haze of
        # our own galaxy in front is pure red.
        glow = gaussian_filter(grey_erosion(small.min(axis=2), size=(k, k)), long_side / 100)
        sky = float(np.percentile(glow, 20))
        level = (glow - sky) / max(float(np.percentile(glow, 99.5)) - sky, 1e-4)
        keep = np.clip((level - 0.012) / 0.06, 0, 1)
        keep = keep * keep * (3 - 2 * keep)
        keep = np.asarray(Image.fromarray(keep.astype(np.float32), 'F').resize((W, H), Image.BILINEAR))
        out *= np.clip(keep, 0, 1)[:, :, None]

    # How bright the picture still is at its border, 0 (dark sky all round) to 1
    # (the object fills the frame). The game fades the border out more, and
    # more irregularly, the brighter it is: a frame-filling nebula must melt
    # into the sky, while a picture that already ends in dark sky needs nothing.
    luma = out.max(axis=2)
    bw, bh = max(2, W // 20), max(2, H // 20)
    # Each side on its own, and the brightest counts: an object that runs off
    # just one side of the frame needs the fade as much as one that fills it.
    sides = (luma[:bh], luma[-bh:], luma[:, :bw], luma[:, -bw:])
    bright = float(np.percentile(luma[::4, ::4], 90))
    ratio = max(float(np.median(side)) for side in sides) / max(bright, 1e-3)
    edge_light = float(np.clip((ratio - 0.04) / 0.3, 0, 1))

    name = nid + '.webp'
    Image.fromarray((out * 255 + 0.5).astype(np.uint8)).save(os.path.join(OUT_DIR, name), quality=82, method=4)
    old = os.path.join(OUT_DIR, nid + '.jpg')  # the square texture of the earlier 3D version
    if os.path.exists(old):
        os.remove(old)
    # How many of the original photograph's pixels lie across the texture: the
    # game never enlarges the picture beyond that.
    source_w = (box[2] - box[0]) if box else W0
    manifest[nid] = {
        'file': name,
        'texW': W,
        'texH': H,
        'detailPx': int(min(W, source_w)),
        'fovArcmin': [round(fov[0], 4), round(fov[1], 4)],
        'centreRaDeg': centre[0],
        'centreDecDeg': centre[1],
        'northAngleDeg': north,
        'dark': dark,
        'edgeLight': round(edge_light, 3),
        'placement': 'published' if placed else 'assumed',
    }
    print('%-18s %5dx%-5d -> %4dx%-4d  field %6.1f x %6.1f arcmin  %s  %7d bytes' % (
        nid, W0, H0, W, H, fov[0], fov[1], 'placed ' if placed else 'ASSUMED',
        os.path.getsize(os.path.join(OUT_DIR, name))), flush=True)

# One small sheet with a thumbnail of every photograph (squeezed to a square
# tile; the game stretches it back), for when the object is tiny on screen.
# thumbRect is [x, y, width, height] in texture coordinates (y up).
TILE, COLS = 128, 8
names = [n['id'] for n in catalogue if n['id'] in manifest] + KEEP.get(KIND, [])
rows = (len(names) + COLS - 1) // COLS
atlas = Image.new('RGB', (COLS * TILE, rows * TILE))
for i, nid in enumerate(names):
    col, row = i % COLS, i // COLS
    file = manifest.get(nid, {}).get('file') or nid + '.jpg'
    tile_path = os.path.join(OUT_DIR, file)
    if not os.path.exists(tile_path):
        continue
    atlas.paste(Image.open(tile_path).convert('RGB').resize((TILE, TILE), Image.LANCZOS), (col * TILE, row * TILE))
    inset = 0.5 / TILE
    manifest.setdefault(nid, {})['thumbRect'] = [round((col + inset) / COLS, 5), round(1 - (row + 1 - inset) / rows, 5),
                                                 round((1 - 2 * inset) / COLS, 5), round((1 - 2 * inset) / rows, 5)]
atlas.save(os.path.join(OUT_DIR, 'atlas.jpg'), quality=88)

io.open(MANIFEST, 'w', encoding='utf-8', newline='\n').write(json.dumps(manifest, ensure_ascii=False, indent=1) + '\n')
total = sum(os.path.getsize(os.path.join(OUT_DIR, f)) for f in os.listdir(OUT_DIR))
print('%d photographs, %.1f MB in %s' % (len(names), total / 1e6, OUT_DIR))
