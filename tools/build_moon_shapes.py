"""Real shapes for the small irregular moons: download the measured shape models
and turn each into the "radius map" the game deforms a sphere with.

Usage:
  python -I tools/build_moon_shapes.py fetch data-raw/shapes [id ...]
  python -I tools/build_moon_shapes.py build data-raw/shapes public/shapes src/data/moon-shapes.json [id ...]

`fetch` downloads the models (one request at a time, a file that is already
there is not fetched again) into data-raw/shapes/<id>/ and writes a
manifest.json next to them. `build` reads them and writes, for every moon whose
model is present,

  public/shapes/<id>.png      8-bit greyscale radius map
  src/data/moon-shapes.json   { id: { file, minKm, maxKm, meanKm, source, credit } }

and prints a validation table. Everything downloaded is treated as plain data:
it is only parsed, never executed, and archives are unpacked member by member
into the moon's own folder (names with a drive, an absolute path or ".." are
refused).

THE MAP (see createShapedGeometry in src/render/planet.js)
  Equirectangular, north at the top, longitude 0 at the image centre, EAST
  longitude increasing to the right; pixel (i, j) is the direction
      lon_east = ((i + 0.5) / W - 0.5) * 360,   lat = 90 - (j + 0.5) / H * 180.
  Brightness is the distance of the surface from the body centre along that
  direction: 0 = minKm, 255 = maxKm. The game's body frame is +X = longitude 0
  (for a tidally locked moon the point facing the planet), +Y = north pole,
  -Z = longitude 90 E, which is the IAU body-fixed frame (x to longitude 0,
  z north, y to 90 E) with the axes renamed (X, Y, Z) = (x, z, -y).
  The first and last rows are set to one value each (the radius at the pole):
  the game reads them for the pole's coincident vertices, which must agree.
  meanKm is the radius of the sphere with the same volume as the mapped shape
  (what "mean radius" means in the JPL tables).

SOURCES AND THEIR CONVENTIONS
  phobos, deimos   Wavefront OBJ exports (NAIF DSKEXP) of the SPICE shape
      kernels on the NASA/JPL NAIF server, IAU body-fixed Cartesian km:
      PHOBOS_K275_DLR_V02 (Willner, Shi & Oberst 2014, Mars Express HRSC) and
      DEIMOS_K005_THO_V02 (P. Thomas, Viking). A ray is cast from the centre
      through every map pixel and the outermost crossing of the surface kept.
  amalthea, thebe, janus, epimetheus, prometheus, pandora
      Stooke Small Body Shape Models V2.0 (NASA PDS, EAR-A-5-DDR-STOOKE-SHAPE-
      MODELS-V2.0), Voyager/Galileo era: tables of latitude, longitude, radius
      on a regular grid. Read from the Internet Archive's copy of the public
      PDS zip. The grid and the longitude sense are read from the tables and
      their labels (see read_grid_table); west longitudes are turned into east.
  hyperion   Thomas, Joseph & Ansty, Saturn Small Moon Shape Models V1.0 (NASA
      PDS, Cassini) as the CC0 mesh hyperion.cmod of the Celestia project; or,
      if that file is absent, the older Voyager table hyp.tab (P. Thomas, PDS
      EAR-A-5-DDR-SHAPE-MODELS-V2.0, Internet Archive copy).
  phoebe     Gaskell Phoebe Shape Model (NASA PDS, Cassini): an "ICQ" table, six
      square faces of (Q+1)^2 vertices each, body-fixed Cartesian km (z = the
      spin pole, RA 356.90 Dec +77.88, the pole the game uses). Internet Archive
      copy of the public PDS zip; the Q = 128 table is used.

The sbnarchive.psi.edu server itself answers scripts with a browser check and
is deliberately NOT contacted.
"""
import json
import os
import struct
import sys
import time
import urllib.request
import zipfile

NAIF = 'https://naif.jpl.nasa.gov/pub/naif/MEX/kernels/dsk/'
IA = 'https://web.archive.org/web/'
SBN = 'https://sbnarchive.psi.edu/'  # only ever used inside an Internet Archive address
CELESTIA = 'https://raw.githubusercontent.com/CelestiaProject/CelestiaContent/master/models/'

STOOKE_ZIP = IA + '20240810104733id_/' + SBN + 'pds3/non_mission/EAR_A_5_DDR_STOOKE_SHAPE_MODELS_V2_0.zip'
STOOKE = {  # moon -> table name inside the Stooke zip (without extension)
    'amalthea': 'j5amalthea', 'thebe': 'j14thebe', 'janus': 's10janus',
    'epimetheus': 's11epimetheus', 'prometheus': 's16prometheus', 'pandora': 's17pandora',
}

