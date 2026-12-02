"""Invent plausible terrain for the never-imaged parts of the Uranian moons.

Voyager 2 imaged only (roughly) the southern third of Miranda, Ariel,
Umbriel, Titania and Oberon.  tools/build_moon_textures.py fills the rest of
their 2k textures with a flat mean grey.  This tool replaces that flat fill
with ARTISTIC, NOT REAL terrain synthesised from the imaged terrain of the
same moon:

  * Everything is done on the sphere.  The unmapped area is covered by
    patches (a domain-warped spherical Voronoi diagram).  Each patch k has a
    rigid transform R_k (rotation, optionally combined with an east-west
    mirror) that carries the patch's seed point onto a point inside a
    hand-picked, sharply imaged "source" area of the real map, keeping local
    north roughly north (twist <= TWIST deg) so the baked-in Voyager
    illumination (sun near the south pole) stays consistent.  A target pixel
    p in patch k shows the real map at R_k p.
  * Source areas exclude limb-smeared / low-resolution data and unique
    landmarks (Miranda's coronae and Verona Rupes, Umbriel's Wunda, Oberon's
    Hamlet / Macbeth, Titania's Gertrude / Messina, ...).
  * Only the high-pass "detail" (scales below ~LOW_SIGMA deg) is copied.  The
    low-frequency brightness of the invented area is the real map's mean plus
    a smooth random albedo field whose amplitude matches the real map; near
    the real area it fades into the real low-frequency brightness.
  * Patches are combined with multi-band (Laplacian-stack) blending, and the
    result is merged with the real data the same way, so low frequencies blend
    over many degrees while crater detail stays sharp.  All blurs are
    "sphere blurs" (horizontal width scaled by 1/cos(lat), wrapping at
    longitude 180) so there is no seam at the image edge and no pinch at the
    poles.

The real data is taken from the original source mosaic (re-sampled exactly
like build_moon_textures.py does) and is left untouched except inside a
feathered zone a few degrees wide along its boundary (where the dark
terminator / limb rim and no-data specks of the mosaics are also dropped),
plus two seam repairs at longitude 180: the sources' dark last column is
replaced, and a smooth +-15 deg low-frequency ramp removes the brightness
step between the mosaic edges (up to ~35 grey levels on Miranda).

Usage:
  python -I tools/synthesize_unmapped.py <raw_root> <out_dir> [--preview] [--no-write] [moon ...]

  raw_root   data-raw/textures   (needs <moon>/ source + build_moon_textures.py conventions)
  out_dir    public/textures     (2k_<moon>.jpg is overwritten)
  --preview  write previews to <raw_root>/<moon>/preview_synth/
  --no-write do not touch out_dir (previews / statistics only)

Before the first overwrite each existing out_dir/2k_<moon>.jpg (the honest,
flat-filled version) is copied to <raw_root>/<moon>/2k_<moon>_real_only.jpg;
an existing backup is never overwritten.  Deterministic (fixed seeds).
"""
import json
import os
import shutil
import sys
import time

import numpy as np
from PIL import Image, ImageDraw
from scipy import fft as sfft
from scipy import ndimage
from scipy.spatial import cKDTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build_moon_textures as bmt  # noqa: E402

W, H = 2048, 1024
PX_PER_DEG = H / 180.0

# Per-moon configuration.
#   src:   source boxes (lon0, lon1, lat0, lat1); lon0..lon1 may wrap
#          (lon1 > 180 allowed); these are the sharply imaged parts.
#   excl:  boxes removed from the source (landmarks / smeared bits)
#   circ:  circles (lon, lat, radius_deg) removed from the source
#   spacing: approximate patch (seed) spacing in degrees
#   seed:  random seed
CONFIG = {
    "miranda": dict(
        # Mantua Regio & other ancient cratered terrain; excludes Elsinore
        # Corona (-103,-25), Arden (74,-29), Inverness (-34,-67), Verona Rupes.
        src=[(118, 282, -55, -21), (2, 28, -48, -22)],
        excl=[(-142, -64, -42, 0)],
        circ=[(-103, -25, 20), (-12, -18, 10)],
        spacing=16, seed=101,
        rim_soft=False),  # its near-edge shadows are real relief (Verona Rupes, Elsinore)
    "ariel": dict(
        # sharp chasmata terrain; the eastern hemisphere part is blurry.
        src=[(-132, 38, -56, -6)],
        excl=[],
        circ=[(-114, -34, 9)],   # attenuate the single biggest Kachina junction
        spacing=24, seed=202),
    "umbriel": dict(
        src=[(-78, 72, -52, -4)],
        excl=[],
        circ=[(-86, -8, 14), (-48, -5, 7), (-28, -2, 6)],  # Wunda, Vuver, Skynd
        spacing=24, seed=303),
    "titania": dict(
        src=[(-102, 62, -56, -10)],
        excl=[(-42, -8, -38, 0)],          # bright Messina Chasmata scarp
        circ=[(-73, -16, 15), (45, -12, 7), (37, -29, 6), (26, -15, 6), (40, -40, 9), (60, -38, 4), (-69, -42, 6)],  # Gertrude, Ursula, bright spot, Rousillon, dark streaks, Calphurnia
        spacing=24, seed=404),
    "oberon": dict(
        src=[(-62, 108, -46, -2)],
        excl=[],
        circ=[(44, -46, 11), (112, -58, 10), (43, -66, 8), (37, -40, 8)],  # Hamlet, Macbeth, Othello, dark blob
        spacing=24, seed=505),
}

