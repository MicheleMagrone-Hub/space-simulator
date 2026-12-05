"""Build the data and pictures for the public catalogue page (catalog.html).

Usage: python -I tools/build_catalog.py

The catalogue is a read-only gallery of everything a visitor can travel to in
the game. This tool reads the game's own data and textures and writes:

  catalogue/catalog.json             every entry, with the text the page shows
  catalogue/img/<section>-<id>.webp
                                     one small picture per entry: the nebula
                                     and galaxy photographs as used in the game,
                                     and for the solar system a globe rendered
                                     from the body's equirectangular texture.

Sources (nothing here is typed in by hand except the presentation wording):
  src/bodies.js                 ids, names, parents, radii, textures, tints, rings
  src/data/body-facts.json      physical and orbital facts (NASA / JPL)
  src/data/nebulae.json         nebulae and their photographs
  src/data/galaxies.json        galaxies, the Milky Way, their photographs
  public/data/stars.bin         the star catalogue (count only)
  public/data/stars-named.json  the stars with proper names
  public/textures/CREDITS.txt   credits for the planet and moon textures

The number formatting follows src/info.js (the in-game information card), so
the catalogue reads the same as the game.
"""
import json
import math
from decimal import ROUND_HALF_UP, Decimal
import os
import sys
import re

import numpy as np
from PIL import Image

Image.MAX_IMAGE_PIXELS = None
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TEX = os.path.join(ROOT, 'public', 'textures')
# A standalone site of its own, deliberately outside the game's public/ folder
# and build: it is published separately and never mentions the game.
OUT = os.path.join(ROOT, 'public', 'catalogue')  # part of the game's site (catalogue/index.html is kept by hand)
IMG = os.path.join(OUT, 'img')

PHOTO_PX = 640          # longest side of a nebula / galaxy picture
GLOBE_W, GLOBE_H = 640, 480  # solar-system pictures (4:3, like the page's cards)
SUPERSAMPLE = 2         # globes are rendered this much larger, then reduced
WEBP_QUALITY = 80

# Constants as in src/constants.js and src/info.js.
AU_KM = 149597870.7
PC_KM = 3.0856775814913673e13
LY_KM = 9.4607304725808e12
EARTH_MASS_KG = 5.9722e24
EARTH_RADIUS_KM = 6371.0
EARTH_GRAVITY = 9.80665
PLANET_SATURATION = 1.2  # src/render/planet.js

# ---------------------------------------------------------------- formatting
# Python versions of the helpers in src/info.js (Intl.NumberFormat 'en-GB').


def _plain(x, decimals):
    s = f'{x:,.{decimals}f}'
    if '.' in s:
        s = s.rstrip('0').rstrip('.')
    return s


def _round_sig(n, digits):
    """n to `digits` significant digits, halves rounded up as JavaScript's number
    formatting does (Python's own formatting rounds halves to even, which gave a
    few figures that differed from the simulator's)."""
    if n == 0:
        return 0.0
    d = Decimal(repr(float(n)))
    return float(d.quantize(Decimal(1).scaleb(d.adjusted() - digits + 1), rounding=ROUND_HALF_UP))


def sig(n, digits=3):
    """At most `digits` significant digits, thousands separated: 1265 -> '1,270'."""
    if n == 0:
        return '0'
    r = _round_sig(n, digits)
    exp = math.floor(math.log10(abs(r)))
    return _plain(r, max(0, digits - 1 - exp))


def whole(n):
    return f'{round(n):,}'


SUPER = str.maketrans('-0123456789', '⁻⁰¹²³⁴⁵⁶⁷⁸⁹')


def sci(n):
    """5.97e24 -> '5.97 × 10²⁴'"""
    exp = math.floor(math.log10(abs(n)))
    return f'{sig(n / 10 ** exp)} × 10{str(exp).translate(SUPER)}'


def versus(ratio, name):
    if ratio >= 1000:
        return f'{whole(_round_sig(ratio, 3))} × {name}'
    if ratio >= 0.001:
        return f'{sig(ratio)} × {name}'
    return f'{sci(ratio)} × {name}'


def duration(hours):
    if hours < 48:
        return f'{sig(hours)} hours'
    days = hours / 24
    if days < 730:
        return f'{sig(days, 4)} days'
    return f'{sig(days / 365.25)} years'


def period(days):
    if days < 2:
        return f'{sig(days * 24)} hours'
    if days < 730:
        return f'{sig(days, 5)} days'
    return f'{sig(days / 365.25, 4)} years'


def kelvin(k):
    return f'{whole(k)} K ({whole(k - 273.15).replace("-", "−")} °C)'


def light_years(ly, uncertainty=None):
    if ly >= 1e6:
        value = f'{sig(ly / 1e6)} million'
    elif ly >= 100:
        value = whole(_round_sig(ly, 3))
    else:
        value = sig(ly)
    if not uncertainty:
        return f'{value} light-years'
    plus = f'{sig(uncertainty / 1e6, 2)} million' if ly >= 1e6 else whole(_round_sig(uncertainty, 2))
    return f'{value} ± {plus} light-years'


def capital(s):
    return s[:1].upper() + s[1:]


def tidy_credit(s):
    """Normalise the spacing of a photo credit ('NOIRLab/ NSF /AURA' -> 'NOIRLab/NSF/AURA')."""
    s = re.sub(r'^Credit:\s*', '', s or '')
    s = re.sub(r'\s*/\s*', '/', s)
    s = re.sub(r'\(\s+', '(', s)
    s = re.sub(r'\s+\)', ')', s)
    s = re.sub(r'\s+([,.])', r'\1', s)
    return re.sub(r'\s{2,}', ' ', s).strip()


# ---------------------------------------------------------------- src/bodies.js


def _js_value(text, key):
    """The value of `key: ...` in one object literal of bodies.js (or None)."""
    m = re.search(rf'\b{key}:\s*', text)
    if not m:
        return None
    rest = text[m.end():]
    if rest.startswith("'"):
        return rest[1:rest.index("'", 1)]
    if rest.startswith('['):
        return [float(v) for v in rest[1:rest.index(']')].split(',')]
    if rest.startswith('{'):
        return rest[1:rest.index('}')]
    word = re.match(r'[-+0-9.eE]+|Infinity|true|false', rest).group(0)
    return {'true': True, 'false': False, 'Infinity': math.inf}.get(word) if word[0].isalpha() else float(word)