# moon -> list of (url, file name). Archives are listed under the folder they are kept in.
DOWNLOADS = {
    'phobos': [(NAIF + 'PHOBOS_K275_DLR_V02.OBJ', 'PHOBOS_K275_DLR_V02.OBJ')],
    'deimos': [(NAIF + 'DEIMOS_K005_THO_V02.OBJ', 'DEIMOS_K005_THO_V02.OBJ')],
    'stooke-v2': [(STOOKE_ZIP, 'EAR_A_5_DDR_STOOKE_SHAPE_MODELS_V2_0.zip')],
    'hyperion': [
        (CELESTIA + 'hyperion.cmod', 'hyperion.cmod'),
        (CELESTIA + 'hyperion.cmod.license', 'hyperion.cmod.license'),
        (IA + '20201024024330id_/' + SBN + 'pds3/non_mission/EAR_A_5_DDR_SHAPE_MODELS_V2_0/data/hyp.tab', 'hyp.tab'),
        (IA + '20201024030417id_/' + SBN + 'pds3/non_mission/EAR_A_5_DDR_SHAPE_MODELS_V2_0/data/hyp.lbl', 'hyp.lbl'),
    ],
    'phoebe': [(IA + '20240728111318id_/' + SBN + 'pds4/non_mission/gaskell.phoebe.shape-model.zip',
                'gaskell.phoebe.shape-model.zip')],
}
# The Phoebe bundle holds the model at four resolutions, each as an ICQ table
# (phoebe_quad<Q>q.tab) and as a vertex/plate table (phoebe_ver<Q>q.tab). Q = 128
# has a vertex every 0.7 degrees, the size of one pixel of the map.
PHOEBE_ICQ = 'phoebe_quad128q.tab'
ALL = ['phobos', 'deimos', 'amalthea', 'thebe', 'hyperion', 'janus', 'epimetheus', 'prometheus', 'pandora', 'phoebe']

UA = {'User-Agent': 'moon-shape-fetch/1.0 (python urllib; hobby space simulator, one-off download)'}
MAX_BYTES = 150 * 1024 * 1024
PAUSE_S = 3


# --------------------------------------------------------------------------
# fetch
# --------------------------------------------------------------------------

def fetch(url, dest):
    """Download one file, politely. Returns its size, or None if it could not be had."""
    if os.path.exists(dest) and os.path.getsize(dest) > 0:
        print('  have', os.path.basename(dest), os.path.getsize(dest))
        return os.path.getsize(dest)
    if 'web.archive.org' not in url.split('/')[2] and 'psi.edu' in url.split('/')[2]:
        raise SystemExit('refusing to contact ' + url)
    part = dest + '.part'
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=120) as r, open(part, 'wb') as out:
                total = 0
                while True:
                    block = r.read(1 << 16)
                    if not block:
                        break
                    total += len(block)
                    if total > MAX_BYTES:
                        raise IOError('larger than %d bytes' % MAX_BYTES)
                    out.write(block)
                expected = r.headers.get('Content-Length')
                if expected and r.headers.get('Content-Encoding') is None and int(expected) != total:
                    raise IOError('short read: %d of %s bytes' % (total, expected))
            os.replace(part, dest)
            print('  got ', os.path.basename(dest), total)
            time.sleep(PAUSE_S)
            return total
        except Exception as e:  # network trouble: wait and try again, then give up on this file
            print('  attempt %d failed for %s: %s' % (attempt + 1, os.path.basename(dest), e))
            if os.path.exists(part):
                os.remove(part)
            time.sleep(20 * (attempt + 1))
    return None


def safe_extract(zip_path, dest_dir, wanted):
    """Unpack the members for which wanted(name) is true, flat, into dest_dir.

    Member names are data from the network: anything with a drive letter, an
    absolute path or a ".." step is refused, and only the base name is used.
    """
    out = []
    with zipfile.ZipFile(zip_path) as z:
        for info in z.infolist():
            name = info.filename
            if info.is_dir() or not wanted(name):
                continue
            steps = name.replace('\\', '/').split('/')
            if name.startswith(('/', '\\')) or ':' in name or '..' in steps:
                print('  refusing archive member', repr(name))
                continue
            if info.file_size > MAX_BYTES:
                print('  refusing oversized archive member', repr(name))
                continue
            target = os.path.join(dest_dir, steps[-1])
            if not os.path.exists(target):
                with z.open(info) as src, open(target, 'wb') as dst:
                    while True:
                        block = src.read(1 << 16)
                        if not block:
                            break
                        dst.write(block)
            out.append(target)
    return out


def cmd_fetch(root, only):
    manifest_path = os.path.join(root, 'manifest.json')
    manifest = {}
    if os.path.exists(manifest_path):
        with open(manifest_path, encoding='utf-8') as f:
            manifest = json.load(f)
    groups = []
    for moon in only:
        group = 'stooke-v2' if moon in STOOKE else moon
        if group not in groups:
            groups.append(group)
    for group in groups:
        print(group)
        folder = os.path.join(root, group)
        os.makedirs(folder, exist_ok=True)
        for url, name in DOWNLOADS[group]:
            size = fetch(url, os.path.join(folder, name))
            manifest.setdefault(group, {})[name] = {'url': url, 'bytes': size}
    # Each Stooke moon gets its own table and label, in its own folder.
    stooke_zip = os.path.join(root, 'stooke-v2', DOWNLOADS['stooke-v2'][0][1])
    if os.path.exists(stooke_zip):
        for moon in only:
            if moon in STOOKE:
                folder = os.path.join(root, moon)
                os.makedirs(folder, exist_ok=True)
                stem = STOOKE[moon]
                got = safe_extract(stooke_zip, folder,
                                   lambda n: os.path.basename(n).lower() in (stem + '.tab', stem + '.lbl'))
                print(moon, [os.path.basename(g) for g in got])
        if 'stooke-v2' in groups:  # the data set's own description of its coordinates
            docs = safe_extract(stooke_zip, os.path.join(root, 'stooke-v2'),
                                lambda n: os.path.basename(n).lower() in ('dataset.cat', 'aareadme.txt'))
            print('stooke-v2', [os.path.basename(d) for d in docs])
    phoebe_zip = os.path.join(root, 'phoebe', DOWNLOADS['phoebe'][0][1])
    if 'phoebe' in only and os.path.exists(phoebe_zip):
        keep = (PHOEBE_ICQ, PHOEBE_ICQ.replace('.tab', '.xml'), 'readme.txt', 'icqmodel.asc')
        got = safe_extract(phoebe_zip, os.path.join(root, 'phoebe'), lambda n: os.path.basename(n).lower() in keep)
        print('phoebe', [os.path.basename(g) for g in got])
    with open(manifest_path, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, indent=1)