LOW_SIGMA = 4.0          # deg, detail = real - lowpass(real, LOW_SIGMA)
CORE_MARGIN = 2.5        # deg, patch labels need R p this far inside the source
DATA_MARGIN = 3.0        # deg, source must be this far from no-data
REAL_ERODE = 2.5         # deg, real weight mask = valid eroded by this
MIN_SEP = 55.0           # deg, minimum distance seed -> its source point
TWIST = 25.0             # deg, max rotation about local vertical
BANDS = [1.0, 2.0, 4.0, 8.0, 16.0]   # px (2k) Laplacian-stack sigmas
CONTRAST_EQ = 0.6        # 0 = copy detail as is, 1 = fully equalised local RMS
HF_RAMP = 2.5            # deg, width of the real->invented cross-fade of fine detail
WRAP_RAMP = 15.0         # deg, width of the longitude-180 brightness-step fix
NOISE_AMP = 0.85        # albedo noise std relative to the real low-pass std


# ----------------------------------------------------------------- geometry
def grid(w, h):
    lon = np.deg2rad(-180.0 + 360.0 * (np.arange(w) + 0.5) / w)
    lat = np.deg2rad(90.0 - 180.0 * (np.arange(h) + 0.5) / h)
    LON, LAT = np.meshgrid(lon, lat)
    return LAT, LON


def to_xyz(lat, lon):
    c = np.cos(lat)
    return np.stack([c * np.cos(lon), c * np.sin(lon), np.sin(lat)], axis=-1)


def to_latlon(v):
    lat = np.arcsin(np.clip(v[..., 2], -1, 1))
    lon = np.arctan2(v[..., 1], v[..., 0])
    return lat, lon


def frame(lat, lon):
    """columns: east, north, up"""
    up = np.array([np.cos(lat) * np.cos(lon), np.cos(lat) * np.sin(lon), np.sin(lat)])
    east = np.array([-np.sin(lon), np.cos(lon), 0.0])
    north = np.array([-np.sin(lat) * np.cos(lon), -np.sin(lat) * np.sin(lon), np.cos(lat)])
    return np.stack([east, north, up], axis=1)


def pix_coords(lat, lon, w, h):
    x = (np.rad2deg(lon) + 180.0) / 360.0 * w - 0.5
    y = (90.0 - np.rad2deg(lat)) / 180.0 * h - 0.5
    return y, x


def sample(img, lat, lon, order=1):
    h, w = img.shape
    y, x = pix_coords(lat, lon, w, h)
    y = np.clip(y, 0, h - 1)
    return ndimage.map_coordinates(img, [y, x], order=order, mode="grid-wrap", prefilter=(order > 1))


def in_lonlat_box(lat_d, lon_d, box):
    lo0, lo1, la0, la1 = box
    return ((lon_d - lo0) % 360.0 <= (lo1 - lo0)) & (lat_d >= la0) & (lat_d <= la1)


