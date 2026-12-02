"""Empirically determine the sky coordinate mapping of an equirectangular star texture.

Usage: python -I tools/check_sky_alignment.py <hygdata.csv> <milky_way.jpg> [n_stars] [flipv]

For each candidate mapping, samples the max luminance in a 9x9 window at the predicted
pixel of the N brightest catalogue stars and compares it with random sky positions.
"""
import csv
import math
import random
import sys

from PIL import Image

Image.MAX_IMAGE_PIXELS = None
WIN = 4  # half-width -> 9x9 window

# ICRS/J2000 equatorial -> galactic rotation matrix
EQ2GAL = (
    (-0.0548755604162154, -0.8734370902348850, -0.4838350155487132),
    (+0.4941094278755837, -0.4448296299600112, +0.7469822444972189),
    (-0.8676661490190047, -0.1980763734312015, +0.4559837761750669),
)


def eq_to_gal(ra_deg, dec_deg):
    ra, dec = math.radians(ra_deg), math.radians(dec_deg)
    v = (math.cos(dec) * math.cos(ra), math.cos(dec) * math.sin(ra), math.sin(dec))
    g = [sum(EQ2GAL[i][j] * v[j] for j in range(3)) for i in range(3)]
    l = math.degrees(math.atan2(g[1], g[0])) % 360.0
    b = math.degrees(math.asin(max(-1.0, min(1.0, g[2]))))
    return l, b


def make_u(direction, origin):
    # direction: +1 -> longitude increases to the right, -1 -> to the left
    # origin: 'centre' -> lon=0 at u=0.5, 'edge' -> lon=0 at u=0
    off = 0.5 if origin == "centre" else 0.0
    return lambda lon: (off + direction * lon / 360.0) % 1.0


FLIP_V = False  # set from the command line; True -> south at top


def v_of(lat):
    return 0.5 + lat / 180.0 if FLIP_V else 0.5 - lat / 180.0


