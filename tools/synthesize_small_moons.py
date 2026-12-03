"""Invent a surface for small moons that have never been mapped.

Usage: python -I tools/synthesize_small_moons.py public/textures [id,id,...]

Thebe, Himalia, Hyperion, Janus, Prometheus and Pandora have no global map:
they were seen only in a few frames, or (Himalia) as a handful of pixels, and
Hyperion tumbles chaotically, so even its good Cassini pictures cannot be laid
on a fixed grid of longitudes. What is known about each is its size, its
overall brightness and colour, and the general character of its terrain. This
tool turns that into an ARTISTIC, NOT REAL texture: a cratered surface generated
from random numbers, in the right colour and with the right kind of roughness.
No real feature of these moons is where the texture shows one.

Everything is computed on the sphere (craters are true circles on the globe,
the fine grain comes from 3D noise), so there is no seam at longitude 180 and no
pinching at the poles. Relief is suggested the way hand-drawn planetary maps do
it: slopes facing the upper left are a little lighter, the others darker.
"""
import os
import sys
import zlib

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates

W, H = 2048, 1024
OUT = sys.argv[1]
ONLY = set(sys.argv[2].split(',')) if len(sys.argv) > 2 else None

lat = (0.5 - (np.arange(H) + 0.5) / H) * np.pi
lon = ((np.arange(W) + 0.5) / W - 0.5) * 2 * np.pi
LON, LAT = np.meshgrid(lon, lat)
P = np.stack([np.cos(LAT) * np.cos(LON), np.cos(LAT) * np.sin(LON), np.sin(LAT)], axis=-1)


def noise3(rng, freq, octaves=5, falloff=0.55):
    """Fractal noise on the sphere, 0..1: random lattices sampled at the surface points."""
    total = np.zeros((H, W))
    amp, norm = 1.0, 0.0
    for o in range(octaves):
        n = 16
        lattice = rng.random((n, n, n))
        f = freq * 2 ** o
        coords = [(P[..., k] * f * 0.5 + 0.5 * f + 3.3 * o) % n for k in range(3)]
        total += amp * map_coordinates(lattice, coords, order=1, mode='grid-wrap')
        norm += amp
        amp *= falloff
    return total / norm


def craters(rng, height, floor, count, r_min_deg, r_max_deg, slope, depth, rim, soften=1.0):
    """Stamp `count` craters; sizes follow a power law (many small, few large)."""
    u = rng.random(count)
    radii = np.radians(r_min_deg * (1 - u + u * (r_min_deg / r_max_deg) ** slope) ** (-1 / slope))
    for r in np.sort(radii)[::-1]:  # big ones first, small ones on top
        z = rng.uniform(-1, 1)
        phi = rng.uniform(-np.pi, np.pi)
        c = np.array([np.sqrt(1 - z * z) * np.cos(phi), np.sqrt(1 - z * z) * np.sin(phi), z])
        clat = np.arcsin(z)
        reach = 1.7 * r
        rows = np.nonzero(np.abs(lat - clat) <= reach)[0]
        if rows.size == 0:
            continue
        r0, r1 = rows[0], rows[-1] + 1
        x = np.arccos(np.clip(P[r0:r1] @ c, -1, 1)) / r
        scale = (r / np.radians(r_max_deg)) ** 0.35  # small craters are shallower in absolute terms
        bowl = np.where(x < 1, -(1 - x * x), 0.0)
        wall = np.exp(-((x - 1) / (0.22 * soften)) ** 2)
        height[r0:r1] += scale * (depth * bowl + rim * wall)
        floor[r0:r1] = np.maximum(floor[r0:r1], np.clip(1.15 - 1.15 * x * x, 0, 1) * min(1.0, scale * 1.6))


def shade(height, strength):
    """Hand-drawn-map relief: light from the upper left."""
    gy, gx = np.gradient(height)
    gx = gx / np.maximum(np.cos(LAT), 0.12)  # a degree of longitude is shorter near the poles
    return np.clip(1 + strength * (gx * 0.7 + gy * 0.7) * H / np.pi, 0.25, 1.9)