def read_bodies():
    """Parse BODY_DEFS in src/bodies.js: the top-level objects of the array, in game order."""
    with open(os.path.join(ROOT, 'src', 'bodies.js'), encoding='utf-8') as f:
        src = f.read()
    src = re.sub(r'//[^\n]*', '', src)  # comments (no string in the file contains '//')
    src = src[src.index('BODY_DEFS'):]
    src = src[src.index('[') + 1:]
    bodies, depth, start = [], 0, 0
    for i, ch in enumerate(src):
        if ch == '{':
            if depth == 0:
                start = i
            depth += 1
        elif ch == '}':
            depth -= 1
            if depth == 0:
                bodies.append(src[start + 1:i])
        elif ch == ']' and depth == 0:
            break
    out = []
    for text in bodies:
        # Nested objects (atmo, ring) are read separately so their keys do not
        # shadow the body's own (both have `color` / `tex`).
        nested = {}
        for key in ('atmo', 'ring'):
            m = re.search(rf'\b{key}:\s*\{{([^}}]*)\}}', text)
            if m:
                nested[key] = m.group(1)
                text = text[:m.start()] + text[m.end():]
        b = {k: _js_value(text, k) for k in (
            'id', 'name', 'parent', 'kind', 'radius', 'flattening', 'radii', 'color', 'tint',
            'tex', 'texHi', 'night', 'clouds', 'soft', 'surfaceColor', 'saturation')}
        if 'atmo' in nested:
            b['atmo'] = {k: _js_value(nested['atmo'], k) for k in ('color', 'strength')}
        if 'ring' in nested:
            b['ring'] = {k: _js_value(nested['ring'], k) for k in ('inner', 'outer', 'tex')}
        out.append(b)
    return out


# ---------------------------------------------------------------- texture credits
# public/textures/CREDITS.txt: Solar System Scope for the planets, the Sun, the
# Moon and Saturn's rings; a table for the other moons; and two notes on
# textures that are partly or wholly artistic.

SSS = {
    'text': 'Solar System Scope',
    'licence': 'CC BY 4.0',
    'url': 'https://www.solarsystemscope.com/textures/',
}
# "Uranian moons - SYNTHESISED (NOT REAL) TERRAIN" in CREDITS.txt.
PART_SYNTHESISED = {'miranda', 'ariel', 'umbriel', 'titania', 'oberon'}


def read_texture_credits():
    with open(os.path.join(TEX, 'CREDITS.txt'), encoding='utf-8') as f:
        text = f.read()
    table = {}
    for line in text.splitlines():
        parts = [p.strip() for p in line.split(' | ')]
        if len(parts) == 5 and re.fullmatch(r'[a-z]+', parts[0]):
            body, _title, url, credit, licence = parts
            table[body] = {'text': tidy_credit(credit), 'licence': licence,
                           'url': url.split(' ; ')[-1]}
    m = re.search(r'Small moons with INVENTED surfaces(.*?)\n\n', text, re.S)
    invented = set(re.findall(r'2k_([a-z]+)\.jpg', m.group(1))) if m else set()
    return table, invented


# ---------------------------------------------------------------- globe rendering