# --------------------------------------------------------------------------
# build: readers
# --------------------------------------------------------------------------
# numpy, scipy and Pillow are imported here, not at the top, so that `fetch`
# needs nothing but the standard library.

def read_obj(path):
    """Wavefront OBJ with only `v x y z` and `f a b c` lines -> (vertices km, faces 0-based)."""
    import numpy as np
    verts, faces = [], []
    with open(path, encoding='ascii', errors='replace') as f:
        for line in f:
            parts = line.split()
            if not parts:
                continue
            if parts[0] == 'v':
                verts.append((float(parts[1]), float(parts[2]), float(parts[3])))
            elif parts[0] == 'f':
                faces.append([int(q.split('/')[0]) - 1 for q in parts[1:4]])
    V = np.array(verts, dtype=np.float64)
    F = np.array(faces, dtype=np.int64)
    if len(V) == 0 or len(F) == 0 or F.min() < 0 or F.max() >= len(V):
        raise ValueError('not a plain triangle OBJ: ' + path)
    return V, F


def read_cmod(path):
    """Celestia binary mesh (#celmodel_binary) -> (vertices, faces).

    Layout (Celestia src/celmodel/modelfile.cpp): 16-byte magic, then int16
    tokens. 1001 material ... 1002 end; 1009 mesh; 1011 vertex description,
    pairs (semantic, format) until 1012; 1013 vertices: uint32 count, then the
    packed vertices; then primitive groups (int16 type, uint32 material, uint32
    count, uint32 indices) until 1010 end mesh. Only what this tool needs is
    accepted: one or more meshes of triangle lists with a float3 position; the
    file must parse exactly to its last byte, or the reader refuses it.
    """
    import numpy as np
    with open(path, 'rb') as f:
        d = f.read()
    if d[:16] != b'#celmodel_binary':
        raise ValueError('not a binary cmod')
    pos = [16]

    def i16():
        v = struct.unpack_from('<h', d, pos[0])[0]
        pos[0] += 2
        return v

    def u32():
        v = struct.unpack_from('<I', d, pos[0])[0]
        pos[0] += 4
        return v

    value_bytes = {1: 4, 2: 8, 3: 12, 4: 16, 6: 4, 7: 12}  # float1..4, uint32, colour
    format_bytes = {0: 4, 1: 8, 2: 12, 3: 16, 4: 4}        # float1..4, ubyte4
    all_v, all_f, base = [], [], 0
    while pos[0] < len(d):
        tok = i16()
        if tok == 1001:  # material: skip its properties
            while True:
                prop = i16()
                if prop == 1002:
                    break
                kind = i16()
                if kind == 5:  # string
                    pos[0] += struct.unpack_from('<H', d, pos[0])[0] + 2
                else:
                    pos[0] += value_bytes[kind]
        elif tok == 1009:  # mesh
            if i16() != 1011:
                raise ValueError('cmod: vertex description expected')
            stride, offset = 0, None
            while True:
                semantic = i16()
                if semantic == 1012:
                    break
                fmt = i16()
                if semantic == 0:
                    if fmt != 2:
                        raise ValueError('cmod: position is not float3')
                    offset = stride
                stride += format_bytes[fmt]
            if offset is None or i16() != 1013:
                raise ValueError('cmod: vertices expected')
            n = u32()
            raw = np.frombuffer(d, dtype=np.uint8, count=n * stride, offset=pos[0]).reshape(n, stride)
            pos[0] += n * stride
            all_v.append(np.ascontiguousarray(raw[:, offset:offset + 12]).view('<f4').astype(np.float64))
            while True:
                kind = i16()
                if kind == 1010:
                    break
                u32()  # material index
                count = u32()
                idx = np.frombuffer(d, dtype='<u4', count=count, offset=pos[0]).astype(np.int64)
                pos[0] += count * 4
                if kind != 0 or count % 3 or idx.max() >= n:
                    raise ValueError('cmod: only triangle lists are supported')
                all_f.append(idx.reshape(-1, 3) + base)
            base += n
        else:
            raise ValueError('cmod: unexpected token %d' % tok)
    if pos[0] != len(d) or not all_f:
        raise ValueError('cmod: did not parse cleanly')
    return np.concatenate(all_v), np.concatenate(all_f)