# What is known of each moon, turned into knobs. Colours are sRGB 0..1.
MOONS = {
    # Dark reddish-grey, heavily battered; a few craters as wide as the moon is.
    'thebe': dict(ground=(0.50, 0.44, 0.40), floor=(0.40, 0.34, 0.31), n=900, rmin=0.8, rmax=38, slope=1.9, depth=0.9, rim=0.35, relief=1.3, mottle=0.22),
    # Dark neutral grey, like a carbon-rich asteroid; never seen up close.
    'himalia': dict(ground=(0.47, 0.47, 0.47), floor=(0.40, 0.40, 0.41), n=1100, rmin=0.7, rmax=24, slope=2.0, depth=0.8, rim=0.3, relief=1.2, mottle=0.2),
    # A sponge: deep, sharp-rimmed pits packed edge to edge, dark reddish dust on their floors.
    'hyperion': dict(ground=(0.66, 0.60, 0.52), floor=(0.30, 0.20, 0.15), n=2600, rmin=1.0, rmax=20, slope=1.5, depth=1.6, rim=0.5, relief=1.7, mottle=0.14),
    # Bright and icy, softened by a coat of fine ring dust; darker smooth patches.
    'janus': dict(ground=(0.80, 0.80, 0.80), floor=(0.70, 0.70, 0.71), n=500, rmin=1.0, rmax=30, slope=1.8, depth=0.7, rim=0.25, relief=0.9, mottle=0.16, soften=1.5),
    'prometheus': dict(ground=(0.72, 0.72, 0.72), floor=(0.63, 0.63, 0.64), n=320, rmin=1.2, rmax=22, slope=1.8, depth=0.6, rim=0.2, relief=0.8, mottle=0.14, soften=1.7),
    # --- Stand-ins for moons that DO have a real map, used only until that map
    # is added (then tools/build_moon_textures.py replaces these files). ---
    # Dark red, from sulphur thrown out by Io's volcanoes.
    'amalthea': dict(ground=(0.58, 0.36, 0.28), floor=(0.46, 0.27, 0.21), n=700, rmin=0.9, rmax=40, slope=1.8, depth=0.9, rim=0.35, relief=1.3, mottle=0.25),
    # Bright and icy like its twin Janus.
    'epimetheus': dict(ground=(0.78, 0.78, 0.78), floor=(0.68, 0.68, 0.69), n=520, rmin=1.0, rmax=34, slope=1.8, depth=0.75, rim=0.25, relief=0.95, mottle=0.16, soften=1.4),
    # Very dark, soot-like, saturated with craters.
    'phoebe': dict(ground=(0.42, 0.42, 0.42), floor=(0.36, 0.36, 0.36), n=1500, rmin=0.7, rmax=30, slope=1.8, depth=1.0, rim=0.35, relief=1.4, mottle=0.2),
    'pandora': dict(ground=(0.80, 0.80, 0.79), floor=(0.72, 0.72, 0.72), n=260, rmin=1.2, rmax=26, slope=1.7, depth=0.55, rim=0.18, relief=0.7, mottle=0.1, soften=2.0),
}

os.makedirs(OUT, exist_ok=True)
for name, m in MOONS.items():
    if ONLY and name not in ONLY:
        continue
    rng = np.random.default_rng(zlib.crc32(name.encode()))
    height = (noise3(rng, 6, octaves=6) - 0.5) * 0.9
    floor = np.zeros((H, W))
    craters(rng, height, floor, m['n'], m['rmin'], m['rmax'], m['slope'], m['depth'], m['rim'], m.get('soften', 1.0))
    height = gaussian_filter(height, 0.7, mode=('nearest', 'wrap'))
    light = shade(height, m['relief'] * 0.02)
    mottle = 1 + m['mottle'] * (noise3(rng, 3, octaves=5) - 0.5) * 2
    grain = 1 + 0.06 * (noise3(rng, 60, octaves=3) - 0.5) * 2
    ground = np.array(m['ground'])[None, None, :]
    pit = np.array(m['floor'])[None, None, :]
    colour = ground * (1 - floor[..., None]) + pit * floor[..., None]
    img = np.clip(colour * (light * mottle * grain)[..., None], 0, 1)
    Image.fromarray((img * 255 + 0.5).astype(np.uint8)).save(os.path.join(OUT, '2k_%s.jpg' % name), quality=90)
    print('%-11s mean %.2f  written' % (name, img.mean()), flush=True)