def load_stars(path, n):
    rows = []
    with open(path, "r", encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            if (r.get("proper") or "").strip() == "Sol":
                continue
            try:
                mag = float(r["mag"])
                ra_deg = float(r["ra"]) * 15.0  # HYG ra is in hours
                dec = float(r["dec"])
            except (ValueError, KeyError):
                continue
            rows.append((mag, ra_deg, dec, (r.get("proper") or "").strip()))
    rows.sort(key=lambda t: t[0])
    return rows[:n]


class Sampler:
    def __init__(self, img_path):
        im = Image.open(img_path).convert("L")
        self.w, self.h = im.size
        self.px = im.load()

    def contrast(self, u, v):
        """9x9 max minus the mean of a 33x33 neighbourhood (stride 4): star vs. local glow."""
        cx = int(u * self.w) % self.w
        cy = min(self.h - 1, max(0, int(v * self.h)))
        tot = cnt = 0
        for dy in range(-16, 17, 4):
            y = cy + dy
            if 0 <= y < self.h:
                for dx in range(-16, 17, 4):
                    tot += self.px[(cx + dx) % self.w, y]
                    cnt += 1
        return self.sample(u, v) - (tot / cnt if cnt else 0)

    def sample(self, u, v):
        cx = int(u * self.w) % self.w
        cy = min(self.h - 1, max(0, int(v * self.h)))
        best = 0
        for dy in range(-WIN, WIN + 1):
            y = cy + dy
            if y < 0 or y >= self.h:
                continue
            for dx in range(-WIN, WIN + 1):
                p = self.px[(cx + dx) % self.w, y]
                if p > best:
                    best = p
        return best


def stats(vals):
    m = sum(vals) / len(vals)
    sd = math.sqrt(sum((x - m) ** 2 for x in vals) / max(1, len(vals) - 1))
    return m, sd


def main():
    csv_path, img_path = sys.argv[1], sys.argv[2]
    n = int(sys.argv[3]) if len(sys.argv) > 3 else 300
    global FLIP_V
    FLIP_V = len(sys.argv) > 4 and sys.argv[4] == "flipv"
    print("v convention:", "SOUTH at top (v = 0.5 + lat/180)" if FLIP_V else "north at top (v = 0.5 - lat/180)")
    stars = load_stars(csv_path, n)
    smp = Sampler(img_path)
    print(f"image {smp.w}x{smp.h}, {len(stars)} brightest stars (mag {stars[0][0]} .. {stars[-1][0]})")

    rnd = random.Random(12345)
    rand_pts = []
    for _ in range(5000):  # uniform on the sphere (equatorial)
        ra = rnd.uniform(0, 360)
        dec = math.degrees(math.asin(rnd.uniform(-1, 1)))
        rand_pts.append((ra, dec))

    def coords(system, ra, dec):
        return (ra, dec) if system == "equatorial" else eq_to_gal(ra, dec)

    results = []
    for system in ("equatorial", "galactic"):
        star_c = [coords(system, s[1], s[2]) for s in stars]
        rand_c = [coords(system, ra, dec) for ra, dec in rand_pts]
        for direction in (+1, -1):
            for origin in ("centre", "edge"):
                fu = make_u(direction, origin)
                sv = [smp.sample(fu(lo), v_of(la)) for lo, la in star_c]
                rv = [smp.sample(fu(lo), v_of(la)) for lo, la in rand_c]
                ms, _ = stats(sv)
                mr, sdr = stats(rv)
                z = (ms - mr) / (sdr / math.sqrt(len(sv))) if sdr > 0 else float("nan")
                hits = sum(1 for x in sv if x > mr + 2 * sdr) / len(sv)
                cs = sum(smp.contrast(fu(lo), v_of(la)) for lo, la in star_c) / len(star_c)
                cr = sum(smp.contrast(fu(lo), v_of(la)) for lo, la in rand_c[:1500]) / 1500
                name = f"{system:10s} lon {'right' if direction > 0 else 'left '} 0@{origin:6s}"
                results.append((ms / mr if mr else float('nan'), name, ms, mr, z, hits, system, direction, origin, cs, cr))

    print(f"\n{'mapping':38s} {'star':>7s} {'random':>7s} {'ratio':>6s} {'z':>7s} {'hits>2sd':>8s} {'contrast star/rand':>18s}")
    for ratio, name, ms, mr, z, hits, _s, _d, _o, cs, cr in results:
        print(f"{name:38s} {ms:7.1f} {mr:7.1f} {ratio:6.2f} {z:7.1f} {hits:8.0%} {cs:8.1f} / {cr:6.1f}")

    best = max(results, key=lambda r: r[0])
    _, name, _, _, _, _, system, direction, origin, _cs, _cr = best
    print(f"\nwinner: {name}")

    # Fine check: scan a small u-offset and v-offset around the winner (in pixels).
    star_c = [coords(system, s[1], s[2]) for s in stars]
    fu = make_u(direction, origin)
    best_off = None
    for du_px in range(-24, 25, 2):
        for dv_px in range(-12, 13, 2):
            m = sum(smp.sample(fu(lo) + du_px / smp.w, v_of(la) + dv_px / smp.h)
                    for lo, la in star_c) / len(star_c)
            if best_off is None or m > best_off[0]:
                best_off = (m, du_px, dv_px)
    print(f"best pixel offset near winner: du={best_off[1]} px, dv={best_off[2]} px "
          f"(mean {best_off[0]:.1f})")

    # Per-star check for a few named bright stars under the winner
    print("\nnamed bright stars under winner (9x9 max luminance):")
    for mag, ra, dec, pname in stars[:15]:
        lo, la = coords(system, ra, dec)
        print(f"  {pname or '-':14s} mag {mag:5.2f}  lum {smp.sample(fu(lo), v_of(la))}")


if __name__ == "__main__":
    main()