def read_icq(path, step=1):
    """Gaskell ICQ shape file -> (vertices, faces).

    First line: Q. Then 6 faces of (Q+1) x (Q+1) vertices "x y z" (km), written
    with the first grid index running fastest. Neighbouring faces repeat their
    shared edge vertices, so the six grids, each cut into 2 Q^2 triangles, make
    a closed surface. `step` keeps every step-th vertex (Q must divide by it).
    The triangles are returned wound anticlockwise seen from outside.
    """
    import numpy as np
    with open(path, encoding='ascii', errors='replace') as f:
        q = int(f.readline().split()[0])
        data = np.loadtxt(f, dtype=np.float64)
    n = q + 1
    if data.shape != (6 * n * n, 3) or q % step:
        raise ValueError('not an ICQ file of Q=%d: %s' % (q, path))
    grid = data.reshape(6, n, n, 3)[:, ::step, ::step]
    m = grid.shape[1]
    V = grid.reshape(-1, 3)
    j, i = np.meshgrid(np.arange(m - 1), np.arange(m - 1), indexing='ij')
    a = (j * m + i).ravel()
    quads = np.stack([a, a + 1, a + m + 1, a + m], axis=1)
    tris = np.concatenate([quads[:, [0, 1, 2]], quads[:, [0, 2, 3]]])
    F = np.concatenate([tris + face * m * m for face in range(6)])
    if np.einsum('ij,ij->i', V[F[:, 0]], np.cross(V[F[:, 1]], V[F[:, 2]])).sum() < 0:
        F = F[:, ::-1]
    return V, F


def read_grid_table(path, columns, west_positive):
    """PDS latitude/longitude/radius table on a regular grid.

    `columns` says which of the three numbers on a line is what, e.g.
    ('lon', 'lat', 'r'). Returns (lats ascending, east longitudes ascending
    from 0, without the repeated 360, radius[lat, lon]).

    Longitude sense: the Stooke and Thomas satellite tables count longitude
    WEST-positive (stated in the Stooke labels: "increasing to the west for
    planetary satellites"). The game and this tool use EAST longitude, so a
    west longitude L becomes east longitude 360 - L. North is unchanged.
    """
    import numpy as np
    t = np.loadtxt(path, dtype=np.float64)
    if t.ndim != 2 or t.shape[1] != 3:
        raise ValueError('three columns expected: ' + path)
    lon = t[:, columns.index('lon')]
    lat = t[:, columns.index('lat')]
    r = t[:, columns.index('r')]
    lats = np.unique(lat)
    lons = np.unique(lon)
    step = lats[1] - lats[0]
    if (len(lats) * len(lons) != len(t) or lats[0] != -90 or lats[-1] != 90 or lons[0] != 0 or lons[-1] != 360
            or not np.allclose(np.diff(lats), step) or not np.allclose(np.diff(lons), step)):
        raise ValueError('not a regular whole-globe grid: ' + path)
    grid = np.full((len(lats), len(lons)), np.nan)
    grid[np.round((lat + 90) / step).astype(int), np.round(lon / step).astype(int)] = r
    if np.isnan(grid).any() or (grid <= 0).any():
        raise ValueError('grid has holes: ' + path)
    seam = np.abs(grid[:, 0] - grid[:, -1]).max()
    poles = max(np.ptp(grid[0]), np.ptp(grid[-1]))
    if seam > 1e-3 or poles > 1e-3:
        print('  note: table disagrees with itself by %.4f km at longitude 0/360, %.4f km at the poles' % (seam, poles))
    grid = grid[:, :-1]
    grid[0] = grid[0].mean()
    grid[-1] = grid[-1].mean()
    if west_positive:  # east = 360 - west: column k (west 5k) becomes column (n - k) mod n
        grid = np.roll(grid[:, ::-1], 1, axis=1)
    return lats, lons[:-1], grid


# --------------------------------------------------------------------------
# build: model -> radius map
# --------------------------------------------------------------------------

def pixel_grid(w, h):
    """East longitude and latitude (radians) of the pixel centres of a w x h map."""
    import numpy as np
    lon = ((np.arange(w) + 0.5) / w - 0.5) * 2 * np.pi
    lat = (0.5 - (np.arange(h) + 0.5) / h) * np.pi
    return lon, lat


def directions(lon, lat):
    """Unit vectors in the IAU body frame (x to longitude 0, y to 90 E, z north)."""
    import numpy as np
    lo, la = np.meshgrid(lon, lat)
    return np.stack([np.cos(la) * np.cos(lo), np.cos(la) * np.sin(lo), np.sin(la)], axis=-1)