def ang_dist_to_set(P, setmask):
    """angular distance (deg) from every pixel to the nearest pixel of setmask"""
    h, w = setmask.shape
    if not setmask.any():
        return np.full(setmask.shape, 180.0)
    edge = setmask & ~ndimage.binary_erosion(setmask, structure=np.ones((3, 3)), border_value=1)
    # horizontal wrap: pixels at the image edge whose wrap neighbour is outside
    edge[:, 0] |= setmask[:, 0] & ~setmask[:, -1]
    edge[:, -1] |= setmask[:, -1] & ~setmask[:, 0]
    pts = P[edge]
    if len(pts) > 400000:
        pts = pts[:: len(pts) // 400000 + 1]
    tree = cKDTree(pts)
    d, _ = tree.query(P.reshape(-1, 3), k=1, workers=-1)
    ang = np.rad2deg(2 * np.arcsin(np.clip(d / 2, 0, 1))).reshape(h, w)
    ang[setmask] = 0.0
    return ang


# ------------------------------------------------------------- sphere blur
def sphere_blur(a, sigma_px, row0=0, full_h=None):
    """Gaussian blur of an equirectangular image with an (approximately)
    isotropic kernel on the sphere: vertical sigma_px, horizontal
    sigma_px / cos(lat) via a per-row FFT (wraps at longitude 180).
    `a` may be a horizontal strip starting at row `row0` of a full_h-row map."""
    if sigma_px <= 0:
        return a
    h, w = a.shape
    full_h = full_h or h
    # vertical pass: continue across a pole (row -1-k = row k shifted by 180
    # deg of longitude) instead of reflecting, so the poles get no ring/pinch
    p = min(int(3.5 * sigma_px) + 1, h)
    a32 = a.astype(np.float32)
    top = np.roll(a32[:p][::-1], w // 2, axis=1) if row0 == 0 else None
    bot = np.roll(a32[h - p:][::-1], w // 2, axis=1) if row0 + h == full_h else None
    parts = [x for x in (top, a32, bot) if x is not None]
    padded = np.concatenate(parts, axis=0)
    out = ndimage.gaussian_filter1d(padded, sigma_px, axis=0, mode="reflect", truncate=3.5)
    o0 = p if top is not None else 0
    out = out[o0:o0 + h]
    lat = np.deg2rad(90.0 - 180.0 * (np.arange(row0, row0 + h) + 0.5) / full_h)
    sx = sigma_px / np.maximum(np.cos(lat), 1e-3)
    f = sfft.rfftfreq(w).astype(np.float32)
    tr = np.exp(-2.0 * (np.pi ** 2) * (sx[:, None] ** 2) * (f[None, :] ** 2)).astype(np.float32)
    return sfft.irfft(sfft.rfft(out, axis=1, workers=-1) * tr, n=w, axis=1, workers=-1).astype(np.float32)


def normconv(v, wgt, sigma_px):
    num = sphere_blur(v * wgt, sigma_px)
    den = sphere_blur(wgt.astype(np.float32), sigma_px)
    return num / np.maximum(den, 1e-6), den


# ------------------------------------------------------------ noise field
def sphere_noise(P, rng, n=64, wmin=2.0, wmax=14.0, slope=1.6):
    """smooth random field on the sphere, unit std (sum of plane waves in 3D)"""
    out = np.zeros(P.shape[:-1], np.float64)
    for _ in range(n):
        k = rng.normal(size=3)
        k /= np.linalg.norm(k)
        om = wmin * (wmax / wmin) ** rng.random()
        amp = om ** (-slope)
        out += amp * np.cos(om * (P @ k) + rng.random() * 2 * np.pi)
    out -= out.mean()
    return (out / out.std()).astype(np.float32)


# ------------------------------------------------------------------- load
def load_real(raw_root, name):
    spec = dict(bmt.BODIES[name])
    d = os.path.join(raw_root, name)
    cfg = os.path.join(d, bmt.CONFIG_FILE)
    if os.path.exists(cfg):
        with open(cfg, encoding="utf-8") as f:
            spec.update(json.load(f))
    img = bmt.to_standard(bmt.load_source(d, spec), spec["left"], spec["dir"])
    mask = bmt.nodata_mask(img, spec.get("nodata", 2), spec.get("minblob", 0.0005), spec.get("white", False))
    f = img.astype(np.float32)
    grey = float(np.abs(f[..., 0] - f[..., 2]).max()) <= 2 and float(np.abs(f[..., 0] - f[..., 1]).max()) <= 2
    g = f.mean(axis=2)
    h, w = g.shape
    # (1) some mosaics have a brightness step between the images
    #     meeting at longitude 180 (Miranda: ~30 levels at 20-45 S).  Remove
    #     it with a smooth low-frequency ramp (+-WRAP_RAMP deg) so the map
    #     wraps seamlessly; detail is not changed.
    k = 6
    okr = (~mask[:, :k].any(1)) & (~mask[:, -k - 1:].any(1))
    step = np.where(okr, g[:, w - k - 1:w - 1].mean(1) - g[:, :k].mean(1), 0.0)
    wts = ndimage.gaussian_filter1d(okr.astype(np.float64), 6)
    step = ndimage.gaussian_filter1d(step, 6) / np.maximum(wts, 1e-6) * (wts > 0.05)
    if np.abs(step).max() > 3:
        rw = int(WRAP_RAMP * w / 360.0)
        r = np.clip(1.0 - (np.arange(w) + 0.5) / rw, 0, 1)            # 1 at left edge
        ramp_l, ramp_r = r, r[::-1]
        g = g + 0.5 * step[:, None] * ramp_l[None, :] - 0.5 * step[:, None] * ramp_r[None, :]
    # (1b) the sources' last column (longitude +180) is often a dark artefact
    #     column (~80% brightness); replace any such edge column by the
    #     average of its wrap neighbours so longitude 180 is seamless.
    # (done after the step fix so the replaced column matches its neighbours)
    for c, nb in ((w - 1, (w - 2, 0)), (0, (w - 1, 1))):
        ok = ~mask[:, c] & ~mask[:, nb[0]] & ~mask[:, nb[1]]
        if ok.sum() > 20:
            ref = 0.5 * (g[ok, nb[0]] + g[ok, nb[1]])
            if abs(float((g[ok, c] - ref).mean())) > 0.05 * float(ref.mean()):
                g[:, c] = 0.5 * (g[:, nb[0]] + g[:, nb[1]])
    # (2) terminator / limb rim: very dark (shadowed or speckled noise)
    #     pixels connected to the no-data area within ~6 deg of it are not
    #     usable data either; treat them as unmapped.
    meanv = float(g[~mask].mean())
    gs = ndimage.gaussian_filter(np.where(mask, 0.0, g), 2.0, mode=("nearest", "wrap"))
    dist_m = ndimage.distance_transform_edt(~mask)
    near = (gs < 0.4 * meanv) & (dist_m < 6.0 * w / 360.0)
    if CONFIG.get(name, {}).get("rim_soft", True):   # also the darkened limb rim
        near |= (gs < 0.7 * meanv) & (dist_m < 3.0 * w / 360.0)
    ext = ndimage.binary_propagation(mask, mask=near | mask)
    mask = ndimage.binary_dilation(ext, iterations=2) | mask
    # (3) isolated no-data specks (too small for the build's blob filter)
    #     and speckled zones near the edge of the coverage
    thr = spec.get("nodata", 2)
    speck = (img.max(axis=2) <= thr) & ~mask
    if speck.any():
        frac = ndimage.gaussian_filter(speck.astype(np.float32), 4.0, mode=("nearest", "wrap"))
        near10 = ndimage.distance_transform_edt(~mask) < 10.0 * w / 360.0
        # (interior pure-black pixels are real shadows - e.g. on Miranda - and kept)
        bad = (ndimage.binary_dilation(speck, iterations=3) | (frac > 0.01)) & near10
        mask = mask | ndimage.binary_dilation(bad, iterations=2)
    # fill no-data with nearest valid before resampling (keeps LANCZOS from
    # ringing on the black no-data edge), then resize exactly like the build
    idx = ndimage.distance_transform_edt(mask, return_distances=False, return_indices=True)
    gf = np.ascontiguousarray(g[idx[0], idx[1]], dtype=np.float32)
    real = np.asarray(Image.fromarray(gf, "F").resize((W, H), Image.LANCZOS), np.float32)
    valid = np.asarray(Image.fromarray((~mask).astype(np.float32), "F").resize((W, H), Image.BILINEAR)) > 0.999
    return real, valid, grey, float(mask.mean())


# ------------------------------------------------------------- synthesis
def _log(*a):
    print(*a, flush=True)


def synthesize(name, raw_root, log=_log):
    cfg = CONFIG[name]
    rng = np.random.default_rng(cfg["seed"])
    t0 = time.time()
    real, valid, grey, _ = load_real(raw_root, name)
    LAT, LON = grid(W, H)
    P = to_xyz(LAT, LON)
    lat_d, lon_d = np.rad2deg(LAT), np.rad2deg(LON)
    coslat = np.cos(LAT)

    dist_invalid = ang_dist_to_set(P, ~valid)          # deg from no-data
    real_w = valid & (dist_invalid >= REAL_ERODE)       # hard real mask
    invented = ~real_w

    # --- source ("good") mask
    good = np.zeros_like(valid)
    for b in cfg["src"]:
        good |= in_lonlat_box(lat_d, lon_d, b)
    for b in cfg["excl"]:
        good &= ~in_lonlat_box(lat_d, lon_d, b)
    for lo, la, r in cfg["circ"]:
        c = to_xyz(np.deg2rad(la), np.deg2rad(lo))
        good &= np.rad2deg(np.arccos(np.clip(P @ c, -1, 1))) > r
    good &= dist_invalid >= DATA_MARGIN
    good &= np.abs(lon_d) < 177.0        # stay off the old mosaic seam at 180
    dist_bad = ang_dist_to_set(P, ~good)                 # clearance inside good
    core = dist_bad >= CORE_MARGIN
    log(f"  {name}: invented {invented[...].mean():.3f} px, good src {good.mean():.3f} px, max clearance {dist_bad.max():.1f} deg")

    # --- low / detail decomposition of the real map
    sl = LOW_SIGMA * PX_PER_DEG
    vf = valid.astype(np.float32)
    real_low, _ = normconv(real, vf, sl)
    detail_src = np.where(valid, real - real_low, 0.0).astype(np.float32)
    area = coslat * real_w
    mean_real = float((real * area).sum() / area.sum())
    gw = coslat * good
    low_std = float(np.sqrt((((real_low - (real_low * gw).sum() / gw.sum()) ** 2) * gw).sum() / gw.sum()))
    det_rms_src = float(np.sqrt((detail_src ** 2 * gw).sum() / gw.sum()))

    # low-frequency field: real low near the data, mean + albedo noise far away
    rwf = real_w.astype(np.float32)
    ext, den = normconv(real, rwf, 5.0 * PX_PER_DEG)
    ext = np.where(den > 1e-3, ext, mean_real)
    noise = sphere_noise(P, rng)
    a = np.clip(2.0 * sphere_blur(rwf, 4.0 * PX_PER_DEG), 0, 1)
    a = np.maximum(a, real_w)
    low = a * np.where(real_w, real_low, ext) + (1 - a) * (mean_real + NOISE_AMP * low_std * noise)

    # detail gain: match the (often smeared, low-contrast) real data next to
    # the boundary, ramping to full contrast away from it
    e2, den = normconv(detail_src ** 2, vf, 5.0 * PX_PER_DEG)
    e_real = np.sqrt(np.maximum(np.where(den > 1e-3, e2, det_rms_src ** 2), 0))
    gain_edge = np.clip(e_real / det_rms_src, 0.45, 1.0)
    a2 = np.clip(2.0 * sphere_blur(real_w.astype(np.float32), 8.0 * PX_PER_DEG), 0, 1)
    gain = a2 * gain_edge + (1 - a2) * 1.0

    # partially equalise the local contrast of the copied detail so the few
    # most contrasty crater clusters do not stand out as obvious repeats
    l2, den = normconv(detail_src ** 2, vf, 2.5 * PX_PER_DEG)
    eq = np.clip((det_rms_src / np.sqrt(np.maximum(l2, 1e-3))) ** CONTRAST_EQ, 0.5, 1.15)
    detail_copy = (detail_src * eq).astype(np.float32)

    log(f"  fields done {time.time() - t0:.1f}s")
    # --- seeds / transforms (on a half-resolution grid for speed)
    hw, hh = W // 2, H // 2
    LATh, LONh = grid(hw, hh)
    Ph = to_xyz(LATh, LONh)
    need_h = np.asarray(Image.fromarray(invented.astype(np.uint8) * 255).resize((hw, hh), Image.BILINEAR)) > 0
    need_h = ndimage.binary_dilation(need_h, iterations=int(4 * PX_PER_DEG / 2))  # blend margin
    core_f = core.astype(np.float32)

    # domain warp for wiggly patch borders
    warp = np.stack([sphere_noise(Ph, rng, n=40, wmin=3, wmax=20, slope=1.2) for _ in range(3)], -1)
    Pw = Ph + 0.10 * warp
    Pw /= np.linalg.norm(Pw, axis=-1, keepdims=True)

    # candidate source points: inside core, weighted by area, with clearance
    cand_idx = np.flatnonzero(core.ravel())
    cw = coslat.ravel()[cand_idx] * np.sqrt(dist_bad.ravel()[cand_idx])
    cand = rng.choice(cand_idx, size=min(3000, len(cand_idx)), replace=False, p=cw / cw.sum())
    cand_P = P.reshape(-1, 3)[cand]
    cand_clear = dist_bad.ravel()[cand]

    # Fibonacci seeds with the configured spacing
    sp = cfg["spacing"]
    nfib = int(4 * np.pi / (np.deg2rad(sp) ** 2 * 0.866))
    i = np.arange(nfib) + 0.5
    phi = np.arccos(1 - 2 * i / nfib)
    th = np.pi * (1 + 5 ** 0.5) * i + rng.random() * 2 * np.pi
    S = np.stack([np.cos(th) * np.sin(phi), np.sin(th) * np.sin(phi), np.cos(phi)], -1)
    S += rng.normal(scale=np.deg2rad(sp) * 0.18, size=S.shape)
    S /= np.linalg.norm(S, axis=-1, keepdims=True)
    slat, slon = to_latlon(S)
    sy, sx = pix_coords(slat, slon, hw, hh)
    keep = need_h[np.clip(np.round(sy).astype(int), 0, hh - 1), np.clip(np.round(sx).astype(int), 0, hw - 1)]
    seeds = list(S[keep])

    patches = []   # dict(seed, R, q, mirror)

    def make_patch(s):
        slat_, slon_ = to_latlon(s)
        sep = np.rad2deg(np.arccos(np.clip(cand_P @ s, -1, 1)))
        # blue-noise choice of source points: mostly "least used so far",
        # only a weak preference for points deep inside the source area
        score = 0.25 * np.log(cand_clear + 1.0) + rng.random(len(cand_P)) * 0.3
        score[sep < MIN_SEP] -= 100
        # discourage re-using source spots, more strongly when the other
        # patch is a neighbour (adjacent copies are the most noticeable)
        for pt in patches:
            dq = np.rad2deg(np.arccos(np.clip(cand_P @ pt["q"], -1, 1)))
            ds = np.rad2deg(np.arccos(np.clip(pt["seed"] @ s, -1, 1)))
            near = 2.0 if ds < 3 * sp else 1.0
            score -= near * np.exp(-(dq / (0.6 * sp)) ** 2)
        j = int(np.argmax(score))
        q = cand_P[j]
        qlat, qlon = to_latlon(q)
        mirror = bool(rng.random() < 0.5)
        # near the poles "local north" is meaningless and a fixed orientation
        # would line up source textures along latitude circles (a swirl)
        tmax = TWIST if abs(np.rad2deg(slat_)) < 55 else TWIST + (180 - TWIST) * min(1.0, (abs(np.rad2deg(slat_)) - 55) / 15)
        tw = np.deg2rad(rng.uniform(-tmax, tmax))
        T = np.array([[np.cos(tw), -np.sin(tw), 0], [np.sin(tw), np.cos(tw), 0], [0, 0, 1.0]])
        M = np.diag([-1.0, 1.0, 1.0]) if mirror else np.eye(3)
        R = frame(qlat, qlon) @ M @ T @ frame(slat_, slon_).T
        return dict(seed=s, R=R, q=q, mirror=mirror, twist=float(np.rad2deg(tw)),
                    src_latlon=(float(np.rad2deg(qlat)), float(np.rad2deg(qlon))),
                    seed_latlon=(float(np.rad2deg(slat_)), float(np.rad2deg(slon_))))

    def validity(pt):
        v = Ph @ pt["R"].T
        la, lo = to_latlon(v)
        return sample(core_f, la, lo, order=1) > 0.5

    for s in seeds:
        patches.append(make_patch(s))
    valids = [validity(pt) for pt in patches]
    covered = np.logical_or.reduce(valids)
    for it in range(200):
        unc = need_h & ~covered
        if not unc.any():
            break
        # new seeds at uncovered pixels farthest from all seeds (greedy,
        # several per round, kept apart by ~half the patch spacing)
        yy, xx = np.nonzero(unc)
        U = Ph[yy, xx]
        Sarr = np.array([pt["seed"] for pt in patches])
        dmax = np.einsum("nc,kc->nk", U, Sarr).max(-1)
        new = []
        for _ in range(8):
            j = int(np.argmin(dmax))
            if new and dmax[j] > np.cos(np.deg2rad(sp * 0.4)):
                break
            new.append(U[j])
            dmax = np.maximum(dmax, U @ U[j])
        for s in new:
            patches.append(make_patch(s))
            valids.append(validity(patches[-1]))
            covered |= valids[-1]
    else:
        log("  WARNING: coverage loop did not converge")
    Sarr = np.array([pt["seed"] for pt in patches])
    label = np.full((hh, hw), -1, np.int32)
    best = np.full((hh, hw), -9.0, np.float32)
    for k in range(len(patches)):
        dk = (Pw @ Sarr[k]).astype(np.float32)
        upd = valids[k] & (dk > best)
        best[upd] = dk[upd]
        label[upd] = k
    label[~need_h] = -1
    log(f"  {len(patches)} patches ({len(seeds)} initial), {time.time() - t0:.1f}s")

    # labels to full resolution
    label_f = np.asarray(Image.fromarray(label.astype(np.int16) + 1).resize((W, H), Image.NEAREST)).astype(np.int32) - 1

    # --- multi-band blend of the patch detail layers
    nb = len(BANDS)
    num = [np.zeros((H, W), np.float32) for _ in range(nb + 1)]
    den = [np.zeros((H, W), np.float32) for _ in range(nb + 1)]
    wsig = [2.0 * s for s in BANDS] + [3.0 * BANDS[-1]]
    pad = int(3.5 * max(wsig) + 3.5 * BANDS[-1]) + 2
    for k, pt in enumerate(patches):
        mfull = (label_f == k)
        rows = np.flatnonzero(mfull.any(1))
        if len(rows) == 0:
            continue
        r0, r1 = max(0, rows[0] - pad), min(H, rows[-1] + 1 + pad)
        sl_ = slice(r0, r1)
        m = mfull[sl_].astype(np.float32)
        wk = [sphere_blur(m, ws, r0, H) for ws in wsig]
        reach = wk[-1] > 1e-4
        layer = np.zeros(m.shape, np.float32)
        v = P[sl_][reach] @ pt["R"].T
        la, lo = to_latlon(v)
        layer[reach] = sample(detail_copy, la, lo, order=3)
        prev = layer
        for bi, s in enumerate(BANDS):
            g = sphere_blur(layer, s, r0, H)
            num[bi][sl_] += wk[bi] * (prev - g)
            den[bi][sl_] += wk[bi]
            prev = g
        num[nb][sl_] += wk[nb] * prev
        den[nb][sl_] += wk[nb]
    detail = np.zeros((H, W), np.float32)
    for bi in range(nb + 1):
        detail += np.where(den[bi] > 1e-6, num[bi] / np.maximum(den[bi], 1e-6), 0.0)

    # overlapping patches average each other and lose a little contrast;
    # restore the source's detail RMS (measured away from the boundary)
    far = (a2 < 0.05) & invented
    if far.any():
        rms = float(np.sqrt((detail ** 2 * coslat * far).sum() / (coslat * far).sum()))
        detail *= float(np.clip(det_rms_src / max(rms, 1e-6), 1.0, 1.4))

    synth = low + gain * detail

    # --- merge with the real data (multi-band, real weight = real_w)
    filled = np.where(real_w, real, synth).astype(np.float32)
    rsig = [max(3.0, 2.0 * s) for s in BANDS] + [6.0 * PX_PER_DEG]
    out = np.zeros((H, W), np.float32)
    pa, pb = filled, synth.astype(np.float32)
    # real weight ramps from 0 at the eroded data edge to 1 HF_RAMP deg
    # further in, so even the finest detail cross-fades over a few degrees
    rw = np.clip((dist_invalid - REAL_ERODE) / HF_RAMP, 0, 1).astype(np.float32)
    for bi, s in enumerate(BANDS + [None]):
        if s is None:
            ba, bb = pa, pb
        else:
            ga, gb = sphere_blur(pa, s), sphere_blur(pb, s)
            ba, bb = pa - ga, pb - gb
            pa, pb = ga, gb
        wr = np.maximum(sphere_blur(rw, rsig[bi]), 0) if bi < nb else np.clip(2 * sphere_blur(rw, rsig[bi]), 0, 1)
        wr = np.where(real_w & (dist_invalid >= REAL_ERODE + 6.0), 1.0, wr)
        out += wr * ba + (1 - wr) * bb
    # beyond the blend zone the output IS the real data
    untouched = real_w & (dist_invalid >= REAL_ERODE + 8.0)
    out = np.where(untouched, real, out)
    out8 = np.clip(out + 0.5, 0, 255).astype(np.uint8)

    area_all = coslat.sum()
    stats = dict(
        invented_area=round(float((coslat * invented).sum() / area_all), 4),
        blend_or_invented_area=round(float((coslat * ~untouched).sum() / area_all), 4),
        patches=len(patches), grey_source=grey,
        mean_real=round(mean_real, 1),
        mean_invented=round(float((out * coslat * invented).sum() / (coslat * invented).sum()), 1),
        std_real_good=round(float(np.sqrt((((real - mean_real) ** 2) * gw).sum() / gw.sum())), 1),
        std_invented=round(float(np.sqrt((((out - (out * coslat * invented).sum() / (coslat * invented).sum()) ** 2) * coslat * invented).sum() / (coslat * invented).sum())), 1),
        detail_rms_src=round(det_rms_src, 2),
        detail_rms_invented=round(float(np.sqrt(((detail * gain) ** 2 * coslat * invented).sum() / (coslat * invented).sum())), 2),
        seconds=round(time.time() - t0, 1),
    )
    debug = dict(label=label, good=good, real_w=real_w, untouched=untouched, patches=patches, invented=invented)
    return out8, stats, debug


# ---------------------------------------------------------------- previews
def ortho(tex, lat0, lon0, size=512, rot=0.0):
    """orthographic view of an equirect texture centred on (lat0, lon0) deg"""
    F = frame(np.deg2rad(lat0), np.deg2rad(lon0))
    u = (np.arange(size) + 0.5) / size * 2 - 1
    X, Y = np.meshgrid(u, -u)
    r2 = X ** 2 + Y ** 2
    inside = r2 <= 1
    Z = np.sqrt(np.clip(1 - r2, 0, 1))
    v = np.stack([X, Y, Z], -1) @ F.T
    la, lo = to_latlon(v)
    t = tex.astype(np.float32)
    val = sample(t, la, lo, order=1)
    val = val * (0.78 + 0.22 * Z)
    img = np.where(inside, val, 0)
    return np.clip(img, 0, 255).astype(np.uint8)


VIEWS = [("north_pole", 90, 0), ("lon000", 0, 0), ("lon090", 0, 90), ("lon180", 0, 180),
         ("lon270", 0, 270), ("south_pole", -90, 0)]


def write_previews(name, out8, debug, pdir):
    os.makedirs(pdir, exist_ok=True)
    files = []
    eq = Image.fromarray(out8).resize((1024, 512), Image.LANCZOS)
    p = os.path.join(pdir, f"{name}_equirect.png")
    eq.save(p)
    files.append(p)
    # equirect with the invented area / patch borders outlined
    lab = debug["label"]
    edges = np.zeros(lab.shape, bool)
    edges[:, 1:] |= lab[:, 1:] != lab[:, :-1]
    edges[1:, :] |= lab[1:, :] != lab[:-1, :]
    edges &= lab >= 0
    ov = np.dstack([np.asarray(Image.fromarray(out8).resize((1024, 512), Image.LANCZOS))] * 3).astype(np.uint8)
    rw = np.asarray(Image.fromarray(debug["real_w"].astype(np.uint8) * 255).resize((1024, 512))) > 127
    gd = np.asarray(Image.fromarray(debug["good"].astype(np.uint8) * 255).resize((1024, 512))) > 127
    rb = rw ^ ndimage.binary_erosion(rw)
    gb = gd ^ ndimage.binary_erosion(gd)
    ov[edges] = (255, 60, 60)
    ov[rb] = (60, 255, 60)
    ov[gb] = (80, 160, 255)
    im = Image.fromarray(ov)
    d = ImageDraw.Draw(im)
    for k, pt in enumerate(debug["patches"]):
        la, lo = pt["seed_latlon"]
        x, y = (lo + 180) / 360 * 1024, (90 - la) / 180 * 512
        d.text((x - 4, y - 5), str(k), fill=(255, 255, 0))
        la, lo = pt["src_latlon"]
        x, y = (lo + 180) / 360 * 1024, (90 - la) / 180 * 512
        d.text((x - 4, y - 5), str(k), fill=(0, 200, 255))
    p = os.path.join(pdir, f"{name}_equirect_patches.png")
    im.save(p)
    files.append(p)
    tiles = []
    for vname, la, lo in VIEWS:
        o = ortho(out8, la, lo)
        p = os.path.join(pdir, f"{name}_ortho_{vname}.png")
        Image.fromarray(o).save(p)
        files.append(p)
        tiles.append(o)
    sheet = np.zeros((1024 + 40, 512 * 3), np.uint8)
    for i, t in enumerate(tiles):
        r, c = divmod(i, 3)
        sheet[r * 532:r * 532 + 512, c * 512:(c + 1) * 512] = t
    im = Image.fromarray(sheet)
    d = ImageDraw.Draw(im)
    for i, (vname, la, lo) in enumerate(VIEWS):
        r, c = divmod(i, 3)
        d.text((c * 512 + 6, r * 532 + 514), vname, fill=255)
    p = os.path.join(pdir, f"{name}_ortho_sheet.png")
    im.save(p)
    files.append(p)
    return files


def main():
    args = sys.argv[1:]
    preview = "--preview" in args
    no_write = "--no-write" in args
    args = [a for a in args if not a.startswith("--")]
    raw_root, out_dir = args[0], args[1]
    names = args[2:] or list(CONFIG)
    summary = {}
    for name in names:
        out8, stats, debug = synthesize(name, raw_root)
        if not no_write:
            dst = os.path.join(out_dir, f"2k_{name}.jpg")
            bak = os.path.join(raw_root, name, f"2k_{name}_real_only.jpg")
            if os.path.exists(dst) and not os.path.exists(bak):
                shutil.copy2(dst, bak)
            if not os.path.exists(bak):
                raise SystemExit(f"refusing to overwrite {dst}: no real-only backup at {bak}")
            Image.fromarray(np.dstack([out8] * 3)).save(dst, "JPEG", quality=90, optimize=True)
            stats["output"] = dst
        if preview:
            stats["previews"] = write_previews(name, out8, debug, os.path.join(raw_root, name, "preview_synth"))
        stats["transforms"] = [dict(seed=[round(v, 1) for v in pt["seed_latlon"]],
                                    src=[round(v, 1) for v in pt["src_latlon"]],
                                    mirror=pt["mirror"], twist=round(pt["twist"], 1)) for pt in debug["patches"]]
        summary[name] = stats
        short = {k: v for k, v in stats.items() if k not in ("transforms", "previews")}
        print(name, json.dumps(short), flush=True)
    print(json.dumps({k: {kk: vv for kk, vv in v.items() if kk != "transforms"} for k, v in summary.items()}, indent=1))


if __name__ == "__main__":
    main()