def load_texture(name, max_w=4096):
    """An equirectangular map as float RGB in linear light (0..1)."""
    im = Image.open(os.path.join(TEX, name))
    if im.format == 'JPEG' and im.width > max_w:
        im.draft('RGB', (max_w, max_w // 2))  # fast DCT-domain reduction
    im = im.convert('RGB')
    if im.width > max_w:
        im = im.resize((max_w, max_w // 2), Image.LANCZOS)
    return (np.asarray(im, dtype=np.float32) / 255.0) ** 2.2


def sample(tex, u, v):
    """Bilinear lookup; u wraps around (longitude), v is clamped (0 = north edge)."""
    h, w = tex.shape[:2]
    x = u * w - 0.5
    y = np.clip(v * h - 0.5, 0, h - 1)
    x0 = np.floor(x).astype(int)
    y0 = np.floor(y).astype(int)
    fx = (x - x0)[..., None]
    fy = (y - y0)[..., None]
    x0 %= w
    x1 = (x0 + 1) % w
    y1 = np.minimum(y0 + 1, h - 1)
    top = tex[y0, x0] * (1 - fx) + tex[y0, x1] * fx
    bot = tex[y1, x0] * (1 - fx) + tex[y1, x1] * fx
    return top * (1 - fy) + bot * fy


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def render_globe(b, byid):
    """Orthographic picture of one body, lit from the upper left, as RGBA.

    Body frame as in src/render/planet.js: X towards longitude 0, Y the north
    pole, east longitude towards -Z; the texture's centre column is longitude 0
    (three.js SphereGeometry mapping). Shading follows the game's planet shader
    in a simplified form: wrapped diffuse light (`soft`), the colour boost, the
    atmosphere's limb haze, Earth's clouds and city lights, Saturn's rings with
    the shadows they and the planet cast on each other.
    """
    W, H = GLOBE_W * SUPERSAMPLE, GLOBE_H * SUPERSAMPLE
    re_km = b['radius']
    radii = np.array(b['radii'] if b['radii'] else
                     [re_km, re_km * (1 - (b['flattening'] or 0)), re_km], dtype=np.float64) / re_km
    ring = b.get('ring')
    is_sun = b['id'] == 'sun'

    # Viewpoint: above the equator, facing longitude 0 (for tidally locked moons
    # the face turned to their planet); irregular moons are seen from 60 degrees
    # further east so their elongated shape shows.
    t = math.radians(22.0 if ring else 12.0)
    lam = math.radians(60.0 if b['radii'] else 0.0)
    D = np.array([math.cos(t) * math.cos(lam), math.sin(t), -math.cos(t) * math.sin(lam)])  # towards the viewer
    up = np.array([-math.sin(t) * math.cos(lam), math.cos(t), math.sin(t) * math.sin(lam)])
    right = np.cross(-D, up)                          # = east on the near side
    L = -0.62 * right + 0.34 * up + 0.71 * D           # sunlight from the upper left
    L /= np.linalg.norm(L)

    # Framing: the body's outline fills ~90% of the picture (the Sun leaves room
    # for its glow, Saturn for its rings). Half-extent of an ellipsoid's outline
    # along a screen direction s is |radii * s|.
    if ring:
        half_w = ring['outer'] / re_km * 1.04
        half_h = half_w * H / W
    else:
        fill = 0.72 if is_sun else 0.9
        half_h = max(np.linalg.norm(radii * up), np.linalg.norm(radii * right) * H / W) / fill
        half_w = half_h * W / H

    xs = ((np.arange(W) + 0.5) / W * 2 - 1) * half_w
    ys = (1 - (np.arange(H) + 0.5) / H * 2) * half_h
    X, Y = np.meshgrid(xs, ys)
    O = X[..., None] * right + Y[..., None] * up + 10.0 * D   # ray origins
    d = -D

    # Ray / ellipsoid intersection in the unit-sphere space of the ellipsoid.
    o_ = O / radii
    d_ = d / radii
    a = d_ @ d_
    bb = o_ @ d_
    c = np.einsum('ijk,ijk->ij', o_, o_) - 1
    disc = bb * bb - a * c
    hit = disc > 0
    t_hit = np.where(hit, (-bb - np.sqrt(np.maximum(disc, 0))) / a, np.inf)
    P = O + np.where(hit, t_hit, 0)[..., None] * d   # misses: any finite point (masked later)
    Q = P / radii                                   # direction on the unit sphere (texture lookup)
    N = P / radii ** 2
    N /= np.linalg.norm(N, axis=-1, keepdims=True) + 1e-12
    ndl = N @ L
    ndv = N @ D

    # Texture coordinates of three.js SphereGeometry: x = -cos(phi), z = sin(phi).
    u = (np.arctan2(Q[..., 2], -Q[..., 0]) / (2 * math.pi)) % 1.0
    v = np.arccos(np.clip(Q[..., 1], -1, 1)) / math.pi

    rgb = np.zeros((H, W, 3), dtype=np.float32)
    alpha = hit.astype(np.float32)

    if is_sun:
        # Self-luminous: the photosphere texture with limb darkening, and a soft glow.
        tex = load_texture('2k_sun.jpg')
        mu = np.clip(ndv, 0, 1)[..., None]
        rgb = sample(tex, u, v) * (1 - 0.6 * (1 - mu)) * 1.4
        glow_col = np.array(b['surfaceColor'] or b['color'], dtype=np.float32)
        r = np.hypot(X, Y)
        glow = np.where(hit, 0, 0.55 * np.exp(-(r - 1) * 5.5)).astype(np.float32)
        rgb = np.where(hit[..., None], rgb, glow_col)
        alpha = np.where(hit, 1.0, glow).astype(np.float32)
    else:
        if b['tex']:
            # The finer map when it is at most 4k wide (8k ones are read reduced).
            tex = load_texture(b['texHi'] or b['tex'])
            albedo = sample(tex, u, v) * np.array(b['tint'] or [1, 1, 1], dtype=np.float32)
        else:
            # No surface map (Titan, under its haze): the game draws its colour.
            albedo = np.broadcast_to(np.array(b['color'], dtype=np.float32), (H, W, 3))
        grey = (albedo @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32))[..., None]
        sat = b['saturation'] or PLANET_SATURATION
        albedo = np.maximum(grey + (albedo - grey) * sat, 0)

        soft = b['soft'] or 0.0
        diff = np.clip((ndl + soft) / (1 + soft), 0, 1)

        shadow = np.ones_like(diff)
        if ring:
            ring_tex = np.asarray(Image.open(os.path.join(TEX, ring['tex'])).convert('RGBA'), dtype=np.float32) / 255.0
            ring_row = ring_tex[ring_tex.shape[0] // 2]       # the game samples v = 0.5
            r_in, r_out = ring['inner'] / re_km, ring['outer'] / re_km

            def ring_at(r):
                """Ring colour (linear) and opacity at distance r (planet radii); 0 outside."""
                r = np.where(np.isfinite(r), r, -1.0)   # rays that hit nothing
                uu = (r - r_in) / (r_out - r_in)
                inside = (uu >= 0) & (uu <= 1)
                x = np.clip(uu, 0, 1) * (len(ring_row) - 1)
                i0 = np.floor(x).astype(int)
                i1 = np.minimum(i0 + 1, len(ring_row) - 1)
                f = (x - i0)[..., None]
                px = ring_row[i0] * (1 - f) + ring_row[i1] * f
                col = px[..., :3] ** 2.2
                return col, np.where(inside, px[..., 3], 0)

            # Shadow of the rings on the planet: from the surface towards the Sun.
            s = np.where(np.abs(L[1]) > 1e-6, -P[..., 1] / L[1], -1)
            S = P + s[..., None] * L
            _, a_sh = ring_at(np.hypot(S[..., 0], S[..., 2]))
            shadow = np.where(hit & (s > 0), 1 - 0.85 * a_sh, 1)

        col = albedo * (diff * shadow)[..., None]

        if b['id'] == 'earth':
            night = load_texture(b['night'])
            clouds = load_texture(b['clouds']) ** (1 / 2.2)   # cloud cover: a plain 0..1 mask
            cmask = sample(clouds, u, v)[..., :1] * 0.95
            dark = 1 - smoothstep(-0.12, 0.08, ndl)
            col = col + sample(night, u, v) * (dark * 1.3)[..., None] * (1 - cmask)
            # Cloud colour as in the game's cloud shader: white, warmer near the terminator.
            day = smoothstep(0.0, 0.3, ndl)
            cwarm = np.stack([np.ones_like(ndl), 0.62 + 0.38 * day, 0.42 + 0.58 * day], -1)
            cdiff = np.clip((ndl + 0.1) / 1.1, 0, 1)[..., None]
            col = col * (1 - cmask) + cwarm * cdiff * cmask

        atmo = b.get('atmo')
        if atmo:
            ac = np.array(atmo['color'], dtype=np.float32)
            fres = (1 - np.clip(ndv, 0, 1)) ** 3
            lit = smoothstep(-0.15, 0.35, ndl)
            w = (fres * atmo['strength'] * 0.6)[..., None]
            col = col * (1 - w) + ac * lit[..., None] * w
            col = col + ac * (fres * lit * atmo['strength'] * 0.3)[..., None]

        rgb = np.where(hit[..., None], col, 0).astype(np.float32)

        if ring:
            # Ring plane y = 0 along each view ray.
            tr = np.where(abs(d[1]) > 1e-9, -O[..., 1] / d[1], np.inf)
            R = O + tr[..., None] * d
            rcol, ra = ring_at(np.hypot(R[..., 0], R[..., 2]))
            # Planet's shadow on the rings: does the ray from the ring to the Sun hit the globe?
            ro = R / radii
            ld = L / radii
            a2 = ld @ ld
            b2 = ro @ ld
            c2 = np.einsum('ijk,ijk->ij', ro, ro) - 1
            in_shadow = (b2 < 0) & (b2 * b2 - a2 * c2 > 0)
            side = 1.0 if (D[1] * L[1]) >= 0 else 0.4      # lit face or the far face
            rcol = rcol * side * np.where(in_shadow, 0.0, 1.0)[..., None]
            front = ra > 0
            behind_globe = hit & (tr > t_hit)
            ra = np.where(behind_globe, 0, ra)[..., None].astype(np.float32)
            rgb = rcol * ra + rgb * (1 - ra)
            alpha = np.maximum(alpha, (ra[..., 0] * front)).astype(np.float32)
            alpha = np.where(hit, 1.0, alpha)

    # Back to sRGB, then reduce the supersampled picture with premultiplied alpha.
    srgb = np.clip(rgb, 0, 1) ** (1 / 2.2)
    pre = np.concatenate([srgb * alpha[..., None], alpha[..., None]], -1)
    k = SUPERSAMPLE
    pre = pre.reshape(GLOBE_H, k, GLOBE_W, k, 4).mean(axis=(1, 3))
    a_out = pre[..., 3:4]
    col_out = np.where(a_out > 1e-4, pre[..., :3] / np.maximum(a_out, 1e-4), 0)
    out = np.concatenate([col_out, a_out], -1)
    return Image.fromarray(np.round(np.clip(out, 0, 1) * 255).astype(np.uint8), 'RGBA')


# ---------------------------------------------------------------- turning globes
# The page can also draw each world live, turning on its axis. For that it
# needs the surface maps themselves (reduced) and the few numbers the still
# picture above is made from, so that the live globe matches it.

LIVE_TEX_W = 2048       # a power of two, so the map can wrap round the globe in WebGL
TEX_OUT = os.path.join(OUT, 'tex')
RETROGRADE = {'venus', 'uranus', 'pluto'}   # turn the other way
SPIN_HOURS = {'himalia': 7.7819, 'phoebe': 9.27365, 'hyperion': 312.0}   # src/bodies.js, src/ephemeris.js


with open(os.path.join(ROOT, 'src', 'data', 'moon-shapes.json'), encoding='utf-8') as _fh:
    MOON_SHAPES = json.load(_fh)


SMALL_TEX_W = 512       # the maps for the small pictures in the list of worlds


def export_texture(name, grey=False, small=False):
    """Copy a surface map into the catalogue, reduced to LIVE_TEX_W (or SMALL_TEX_W); returns its path."""
    os.makedirs(os.path.join(TEX_OUT, 's'), exist_ok=True)
    if small:
        out = 's/' + os.path.splitext(name)[0] + '.jpg'
        im = Image.open(os.path.join(TEX, name)).convert('L' if grey else 'RGB')
        im.resize((SMALL_TEX_W, SMALL_TEX_W // 2), Image.LANCZOS).save(
            os.path.join(TEX_OUT, out), 'JPEG', quality=82, optimize=True)
        return f'./tex/{out}'
    im = Image.open(os.path.join(TEX, name))
    if name.endswith('.png'):       # the rings: a strip with transparency, kept as it is
        out = name
        im.convert('RGBA').resize((LIVE_TEX_W, 16), Image.LANCZOS).save(os.path.join(TEX_OUT, out))
    else:
        out = os.path.splitext(name)[0] + '.jpg'
        im = im.convert('L' if grey else 'RGB').resize((LIVE_TEX_W, LIVE_TEX_W // 2), Image.LANCZOS)
        im.save(os.path.join(TEX_OUT, out), 'JPEG', quality=84, optimize=True)
    return f'./tex/{out}'


def globe_data(b, f):
    """What the page needs to draw this body turning: the inputs of render_globe()."""
    re_km = b['radius']
    radii = [r / re_km for r in b['radii']] if b['radii'] else [1, 1 - (b['flattening'] or 0), 1]
    ring = b.get('ring')
    hours = SPIN_HOURS.get(b['id']) or f.get('rotationPeriodHours') or (f.get('orbitalPeriodDays') or 0) * 24
    g = {
        'radii': [round(r, 5) for r in radii],
        'tiltDeg': 22.0 if ring else 12.0,
        'lonDeg': 60.0 if b['radii'] else 0.0,
        'fill': 0.72 if b['id'] == 'sun' else 0.9,
        'turnHours': round(-hours if b['id'] in RETROGRADE else hours, 5),
        'colour': b['surfaceColor'] or b['color'],
        'tint': b['tint'] or [1, 1, 1],
        'saturation': b['saturation'] or PLANET_SATURATION,
        'soft': b['soft'] or 0.0,
        'sun': b['id'] == 'sun',
    }
    g['small'] = {}
    tex = '2k_sun.jpg' if b['id'] == 'sun' else b['tex']
    if tex:
        g['tex'] = export_texture(tex)
        g['small']['tex'] = export_texture(tex, small=True)
    if b.get('atmo'):
        g['atmo'] = [*b['atmo']['color'], b['atmo']['strength']]
    if ring:
        g['ring'] = {'inner': round(ring['inner'] / re_km, 5), 'outer': round(ring['outer'] / re_km, 5),
                     'tex': export_texture(ring['tex'])}
    shape = MOON_SHAPES.get(b['id'])
    if shape:
        # A measured shape: the map of the surface's distance from the centre.
        os.makedirs(TEX_OUT, exist_ok=True)
        out = 'shape-' + os.path.basename(shape['file'])
        im = Image.open(os.path.join(ROOT, 'public', shape['file'])).convert('L')
        im.resize((512, 256), Image.BICUBIC).save(os.path.join(TEX_OUT, out))
        g['shape'] = {'tex': f'./tex/{out}', 'min': round(shape['minKm'] / shape['maxKm'], 5)}
    if b['id'] == 'earth':
        g['night'] = export_texture(b['night'])
        g['clouds'] = export_texture(b['clouds'], grey=True)
        g['small']['night'] = export_texture(b['night'], small=True)
        g['small']['clouds'] = export_texture(b['clouds'], grey=True, small=True)
    return g


def add_globes():
    """Add the turning-globe data to an existing catalog.json, without redrawing anything."""
    path = os.path.join(OUT, 'catalog.json')
    with open(path, encoding='utf-8') as fh:
        catalog = json.load(fh)
    byid = {b['id']: b for b in read_bodies()}
    with open(os.path.join(ROOT, 'src', 'data', 'body-facts.json'), encoding='utf-8') as fh:
        facts = json.load(fh)
    for e in catalog['entries']:
        if e['section'] == 'solar':
            e['globe'] = globe_data(byid[e['id']], facts[e['id']])
    with open(path, 'w', encoding='utf-8') as fh:
        json.dump(catalog, fh, ensure_ascii=False, separators=(',', ':'))
    size = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(TEX_OUT) for f in fs)
    small = sum(os.path.getsize(os.path.join(TEX_OUT, 's', f)) for f in os.listdir(os.path.join(TEX_OUT, 's')))
    print(f'turning globes: {size / 1e6:.1f} MB of maps, of which {small / 1e6:.2f} MB for the small pictures')


def save_webp(im, name):
    path = os.path.join(IMG, name)
    im.save(path, 'WEBP', quality=WEBP_QUALITY, method=6)
    return f'./img/{name}'


def photo_thumb(src, name):
    im = Image.open(src)
    im.draft('RGB', (PHOTO_PX, PHOTO_PX))
    im = im.convert('RGB')
    im.thumbnail((PHOTO_PX, PHOTO_PX), Image.LANCZOS)
    return save_webp(im, name)


# ---------------------------------------------------------------- facts rows (src/info.js)


def body_rows(b, f, byid):
    rows = []
    if f.get('spectralType'):
        rows.append(['Spectral type', f['spectralType']])

    def vs_earth(ratio):
        return '' if b['id'] == 'earth' or ratio < 0.001 else f' ({versus(ratio, "Earth")})'
    if f.get('meanRadiusKm'):
        rows.append(['Radius', f'{sig(f["meanRadiusKm"], 5)} km{vs_earth(f["meanRadiusKm"] / EARTH_RADIUS_KM)}'])
    if f.get('massKg'):
        rows.append(['Mass', f'{sci(f["massKg"])} kg{vs_earth(f["massKg"] / EARTH_MASS_KG)}'])
    if f.get('densityGcm3'):
        rows.append(['Density', f'{sig(f["densityGcm3"])} g/cm³'])
    if f.get('surfaceGravityMs2'):
        g = f['surfaceGravityMs2']
        rows.append(['Surface gravity', f'{sig(g)} m/s² ({sig(g / EARTH_GRAVITY, 2)} g)'])
    if f.get('escapeVelocityKmS'):
        rows.append(['Escape velocity', f'{sig(f["escapeVelocityKmS"])} km/s'])
    if f.get('luminosityW'):
        rows.append(['Luminosity', f'{sci(f["luminosityW"])} W'])
    if f.get('surfaceTemperatureK'):
        rows.append(['Surface temperature', kelvin(f['surfaceTemperatureK'])])
    if f.get('ageYears'):
        rows.append(['Age', f'{sig(f["ageYears"] / 1e9)} billion years'])
    if f.get('rotationPeriodHours'):
        partner = byid[b['parent']]['name'] if b['parent'] else 'its moon Charon'
        extra = ', '.join(x for x in [
            'backwards' if f.get('retrograde') else '',
            f'same face always towards {partner}' if f.get('tidallyLocked') else ''] if x)
        rows.append(['Turns once in', f'{duration(f["rotationPeriodHours"])}{f" ({extra})" if extra else ""}'])
    if not f.get('rotationPeriodHours') and f.get('rotationNote'):
        rows.append(['Rotation', capital(re.split(r'[;(]', f['rotationNote'])[0].strip())])
    if f.get('solarDayHours'):
        rows.append(['Day and night cycle', duration(f['solarDayHours'])])
    if f.get('axialTiltDeg') is not None:
        rows.append(['Axial tilt', f'{sig(f["axialTiltDeg"])}°'])
    if f.get('semiMajorAxisKm'):
        rows.append([f'Orbit around {"the Sun" if f["orbits"] == "Sun" else f["orbits"]}', orbit_distance(f)])
    if f.get('orbitalPeriodDays'):
        rows.append(['Year' if f['orbits'] == 'Sun' else 'One orbit takes',
                     f'{period(f["orbitalPeriodDays"])}{" (backwards)" if f.get("backwardOrbit") else ""}'])
    if f.get('eccentricity') is not None:
        rows.append(['Orbit shape (eccentricity)', f'{sig(f["eccentricity"])} (0 = circle)'])
    if f.get('meanTemperatureK') and not f.get('surfaceTemperatureK'):
        where = re.split(r'[;(,]', f.get('temperatureNote') or '')[0].strip()
        if re.search(r'^about|\d\s*C', where):
            where = ''
        rows.append(['Temperature', f'{kelvin(f["meanTemperatureK"])}{f", {where}" if where else ""}'])
    if f.get('atmosphere'):
        rows.append(['Made of' if b['id'] == 'sun' else 'Atmosphere', f['atmosphere']])
    if f.get('knownMoons') is not None:
        rows.append(['Known moons', whole(f['knownMoons'])])
    if f.get('discovered'):
        rows.append(['Discovered', f['discovered']])
    return rows


def orbit_distance(f):
    km = f['semiMajorAxisKm']
    au = km / AU_KM
    return f'{sig(km / 1e6, 4)} million km ({sig(au)} AU)' if au >= 0.05 else f'{whole(km)} km'


# ---------------------------------------------------------------- sections


def solar_system():
    bodies = read_bodies()
    byid = {b['id']: b for b in bodies}
    with open(os.path.join(ROOT, 'src', 'data', 'body-facts.json'), encoding='utf-8') as fh:
        facts = json.load(fh)
    credits, invented = read_texture_credits()

    # Order: the Sun, then each planet (or dwarf planet) followed by its moons
    # from the innermost out.
    order = [b for b in bodies if not b['parent']]
    entries = []
    for top in order:
        moons = sorted((b for b in bodies if b['parent'] == top['id']),
                       key=lambda m: facts.get(m['id'], {}).get('semiMajorAxisKm', 0))
        for b in [top] + moons:
            f = facts[b['id']]
            bid = b['id']
            print(f'  globe {bid}')
            image = save_webp(render_globe(b, byid), f'solar-{bid}.webp')

            if bid == 'sun':
                distance = 'Centre of the solar system'
            elif f.get('semiMajorAxisKm'):
                where = 'the Sun' if f['orbits'] == 'Sun' else f['orbits']
                distance = f'{orbit_distance(f)} from {where}'
            else:
                distance = ''

            # Credit for the texture the picture is made from, and what it does not show.
            note = ''
            if bid == 'titan':
                credit = None
                note = ('Titan’s surface is hidden under a thick orange haze, so it is '
                        'shown as a plain hazy globe.')
            elif bid in ('amalthea', 'epimetheus', 'phoebe'):
                credit = None
                note = ('The surface shown is an artist’s impression, computer-generated, standing '
                        'in for the real map of this moon: no feature on it is real. '
                        'Its size, orbit and facts are real.')
            elif bid in invented:
                credit = None
                note = ('No global map of this moon exists: the surface shown is an artist’s '
                        'impression, computer-generated, and no feature on it is real. '
                        'Its size, shape, orbit and facts are real.')
            else:
                credit = dict(credits.get(bid, SSS))
                if bid in PART_SYNTHESISED:
                    note = ('Voyager 2 imaged only the southern part of this moon; the rest '
                            'of the texture is artistically synthesised from the imaged terrain.')

            entries.append({
                'section': 'solar',
                'id': bid,
                'name': b['name'],
                'group': top['name'],
                'type': f.get('type') or ('Moon of ' + byid[b['parent']]['name']),
                'distance': distance,
                'size': f'Radius {sig(f["meanRadiusKm"], 5)} km' if f.get('meanRadiusKm') else '',
                'summary': f.get('summary', ''),
                'image': image,
                'imageKind': 'render',
                'credit': credit,
                'note': note,
                'facts': body_rows(b, f, byid),
                'globe': globe_data(b, f),
            })
    return entries


NEBULA_TYPES = {  # as in src/info.js
    'emission': 'Emission nebula (glowing gas)', 'reflection': 'Reflection nebula (dust lit by stars)',
    'planetary': 'Planetary nebula (shell cast off by a dying star)', 'remnant': 'Supernova remnant',
    'dark': 'Dark nebula (dust blocking the light behind)',
}
NEBULA_SHORT = {
    'emission': 'Emission nebula', 'reflection': 'Reflection nebula', 'planetary': 'Planetary nebula',
    'remnant': 'Supernova remnant', 'dark': 'Dark nebula',
}


def photo_credit(photo):
    if not photo or not photo.get('credit'):
        return None
    return {'text': tidy_credit(photo['credit']), 'licence': photo.get('licence', ''),
            'url': photo.get('pageUrl', '')}


def nebulae():
    with open(os.path.join(ROOT, 'src', 'data', 'nebulae.json'), encoding='utf-8') as fh:
        data = json.load(fh)
    with open(os.path.join(ROOT, 'src', 'data', 'galaxies.json'), encoding='utf-8') as fh:
        galaxy_names = {g['id']: g['name'] for g in json.load(fh)['galaxies']}
    entries = []
    for n in data:
        host = galaxy_names.get(n.get('host'))  # a nebula in another galaxy
        image = photo_thumb(os.path.join(TEX, 'nebulae', n['image']), f'nebula-{n["id"]}.webp')
        kind = NEBULA_SHORT.get(n['type'], 'Nebula')
        rows = [['Type', NEBULA_TYPES.get(n['type'], 'Nebula')]]
        aka = [c for c in n.get('catalog', []) if c != n['name']]  # not the name already in the title
        if aka:
            rows.append(['Also known as', ', '.join(aka)])
        if host:
            rows.append(['In the galaxy', host])
        if n.get('within'):
            rows.append(['Part of', next(x['name'] for x in data if x['id'] == n['within'])])
        rows.append(['Distance from the Sun', light_years(n['distanceLy'], n.get('distanceUncertaintyLy'))])
        rows.append(['Size', f'{sig(n["sizeLy"])} light-years across'])
        if n.get('photo', {}).get('colourNote'):
            rows.append(['Colours', capital(n['photo']['colourNote'])])
        # The nebula files carry no description: a neutral sentence from the data.
        summary = (f'{NEBULA_TYPES.get(n["type"], "Nebula")}, about {sig(n["sizeLy"])} light-years '
                   f'across and {light_years(n["distanceLy"])} from the Sun'
                   + (f', in the {host}.' if host else '.'))
        if n.get('notes'):
            summary = n['notes']
        entries.append({
            'section': 'nebulae', 'id': n['id'], 'name': n['name'], 'catalog': n.get('catalog', []),
            'type': kind,
            'distance': light_years(n['distanceLy']),
            'size': f'{sig(n["sizeLy"])} light-years across',
            'summary': summary,
            'image': image, 'imageKind': 'photo',
            'credit': photo_credit(n.get('photo')),
            'note': 'A real photograph. Position, distance and size are measured values.',
            'facts': rows,
        })
    return entries


def galaxies():
    with open(os.path.join(ROOT, 'src', 'data', 'galaxies.json'), encoding='utf-8') as fh:
        data = json.load(fh)
    names = {g['id']: g['name'] for g in data['galaxies']}
    entries = []

    mw = data['milkyWay']
    image = photo_thumb(os.path.join(TEX, 'galaxies', mw['image']), 'galaxy-milky-way.webp')
    entries.append({
        'section': 'galaxies', 'id': 'milky-way', 'name': 'Milky Way', 'catalog': [],
        'type': 'Barred spiral galaxy — our own',
        'distance': f'{light_years(mw["centreDistanceLy"])} to its centre',
        'size': f'Map spans {light_years(mw["spanLy"] * mw.get("extent", 1))}',
        'summary': ('Our own galaxy, seen from outside. Nobody has photographed it from out there: '
                    'the picture is an artist’s map based on survey data.'),
        'image': image, 'imageKind': 'artwork',
        'credit': photo_credit(mw['photo']),
        'note': '',
        'facts': [
            ['Type', 'Barred spiral galaxy — our own'],
            ['Distance to its centre', light_years(mw['centreDistanceLy'])],
            ['Width of the map', light_years(mw['spanLy'] * mw.get('extent', 1))],
            ['Picture', capital(mw['photo'].get('colourNote', ''))],
        ],
    })

    for g in data['galaxies']:
        image = photo_thumb(os.path.join(TEX, 'galaxies', g['image']), f'galaxy-{g["id"]}.webp')
        kind = f'{capital(g.get("type") or "")} galaxy'.strip()
        rows = [['Type', kind + (f' ({g["morphology"]})' if g.get('morphology') else '')]]
        if g.get('catalog'):
            rows.append(['Also known as', ', '.join(g['catalog'])])
        if g.get('companionOf'):
            rows.append(['Companion of', names.get(g['companionOf'], g['companionOf'])])
        rows.append(['Distance from the Sun', light_years(g['distanceLy'], g.get('distanceUncertaintyLy'))])
        rows.append(['Diameter', light_years(g['sizeLy'])])
        if g.get('inclinationDeg') is not None:
            rows.append(['Tilt to our line of sight', f'{sig(g["inclinationDeg"])}° (0° = face-on)'])
        if g.get('photo', {}).get('colourNote'):
            rows.append(['Colours', capital(g['photo']['colourNote'])])
        summary = g.get('notes') or (f'{kind}, about {light_years(g["sizeLy"])} across and '
                                     f'{light_years(g["distanceLy"])} from the Sun.')
        entries.append({
            'section': 'galaxies', 'id': g['id'], 'name': g['name'], 'catalog': g.get('catalog', []),
            'type': kind,
            'distance': light_years(g['distanceLy']),
            'size': f'{light_years(g["sizeLy"])} across',
            'summary': summary,
            'image': image, 'imageKind': 'photo',
            'credit': photo_credit(g.get('photo')),
            'note': 'A real photograph. Position, distance and size are measured values.',
            'facts': rows,
        })
    return entries


CONSTELLATIONS = {  # as in src/info.js
    'And': 'Andromeda', 'Ant': 'Antlia', 'Aps': 'Apus', 'Aqr': 'Aquarius', 'Aql': 'Aquila', 'Ara': 'Ara',
    'Ari': 'Aries', 'Aur': 'Auriga', 'Boo': 'Boötes', 'Cae': 'Caelum', 'Cam': 'Camelopardalis', 'Cnc': 'Cancer',
    'CVn': 'Canes Venatici', 'CMa': 'Canis Major', 'CMi': 'Canis Minor', 'Cap': 'Capricornus', 'Car': 'Carina',
    'Cas': 'Cassiopeia', 'Cen': 'Centaurus', 'Cep': 'Cepheus', 'Cet': 'Cetus', 'Cha': 'Chamaeleon',
    'Cir': 'Circinus', 'Col': 'Columba', 'Com': 'Coma Berenices', 'CrA': 'Corona Australis',
    'CrB': 'Corona Borealis', 'Crv': 'Corvus', 'Crt': 'Crater', 'Cru': 'Crux', 'Cyg': 'Cygnus',
    'Del': 'Delphinus', 'Dor': 'Dorado', 'Dra': 'Draco', 'Equ': 'Equuleus', 'Eri': 'Eridanus', 'For': 'Fornax',
    'Gem': 'Gemini', 'Gru': 'Grus', 'Her': 'Hercules', 'Hor': 'Horologium', 'Hya': 'Hydra', 'Hyi': 'Hydrus',
    'Ind': 'Indus', 'Lac': 'Lacerta', 'Leo': 'Leo', 'LMi': 'Leo Minor', 'Lep': 'Lepus', 'Lib': 'Libra',
    'Lup': 'Lupus', 'Lyn': 'Lynx', 'Lyr': 'Lyra', 'Men': 'Mensa', 'Mic': 'Microscopium', 'Mon': 'Monoceros',
    'Mus': 'Musca', 'Nor': 'Norma', 'Oct': 'Octans', 'Oph': 'Ophiuchus', 'Ori': 'Orion', 'Pav': 'Pavo',
    'Peg': 'Pegasus', 'Per': 'Perseus', 'Phe': 'Phoenix', 'Pic': 'Pictor', 'Psc': 'Pisces',
    'PsA': 'Piscis Austrinus', 'Pup': 'Puppis', 'Pyx': 'Pyxis', 'Ret': 'Reticulum', 'Sge': 'Sagitta',
    'Sgr': 'Sagittarius', 'Sco': 'Scorpius', 'Scl': 'Sculptor', 'Sct': 'Scutum', 'Ser': 'Serpens',
    'Sex': 'Sextans', 'Tau': 'Taurus', 'Tel': 'Telescopium', 'Tri': 'Triangulum', 'TrA': 'Triangulum Australe',
    'Tuc': 'Tucana', 'UMa': 'Ursa Major', 'UMi': 'Ursa Minor', 'Vel': 'Vela', 'Vir': 'Virgo', 'Vol': 'Volans',
    'Vul': 'Vulpecula',
}
STAR_COLOURS = {'O': 'blue', 'B': 'blue-white', 'A': 'white', 'F': 'yellow-white', 'G': 'yellow',
                'K': 'orange', 'M': 'red'}
STAR_SIZES = [  # as in src/info.js
    (r'^.[0-9.]*\s*(Ia|Ib|I)(?![IV])', 'supergiant'),
    (r'^.[0-9.]*\s*II(?!I)', 'bright giant'),
    (r'^.[0-9.]*\s*III', 'giant'),
    (r'^.[0-9.]*\s*IV', 'subgiant'),
    (r'^.[0-9.]*\s*V', 'main-sequence star'),
]


def star_kind(spect):
    """'A1V' -> 'white main-sequence star' (src/info.js spectralClass, without the code)."""
    if not spect:
        return ''
    if spect.startswith('D'):
        return 'white dwarf'
    # As in src/info.js: set aside old-style prefixes (d, sd), a lone lower-case
    # m, and uncertainty marks or ranges after the subclass ("K2:III", "B8/B9V").
    plain = re.sub(r'^(sd|d)', '', spect)
    plain = 'M' if plain == 'm' else plain
    core = re.sub(r'^([OBAFGKM][0-9.]*):?(?:/[OBAFGKM]?[0-9.]*)?', r'\1', plain)
    colour = STAR_COLOURS.get(core[:1])
    if not colour:
        return ''
    size = next((s for rx, s in STAR_SIZES if re.search(rx, core)), 'star')
    return f'{colour} {size}'


def _lookup(table, x):
    """Straight-line interpolation in [x, value] rows sorted by x."""
    if x <= table[0][0]:
        return table[0][1]
    for (x0, y0), (x1, y1) in zip(table, table[1:]):
        if x <= x1:
            return y0 + (y1 - y0) * (x - x0) / (x1 - x0)
    return table[-1][1]


# Same tables and formulas as src/starBodies.js.
HOT_STARS = [[5, 41000], [9, 33000], [10, 30000], [11, 25000], [12, 21000], [13, 18500], [15, 15500], [18, 12000]]
RED_DWARF_RADIUS = [[9, 0.59], [10.3, 0.45], [11.1, 0.36], [12.8, 0.27], [14.3, 0.2], [16.6, 0.14]]
RED_DWARF_TEMP = [[9, 3850], [10.3, 3550], [11.1, 3400], [12.8, 3200], [14.3, 3050], [16.6, 2800]]


def star_temperature_radius(absmag, bv, spect):
    """(kelvin, radius in Suns) estimated from colour and brightness, by the
    method that suits the kind of star (see src/starBodies.js)."""
    bv = min(2.0, max(-0.4, bv))

    def from_colour(t=None):
        t = t or 4600 * (1 / (0.92 * bv + 1.7) + 1 / (0.92 * bv + 0.62))
        x = math.log10(t) - 4
        bc = -8.499 * x ** 4 + 13.421 * x ** 3 - 8.131 * x * x - 3.901 * x - 0.438
        lum = 10 ** (0.4 * (4.74 - (absmag + bc)))
        return t, min(2000, max(0.008, math.sqrt(lum) * (5772 / t) ** 2))

    if (re.match(r'^(sd|d)?M', spect or '', re.I) or bv > 1.4) and absmag > 8:
        return _lookup(RED_DWARF_TEMP, absmag), _lookup(RED_DWARF_RADIUS, absmag)
    hot = re.match(r'^([OB])(\d(?:\.\d)?)', spect or '')
    if hot:
        sub = (0 if hot.group(1) == 'O' else 10) + float(hot.group(2))
        if sub <= 18:
            return from_colour(_lookup(HOT_STARS, sub))
    return from_colour()


def star_facts(s, kind, constellation, ly):
    """The rows of a star's card, as the simulator's information card words them."""
    rows = []
    if s['spect']:
        rows.append(['Spectral type', f"{s['spect']} — {kind}" if kind else s['spect']])
    if constellation:
        rows.append(['Constellation', constellation])
    rows.append(['Distance from the Sun', light_years(ly)])
    if s['mag'] is not None:
        rows.append(['Brightness seen from Earth', f"magnitude {sig(s['mag'])}"])
    rows.append(['Absolute magnitude', sig(s['absmag'])])
    rows.append(['Luminosity (visible light)', versus(10 ** (0.4 * (4.83 - s['absmag'])), 'Sun')])
    if s['ci'] is not None:
        t, r = star_temperature_radius(s['absmag'], s['ci'], s['spect'])
        rows.append(['Surface temperature', f'about {whole(_round_sig(t, 2))} K'])
        rows.append(['Radius', f"about {versus(r, 'Sun')}"])
    return rows


def bv_to_rgb(bv):
    """B-V colour index -> approximate RGB (src/render/magnitude.js)."""
    bv = max(-0.4, min(2.0, bv))
    if bv < 0:
        t = (bv + 0.4) / 0.4
        r = 0.61 + 0.11 * t + 0.1 * t * t
        g = 0.7 + 0.07 * t + 0.1 * t * t
    elif bv < 0.4:
        t = bv / 0.4
        r = 0.83 + 0.17 * t
        g = 0.87 + 0.11 * t
    else:
        r = 1.0
        if bv < 1.6:
            g = 0.98 - 0.16 * (bv - 0.4) / 1.2
        else:
            t = (bv - 1.6) / 0.4
            g = 0.82 - 0.5 * t * t
    if bv < 0.4:
        b = 1.0
    elif bv < 1.5:
        t = (bv - 0.4) / 1.1
        b = 1.0 - 0.47 * t + 0.1 * t * t
    elif bv < 1.94:
        t = (bv - 1.5) / 0.44
        b = 0.63 - 0.6 * t * t
    else:
        b = 0.03
    return '#' + ''.join(f'{round(max(0, min(1, c)) * 255):02x}' for c in (r, g, b))


def stars():
    total = os.path.getsize(os.path.join(ROOT, 'public', 'data', 'stars.bin')) // 20  # 5 float32 each
    with open(os.path.join(ROOT, 'public', 'data', 'stars-named.json'), encoding='utf-8') as fh:
        named = json.load(fh)
    ly_per_pc = PC_KM / LY_KM
    rows = []
    for s in sorted(named, key=lambda s: s['dist']):
        kind = star_kind(s['spect'])
        constellation = CONSTELLATIONS.get(s['con'], s['con'])
        rows.append({
            'name': s['name'],
            'ly': round(s['dist'] * ly_per_pc, 6),
            'mag': s['mag'],
            'spect': s['spect'],
            'kind': kind,
            'con': constellation,
            'colour': bv_to_rgb(s['ci'] if s['ci'] is not None else 0.65),
            'facts': star_facts(s, kind, constellation, s['dist'] * ly_per_pc),
        })
    return {
        'total': total,
        'named': len(rows),
        # As credited in README.md and the game's own credits line.
        'source': {'text': 'HYG database', 'licence': 'CC BY-SA 4.0',
                   'url': 'https://github.com/astronexus/HYG-Database'},
        'list': rows,
    }


def main():
    os.makedirs(IMG, exist_ok=True)
    for old in os.listdir(IMG):  # start clean so renamed entries leave nothing behind
        os.remove(os.path.join(IMG, old))
    print('solar system')
    solar = solar_system()
    print('nebulae')
    neb = nebulae()
    print('galaxies')
    gal = galaxies()
    print('stars')
    st = stars()
    catalog = {
        'title': 'The Nearby Universe — A Catalogue',
        'entries': solar + neb + gal,
        'stars': st,
        'counts': {'solar': len(solar), 'stars': st['total'], 'nebulae': len(neb), 'galaxies': len(gal)},
    }
    with open(os.path.join(OUT, 'catalog.json'), 'w', encoding='utf-8') as fh:
        json.dump(catalog, fh, ensure_ascii=False, separators=(',', ':'))
    size = sum(os.path.getsize(os.path.join(dp, f)) for dp, _, fs in os.walk(OUT) for f in fs)
    print(f'{len(solar)} bodies, {len(neb)} nebulae, {len(gal)} galaxies, '
          f'{st["total"]} stars ({st["named"]} named); catalogue/ = {size / 1e6:.2f} MB')


if __name__ == '__main__':
    if '--globes-only' in sys.argv:
        add_globes()
    else:
        main()