def mesh_radius_map(V, F, w, h, ss=3):
    """Radius of a triangle mesh along every map direction, seen from the origin.

    A ray is cast from the origin through each point of a grid `ss` times finer
    than the map and the OUTERMOST crossing kept (these bodies are nearly
    star-shaped; where a ray crosses the surface more than once the hollow
    under an overhang is filled in). Each map pixel is the mean of its ss x ss
    rays. To avoid testing every ray against every triangle, a triangle is
    only tested against the rays inside the longitude/latitude box that its
    corners span (widened for the bulge of its edges and by two rays all
    round; a triangle over a pole gets every longitude). Rays that found
    nothing that way are tested against all triangles.

    Returns (radius map [h, w], fraction of rays that cross the surface more
    than once).
    """
    import numpy as np
    W, H = w * ss, h * ss
    lon, lat = pixel_grid(W, H)
    D = directions(lon, lat).reshape(-1, 3)
    A, B, C = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    nab, nbc, nca = np.cross(A, B), np.cross(B, C), np.cross(C, A)
    nrm = np.cross(B - A, C - A)
    num = np.einsum('ij,ij->i', A, nrm)
    eps = 1e-9 * (np.abs(V).max() ** 2)

    def hits(tri, ray):
        """For pairs (triangle, ray): distance of the crossing, or 0 where the ray misses."""
        d = D[ray]
        s1 = np.einsum('ij,ij->i', d, nab[tri])
        s2 = np.einsum('ij,ij->i', d, nbc[tri])
        s3 = np.einsum('ij,ij->i', d, nca[tri])
        inside = ((s1 >= -eps) & (s2 >= -eps) & (s3 >= -eps)) | ((s1 <= eps) & (s2 <= eps) & (s3 <= eps))
        den = np.einsum('ij,ij->i', d, nrm[tri])
        with np.errstate(divide='ignore', invalid='ignore'):
            t = np.where(inside & (den != 0), num[tri] / den, 0.0)
        return np.where(np.isfinite(t) & (t > 0), t, 0.0)

    # Longitude/latitude box of every triangle, in ray-grid cells.
    vlon = np.arctan2(V[:, 1], V[:, 0])[F]
    vlat = np.arcsin(V[:, 2] / np.linalg.norm(V, axis=1))[F]
    rel = (vlon - vlon[:, :1] + np.pi) % (2 * np.pi) - np.pi  # longitudes relative to the first corner
    lon0 = vlon[:, 0] + rel.min(axis=1)
    span = rel.max(axis=1) - rel.min(axis=1)
    lat_lo, lat_hi = vlat.min(axis=1), vlat.max(axis=1)
    # An edge is a great-circle arc: it bulges towards the pole between its ends.
    c = np.cos(np.minimum(span, np.pi * 0.999) / 2)
    lat_hi = np.where(lat_hi > 0, np.arctan2(np.tan(lat_hi), c), lat_hi)
    lat_lo = np.where(lat_lo < 0, np.arctan2(np.tan(lat_lo), c), lat_lo)
    # Triangles that the polar axis passes through (or nearly) cover every longitude.
    for z in (1.0, -1.0):
        s = np.stack([nab[:, 2], nbc[:, 2], nca[:, 2]], axis=1) * z
        over = ((s >= -eps).all(axis=1) | (s <= eps).all(axis=1)) & (num / (nrm[:, 2] * z + 1e-300) > 0)
        span = np.where(over, 2 * np.pi, span)
        if z > 0:
            lat_hi = np.where(over, np.pi / 2, lat_hi)
        else:
            lat_lo = np.where(over, -np.pi / 2, lat_lo)
    wide = span > np.pi * 0.9  # too wide to trust the box: take the whole band
    span = np.where(wide, 2 * np.pi, span)
    pad = 2
    col0 = np.floor((lon0 / (2 * np.pi) + 0.5) * W).astype(np.int64) - pad
    ncol = np.minimum(np.ceil(span / (2 * np.pi) * W).astype(np.int64) + 2 * pad + 1, W)
    row0 = np.clip(np.floor((0.5 - lat_hi / np.pi) * H).astype(np.int64) - pad, 0, H - 1)
    row1 = np.clip(np.floor((0.5 - lat_lo / np.pi) * H).astype(np.int64) + pad, 0, H - 1)
    nrow = row1 - row0 + 1
    count = ncol * nrow

    R = np.zeros(W * H)
    crossings = np.zeros(W * H, dtype=np.int32)
    order = np.argsort(count)
    budget = 4_000_000
    start = 0
    cum = np.cumsum(count[order])
    while start < len(order):
        done = cum[start - 1] if start else 0
        stop = max(start + 1, int(np.searchsorted(cum, done + budget, side='right')))
        tri = order[start:stop]
        cnt = count[tri]
        t_idx = np.repeat(tri, cnt)
        k = np.arange(cnt.sum()) - np.repeat(np.cumsum(cnt) - cnt, cnt)
        col = (col0[t_idx] + k % ncol[t_idx]) % W
        row = row0[t_idx] + k // ncol[t_idx]
        ray = row * W + col
        t = hits(t_idx, ray)
        ok = t > 0
        np.maximum.at(R, ray[ok], t[ok])
        np.add.at(crossings, ray[ok], 1)
        start = stop
    missed = np.flatnonzero(R == 0)
    if len(missed):
        print('  %d of %d rays found nothing in their boxes: testing them against every triangle' % (len(missed), W * H))
        all_tri = np.arange(len(F))
        per = max(1, budget // len(F))
        for s in range(0, len(missed), per):
            rays = missed[s:s + per]
            t = hits(np.tile(all_tri, len(rays)), np.repeat(rays, len(F))).reshape(len(rays), len(F))
            R[rays] = t.max(axis=1)
            crossings[rays] = (t > 0).sum(axis=1)
    if (R == 0).any():
        raise ValueError('the surface is not closed around the origin (%d rays escape)' % (R == 0).sum())
    multi = float((crossings >= 3).mean())
    return R.reshape(h, ss, w, ss).mean(axis=(1, 3)), multi


def grid_radius_map(lats, lons, grid, w, h):
    """Radius map from a coarse latitude/longitude table, smoothly interpolated.

    The table is continued past the poles (the point "5 degrees beyond the
    north pole" at longitude L is the point at 85 N, longitude L + 180) and
    around longitude 360, then read with a cubic spline that passes exactly
    through the tabulated values, so the result has neither steps nor creases.
    """
    import numpy as np
    from scipy.ndimage import map_coordinates
    n_lat, n_lon = grid.shape
    step = lats[1] - lats[0]
    pad = 6
    half = n_lon // 2
    north = np.roll(grid[-2:-2 - pad:-1], half, axis=1)   # rows beyond +90
    south = np.roll(grid[pad:0:-1], half, axis=1)         # rows beyond -90
    ext = np.concatenate([south, grid, north], axis=0)
    ext = np.concatenate([ext[:, -pad:], ext, ext[:, :pad]], axis=1)
    lon, lat = pixel_grid(w, h)
    lo, la = np.meshgrid(np.degrees(lon) % 360, np.degrees(lat))
    rows = (la - lats[0]) / step + pad
    cols = (lo - lons[0]) / step + pad
    return map_coordinates(ext, [rows, cols], order=3, mode='nearest')


# --------------------------------------------------------------------------
# build: the ten moons
# --------------------------------------------------------------------------

def first_existing(folder, names):
    for name in names:
        path = os.path.join(folder, name)
        if os.path.exists(path):
            return path
    return None


def model_mesh(moon, folder):
    """(vertices in the IAU frame km, faces, source text, credit) or None if the files are absent."""
    import numpy as np
    if moon == 'phobos':
        path = first_existing(folder, ['PHOBOS_K275_DLR_V02.OBJ'])
        if path:
            V, F = read_obj(path)
            return (V, F, 'PHOBOS_K275_DLR_V02.OBJ, export of the SPICE shape kernel (NAIF, Mars Express archive): '
                    + NAIF + 'PHOBOS_K275_DLR_V02.OBJ',
                    'Phobos shape: Willner, Shi & Oberst (2014), DLR / ESA Mars Express HRSC; via NASA NAIF / ESA SPICE Service')
    if moon == 'deimos':
        path = first_existing(folder, ['DEIMOS_K005_THO_V02.OBJ'])
        if path:
            V, F = read_obj(path)
            return (V, F, 'DEIMOS_K005_THO_V02.OBJ, export of the SPICE shape kernel (NAIF, Mars Express archive): '
                    + NAIF + 'DEIMOS_K005_THO_V02.OBJ',
                    'Deimos shape: P. C. Thomas (Cornell), Viking Orbiter images, NASA PDS; via ESA SPICE Service / NASA NAIF')
    if moon == 'hyperion':
        path = first_existing(folder, ['hyperion.cmod'])
        if path:
            V, F = read_cmod(path)
            # The file is in km about the model's own origin. Celestia meshes
            # have y up (north) and are right-handed, like the game's frame, so
            # the mesh is taken as (X, Y, Z) = (x, y, z), i.e. IAU (x, y, z) =
            # (X, -Z, Y). That choice is NOT confirmed against the PDS original
            # and does not need to be: Hyperion tumbles, so which way round it
            # sits is of no consequence. What matters is that the shape is not
            # mirrored, which the winding check in cmd_build looks at.
            V = np.stack([V[:, 0], -V[:, 2], V[:, 1]], axis=1)
            return (V, F, 'hyperion.cmod (Celestia project, CC0), made from the NASA PDS Cassini model: '
                    + CELESTIA + 'hyperion.cmod',
                    'Hyperion shape: P. Thomas, J. Joseph & T. Ansty, Saturn Small Moon Shape Models V1.0, '
                    'NASA Planetary Data System (2018), doi:10.26033/ewy3-jy61; mesh via the Celestia project (CC0)')
    if moon == 'phoebe':
        path = first_existing(folder, [PHOEBE_ICQ])
        if path:
            V, F = read_icq(path)
            return (V, F, os.path.basename(path) + ' from the Gaskell Phoebe Shape Model bundle (NASA PDS), Internet Archive copy: '
                    + DOWNLOADS['phoebe'][0][0],
                    'Phoebe shape: R. W. Gaskell, Gaskell Phoebe Shape Model V2.0, NASA Planetary Data System (2013); Cassini ISS')
    return None


def model_table(moon, folder):
    """(lats, east lons, radius grid, source text, credit) or None."""
    if moon in STOOKE:
        path = first_existing(folder, [STOOKE[moon] + '.tab'])
        if path:
            lats, lons, grid = read_grid_table(path, ('lon', 'lat', 'r'), west_positive=True)
            return (lats, lons, grid,
                    STOOKE[moon] + '.tab, Stooke Small Body Shape Models V2.0 (NASA PDS EAR-A-5-DDR-STOOKE-SHAPE-MODELS-V2.0), '
                    'Internet Archive copy: ' + STOOKE_ZIP,
                    '%s shape: P. Stooke, Stooke Small Body Shape Models V2.0, NASA Planetary Data System (2016)' % moon.capitalize())
    if moon == 'hyperion':
        path = first_existing(folder, ['hyp.tab'])
        if path:
            lats, lons, grid = read_grid_table(path, ('lat', 'lon', 'r'), west_positive=True)
            return (lats, lons, grid,
                    'hyp.tab, Small Body Shape Models V2.0 (NASA PDS EAR-A-5-DDR-SHAPE-MODELS-V2.0), Internet Archive copy: '
                    + DOWNLOADS['hyperion'][2][0],
                    'Hyperion shape: P. C. Thomas et al. (1995), Voyager 2 images, NASA Planetary Data System')
    return None


# Published sizes to compare against. Semi-axes (towards the planet, along the
# orbit, polar): Phobos and Deimos from the IAU report (Archinal et al. 2018);
# the others are read from data-raw/facts/small-moons.json when it is there.
TRIAXIAL = {'phobos': [13.0, 11.4, 9.1], 'deimos': [7.8, 6.0, 5.1]}
LOCKED = {'phobos', 'deimos', 'amalthea', 'thebe', 'janus', 'epimetheus', 'prometheus', 'pandora'}


def measure(radius):
    """Sizes of the shape a radius map describes (map in km, [h, w])."""
    import numpy as np
    h, w = radius.shape
    lon, lat = pixel_grid(w, h)
    D = directions(lon, lat)
    P = D * radius[..., None]
    weight = np.cos(lat)[:, None] * np.ones(w)
    weight /= weight.sum()
    volume_radius = float((weight * radius ** 3).sum() ** (1 / 3))
    # Centre and principal axes of the solid (uniform density).
    m = weight * radius ** 3
    centre = (0.75 * (m * radius)[..., None] * D).sum(axis=(0, 1)) / m.sum()
    second = np.einsum('ij,ija,ijb->ab', m * radius ** 2 * 0.6, D, D) / m.sum() - np.outer(centre, centre)
    val, vec = np.linalg.eigh(second)
    long_axis = vec[:, -1]
    return {
        'min': float(radius.min()), 'max': float(radius.max()),
        'solid_angle_mean': float((weight * radius).sum()), 'volume_radius': volume_radius,
        'half_extent': [float((P[..., k].max() - P[..., k].min()) / 2) for k in range(3)],
        'ellipsoid': [float(np.sqrt(5 * v)) for v in val[::-1]],  # semi-axes of the ellipsoid with the same moments
        'long_axis': long_axis, 'short_axis': vec[:, 0], 'centre': centre,
    }


def sample(radius, lon_east_deg, lat_deg):
    """Radius at one place of a map (nearest pixel)."""
    h, w = radius.shape
    i = int(((lon_east_deg + 180) % 360) / 360 * w) % w
    j = min(h - 1, max(0, int((90 - lat_deg) / 180 * h)))
    return float(radius[j, i])


def ring_mean(radius, lon_east_deg, lat_deg, lo_deg, hi_deg):
    """Mean radius of the map between two angular distances from a place."""
    import numpy as np
    h, w = radius.shape
    lon, lat = pixel_grid(w, h)
    D = directions(lon, lat)
    c = directions(np.radians([lon_east_deg]), np.radians([lat_deg]))[0, 0]
    ang = np.degrees(np.arccos(np.clip(D @ c, -1, 1)))
    sel = (ang >= lo_deg) & (ang <= hi_deg)
    wgt = np.cos(lat)[:, None] * sel
    return float((radius * wgt).sum() / wgt.sum())


def cmd_build(root, out_dir, json_path, only):
    import numpy as np
    from PIL import Image
    here = os.path.dirname(os.path.abspath(__file__))
    facts, small = {}, {}
    for path, target in ((os.path.join(here, '..', 'src', 'data', 'body-facts.json'), facts),
                         (os.path.join(here, '..', 'data-raw', 'facts', 'small-moons.json'), small)):
        if os.path.exists(path):
            with open(path, encoding='utf-8') as f:
                target.update(json.load(f))
    table = {}
    if os.path.exists(json_path):
        with open(json_path, encoding='utf-8') as f:
            table = json.load(f)
    os.makedirs(out_dir, exist_ok=True)
    skipped = []
    for moon in only:
        folder = os.path.join(root, moon)
        print('\n' + moon)
        multi = None
        mesh = model_mesh(moon, folder) if os.path.isdir(folder) else None
        if mesh:
            V, F, source, credit = mesh
            # Triangles must be wound anticlockwise seen from outside in a
            # right-handed frame; a mirrored model would come out negative.
            signed = np.einsum('ij,ij->i', V[F[:, 0]], np.cross(V[F[:, 1]], V[F[:, 2]])).sum() / 6
            print('  mesh: %d vertices, %d triangles, signed volume %.1f km3 (%s)' % (
                len(V), len(F), signed, 'outward-wound' if signed > 0 else 'INWARD-WOUND: mirrored or inside-out'))
            w, h = 512, 256
            radius, multi = mesh_radius_map(V, F, w, h)
        else:
            tab = model_table(moon, folder) if os.path.isdir(folder) else None
            if not tab:
                print('  no model in', folder, '- skipped')
                skipped.append(moon)
                continue
            lats, lons, grid, source, credit = tab
            print('  table: %d x %d grid, every %g degrees' % (len(lats), len(lons), lats[1] - lats[0]))
            w, h = 360, 180
            radius = grid_radius_map(lats, lons, grid, w, h)
        # One value per pole row (see the top of this file).
        radius[0] = radius[0].mean()
        radius[-1] = radius[-1].mean()
        lo = float(np.floor(radius.min() * 1000) / 1000)
        hi = float(np.ceil(radius.max() * 1000) / 1000)
        level = np.clip(np.round((radius - lo) / (hi - lo) * 255), 0, 255).astype(np.uint8)
        png = os.path.join(out_dir, moon + '.png')
        Image.fromarray(level, mode='L').save(png, optimize=True)

        # Everything below is measured on the map as the game will read it back.
        seen = lo + np.asarray(Image.open(png), dtype=np.float64) / 255 * (hi - lo)
        m = measure(seen)
        table[moon] = {
            'file': 'shapes/%s.png' % moon, 'minKm': lo, 'maxKm': hi, 'meanKm': round(m['volume_radius'], 3),
            'source': source, 'credit': credit,
        }
        published = (facts.get(moon) or {}).get('meanRadiusKm')
        triaxial = TRIAXIAL.get(moon) or ((small.get('bodies') or {}).get(moon) or {}).get('triaxialRadiiKm')
        print('  map %dx%d, %d bytes, one grey level = %.3f km' % (w, h, os.path.getsize(png), (hi - lo) / 255))
        print('  radius km: min %.3f  max %.3f  mean over directions %.3f  equal-volume sphere %.3f  (published mean %s, %+.1f%%)' % (
            m['min'], m['max'], m['solid_angle_mean'], m['volume_radius'], published,
            (m['volume_radius'] / published - 1) * 100 if published else float('nan')))
        ex = m['half_extent']  # IAU x, y, z = towards the planet, along the orbit, polar
        names = ('towards planet (X)', 'along orbit') if moon in LOCKED else ('longitude 0 (X)', 'longitude 90')
        print('  half-extents km: %s %.2f  %s %.2f  polar %.2f   published semi-axes %s' % (
            names[0], ex[0], names[1], ex[1], ex[2], triaxial))
        print('  equal-moment ellipsoid semi-axes km: %.2f %.2f %.2f' % tuple(m['ellipsoid']))
        la = m['long_axis']
        sa = m['short_axis']
        off_x = np.degrees(np.arccos(min(1.0, abs(la[0]))))
        off_z = np.degrees(np.arccos(min(1.0, abs(sa[2]))))
        print('  longest axis is %.1f deg from X (longitude 0/180), at east longitude %.0f/%.0f, latitude %.0f; shortest axis is %.1f deg from the pole' % (
            off_x, np.degrees(np.arctan2(la[1], la[0])) % 180, np.degrees(np.arctan2(la[1], la[0])) % 180 + 180,
            np.degrees(np.arcsin(la[2])) * (1 if la[0] >= 0 else -1), off_z))
        if moon in LOCKED:
            ok = off_x < 20 and ex[0] >= ex[1] >= ex[2]
            print('  tidal orientation (long axis on X, short axis polar): %s' % ('OK' if ok else 'NOT AS EXPECTED'))
        print('  centre of volume is %.2f km from the model origin (x %.2f, y %.2f, z %.2f)' % (
            np.linalg.norm(m['centre']), *m['centre']))
        if multi is not None:
            print('  rays crossing the surface more than once (overhangs, filled in): %.2f%%' % (multi * 100))
        if moon == 'phobos':
            # Stickney: the 9 km crater at about 1 N, 49 W = 311 E.
            for name, lon_e in (('Stickney, 1 N 311 E (49 W)', 311), ('mirror place, 1 N 49 E', 49)):
                inner = ring_mean(seen, lon_e, 1, 0, 10)
                rim = ring_mean(seen, lon_e, 1, 28, 40)
                print('  %s: radius within 10 deg %.2f km, ring 28-40 deg away %.2f km -> %s by %.2f km' % (
                    name, inner, rim, 'depression' if inner < rim else 'high ground', abs(inner - rim)))
    with open(json_path, 'w', encoding='utf-8', newline='\n') as f:
        json.dump({k: table[k] for k in ALL if k in table}, f, indent=2, ensure_ascii=False)
        f.write('\n')
    total = sum(os.path.getsize(os.path.join(out_dir, n)) for n in os.listdir(out_dir) if n.endswith('.png'))
    print('\n%d moons in %s; the maps in %s add up to %d bytes' % (len(table), json_path, out_dir, total))
    if skipped:
        print('skipped (no model downloaded):', ', '.join(skipped))


if __name__ == '__main__':
    if len(sys.argv) >= 3 and sys.argv[1] == 'fetch':
        cmd_fetch(sys.argv[2], sys.argv[3:] or ALL)
    elif len(sys.argv) >= 5 and sys.argv[1] == 'build':
        cmd_build(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5:] or ALL)
    else:
        raise SystemExit(__doc__)
